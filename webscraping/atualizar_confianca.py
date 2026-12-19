#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Atualização diária da aba "Estoque Confiança" do app IKEDA — GitHub Actions.

Roda todo dia pelo workflow .github/workflows/atualizar-estoque-confianca.yml:
  1) lê todos os docs da coleção `confianca` no Firestore — a lista de SKUs
     vem de lá em tempo de execução, nada de SKU fixo no código;
  2) raspa o site da Confiança (16 buscas) — nome, preço, foto, disponibilidade;
  3) consulta o CPEweb com Playwright (login com CPEWEB_USER / CPEWEB_PASS,
     que vêm dos Secrets do repo) — estoque de TODAS as lojas da grade
     (mapa `estoques`) e preço nas lojas 175 e 183, um PLU por vez;
  4) grava no Firestore só os campos que mudaram (PATCH com updateMask);
  5) grava atualizar-resumo.json com o resumo da corrida;
  6) antes de tudo isso, processa a fila `fila_marcas`: marcas que o
     Jackson adicionou no card "Marcas — Estoque Confiança" do app.
     Para cada marca pendente, busca o termo no site da Confiança e cria
     os produtos novos em confianca/{marca}/itens com estoque do CPEweb
     (mapa `estoques` de todas as lojas). Se não achar nada no site,
     remove a marca da config do usuário que adicionou.

  --somente-fila  processa só a fila e sai (workflow de 30 em 30 min).
                  Sem nada na fila, termina sem nem abrir o navegador.
                  Se houver gatilho do app (site/cpeweb/tudo), roda
                  o modo pedido pelo botão em vez de só a fila.
  --somente-site  só o site aberto da Confiança: nome, preço, foto,
                  disponibilidade e itens novos das marcas já na aba.
                  Sem CPEweb (não precisa das credenciais).
  --somente-cpeweb só o CPEweb: estoque/PLU, preços por loja e
                  detecção de chegou mercadoria. Sem site, sem
                  trocar nome/preço/foto.

Uso local (para testar antes de subir):
  CPEWEB_USER=... CPEWEB_PASS=... python3 webscraping/atualizar_confianca.py [--dry-run]

  --dry-run  só mostra o que mudaria, não grava nada no Firestore.

  --somente-fila  processa só a fila de marcas e sai (sem a atualização
                  completa). Usado pelo workflow processar-marcas-pendentes.
  --somente-site / --somente-cpeweb  modos dos botões do app.

Nenhuma credencial vai para o código nem para os logs: a senha do CPEweb vem
de variável de ambiente e a apiKey do Firebase é lida de scripts/firebase.js
(que já é pública no repo) sem nunca ser impressa.
"""

import argparse
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone

import requests
from bs4 import BeautifulSoup

PROJETO = "ikeda-e5dae"
FIRESTORE_BASE = (
    f"https://firestore.googleapis.com/v1/projects/{PROJETO}"
    "/databases/(default)/documents"
)
SITE_BASE = "https://www.confianca.com.br"
CPEWEB_BASE = "https://webapp.confianca.com.br/cpeweb"
CONSULTA_URL = CPEWEB_BASE + "/cpedescriprod.aspx"
LOGIN_URL = CPEWEB_BASE + "/"

# Buscas do site da Confiança (mesmas usadas na raspagem de 06-07/12/2026).
BUSCAS = ["nissin", "bifum", "ferrero", "kinder", "m&m", "snickers", "fini",
          "santa helena", "ajinomoto", "sazon", "ami", "mid", "ingleza",
          "arcor", "marilan", "twix"]
LOJAS = ("175", "183")
# Todas as lojas que a grade do CPEweb pode trazer (união observada nos
# lotes manuais de 2026-12-09; cada PLU traz 20 linhas e o conjunto
# varia por produto — ex.: 1767 Ecomm só aparece em alguns produtos).
LOJAS_TODAS = ("19", "27", "35", "60", "78", "86", "94", "116", "124",
               "132", "140", "159", "167", "175", "183", "191", "205",
               "523", "604", "1007", "1082", "1163", "1325", "1767", "17604",
               "18309", "18503")
SLEEP_CPEWEB = 0.5          # pausa entre consultas no CPEweb (ser educado)
LIMITE_FALHAS_CPEWEB = 0.10  # aborta com erro se >10% das consultas falharem
COBERTURA_MINIMA_SITE = 0.50  # aborta se o site cobrir <50% dos SKUs

# Categorias conhecidas — SÓ como fallback se a consulta por grupo de coleções
# no Firestore falhar. A lista de SKUs sempre vem do Firestore em execução.
CATEGORIAS_FALLBACK = ["ajinomoto", "arcor", "bifum", "ferrero", "fini",
                       "ingleza", "kinder", "m&m", "marilan", "mid", "nissin",
                       "santa helena", "sazon", "snickers", "twix"]

UA_CHROME = ("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
             "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")


def log(msg):
    print(f"[{datetime.now(timezone.utc).strftime('%H:%M:%S')}] {msg}", flush=True)


# --------------------------------------------------------------------------
# Utilidades de parsing
# --------------------------------------------------------------------------
def parse_numero_br(valor):
    """Converte número brasileiro em float: "1.639"->1639, "3,25"->3.25,
    "1.234,56"->1234.56, "R$ 3,25"->3.25. Retorna None se não der."""
    if valor is None:
        return None
    s = re.sub(r"[^\d,.\-]", "", str(valor).strip())
    if not s:
        return None
    if "," in s:
        s = s.replace(".", "").replace(",", ".")
    else:
        s = s.replace(".", "")
    try:
        return float(s)
    except ValueError:
        return None


def fmt_preco(valor_float):
    """float -> string de preço do Firestore, ex.: 3.47 -> "3,47"."""
    return f"{float(valor_float):.2f}".replace(".", ",")


def extrair_sku(href):
    """SKU é o código numérico no fim da URL do produto."""
    path = urllib.parse.urlparse(href).path.rstrip("/")
    m = re.search(r"(\d{4,})$", path)
    return m.group(1) if m else None


def normalizar_imagem(src):
    """Deixa a URL da imagem absoluta e corrige a barra dupla conhecida."""
    if not src:
        return None
    if src.startswith("//"):
        src = "https:" + src
    elif src.startswith("/"):
        src = SITE_BASE + src
    src = src.replace("?source=/file//", "?source=/file/")
    return src


def fv(fields, name):
    """Extrai valor simples de um campo Firestore (formato REST)."""
    f = fields.get(name)
    if not f:
        return None
    if "stringValue" in f:
        return f["stringValue"]
    if "booleanValue" in f:
        return f["booleanValue"]
    if "integerValue" in f:
        return int(f["integerValue"])
    if "doubleValue" in f:
        return float(f["doubleValue"])
    return f


# --------------------------------------------------------------------------
# Firebase / Firestore (REST, mesmo padrão do update_confianca_estoque.py)
# --------------------------------------------------------------------------
def obter_api_key():
    """Lê a apiKey de scripts/firebase.js no checkout do repo (ou do GitHub
    se o arquivo não existir). Nunca imprime o valor."""
    raiz = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    caminho = os.path.join(raiz, "scripts", "firebase.js")
    if os.path.exists(caminho):
        with open(caminho, encoding="utf-8") as f:
            texto = f.read()
    else:
        url = ("https://raw.githubusercontent.com/jacksonxp7/app-nissin"
               "/main/scripts/firebase.js")
        with urllib.request.urlopen(url, timeout=30) as r:
            texto = r.read().decode("utf-8")
    m = re.search(r'apiKey:\s*"([^"]+)"', texto)
    if not m:
        raise RuntimeError("apiKey não encontrada em scripts/firebase.js")
    return m.group(1)


def listar_docs_confianca(key):
    """Lista todos os docs de confianca/{categoria}/itens via consulta de
    grupo de coleções (toda coleção "itens" abaixo de "confianca").
    Retorna dict sku -> {"categoria", "id", "fields"}."""
    url = FIRESTORE_BASE + ":runQuery?key=" + key
    prefixo = f"projects/{PROJETO}/databases/(default)/documents/confianca/"
    docs = {}
    offset = 0
    while True:
        corpo = {
            "structuredQuery": {
                "from": [{"collectionId": "itens", "allDescendants": True}],
                # Sem filtro em __name__: referenceValue precisa
                # apontar para um documento; "confianca/" é coleção
                # e o Firestore responde HTTP 400 (a consulta caía
                # sempre no fallback de categorias conhecidas, que
                # não inclui marcas novas). O filtro por
                # confianca/{categoria}/itens é feito no cliente
                # (a consulta traz também produtos/{marca}/itens,
                # do Tauste).
                "orderBy": [{"field": {"fieldPath": "__name__"},
                             "direction": "ASCENDING"}],
                "limit": 500,
                "offset": offset,
            }
        }
        req = urllib.request.Request(
            url, data=json.dumps(corpo).encode(),
            headers={"Content-Type": "application/json"}, method="POST")
        with urllib.request.urlopen(req, timeout=60) as r:
            resp = json.load(r)
        if isinstance(resp, dict):
            resp = [resp]
        achados = 0
        for item in resp:
            doc = item.get("document")
            if not doc:
                continue
            achados += 1
            if not doc["name"].startswith(prefixo):
                continue
            partes = doc["name"].split("/")
            # .../documents/confianca/{categoria}/itens/{id}
            if len(partes) < 4 or partes[-2] != "itens":
                continue
            categoria = partes[-3]
            doc_id = partes[-1]
            sku = fv(doc.get("fields", {}), "sku")
            if sku:
                docs[str(sku)] = {"categoria": categoria, "id": doc_id,
                                  "fields": doc.get("fields", {})}
        if achados < 500:
            break
        offset += achados
    return docs


def listar_docs_por_categoria(key):
    """Fallback: lista categoria por categoria (nomes conhecidos)."""
    docs = {}
    for cat in CATEGORIAS_FALLBACK:
        url = (f"{FIRESTORE_BASE}/confianca/{urllib.parse.quote(cat, safe='')}"
               f"/itens?pageSize=300&key={key}")
        with urllib.request.urlopen(url, timeout=30) as r:
            d = json.load(r)
        for doc in d.get("documents", []):
            doc_id = doc["name"].split("/")[-1]
            sku = fv(doc.get("fields", {}), "sku")
            if sku:
                docs[str(sku)] = {"categoria": cat, "id": doc_id,
                                  "fields": doc.get("fields", {})}
    return docs


def patch_doc(key, categoria, doc_id, updates, masks):
    """PATCH com updateMask — grava só os campos que mudaram."""
    q = "&".join(f"updateMask.fieldPaths={m}" for m in masks)
    url = (f"{FIRESTORE_BASE}/confianca/{urllib.parse.quote(categoria, safe='')}"
           f"/itens/{urllib.parse.quote(doc_id, safe='')}?{q}&key={key}")
    payload = json.dumps({"fields": updates}).encode()
    req = urllib.request.Request(url, data=payload, method="PATCH",
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=30) as r:
        r.read()


def ler_doc(key, categoria, doc_id):
    url = (f"{FIRESTORE_BASE}/confianca/{urllib.parse.quote(categoria, safe='')}"
           f"/itens/{urllib.parse.quote(doc_id, safe='')}?key={key}")
    with urllib.request.urlopen(url, timeout=30) as r:
        return json.load(r)


# --------------------------------------------------------------------------
# Fila de marcas (fila_marcas) — marcas adicionadas no app
# --------------------------------------------------------------------------
def listar_fila_marcas(key):
    """Lê a coleção fila_marcas (pedidos do app, um doc por marca).
    Retorna lista de {id, marca, usuario, status, criado_em}."""
    url = f"{FIRESTORE_BASE}/fila_marcas?pageSize=100&key={key}"
    with urllib.request.urlopen(url, timeout=30) as r:
        d = json.load(r)
    fila = []
    for doc in d.get("documents", []):
        f = doc.get("fields", {})
        fila.append({"id": doc["name"].split("/")[-1],
                     "marca": fv(f, "marca"),
                     "usuario": fv(f, "usuario"),
                     "status": fv(f, "status"),
                     "criado_em": fv(f, "criado_em")})
    return fila


def apagar_doc(key, colecao_path, doc_id):
    """DELETE de um doc (tolerante a 404)."""
    url = (f"{FIRESTORE_BASE}/{colecao_path}/"
           f"{urllib.parse.quote(doc_id, safe='')}?key={key}")
    req = urllib.request.Request(url, method="DELETE")
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            r.read()
    except urllib.error.HTTPError as e:
        if e.code != 404:
            raise


def criar_doc_confianca(key, categoria, doc_id, fields):
    """POST criando o doc (documentId = SKU). 409 = já existe (outra
    rodada criou antes) — nesse caso devolve False e segue."""
    url = (f"{FIRESTORE_BASE}/confianca/"
           f"{urllib.parse.quote(categoria, safe='')}"
           f"/itens?documentId={urllib.parse.quote(doc_id, safe='')}"
           f"&key={key}")
    payload = json.dumps({"fields": fields}).encode()
    req = urllib.request.Request(url, data=payload, method="POST",
                                 headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            r.read()
        return True
    except urllib.error.HTTPError as e:
        if e.code == 409:
            log(f"    doc {categoria}/{doc_id} já existe (409) — pulando")
            return False
        raise


def listar_marcas_confianca(key):
    """IDs dos docs-pai da coleção confianca (confianca/{marca}).

    O app lista as marcas do Estoque Confiança e o selo "Pronta" a partir
    desses docs-pai. Uma marca que só tem docs em confianca/{marca}/itens
    (sem o doc-pai) não aparece no app, mesmo com produtos no banco."""
    url = f"{FIRESTORE_BASE}/confianca?pageSize=300&key={key}"
    with urllib.request.urlopen(url, timeout=30) as r:
        d = json.load(r)
    return {doc["name"].split("/")[-1] for doc in d.get("documents", [])}


def garantir_doc_marca(key, marca):
    """Cria o doc-pai confianca/{marca} se ele ainda não existir.

    PATCH com updateMask só no campo `marca`: cria o doc quando falta e
    não apaga nada quando ele já existe."""
    url = (f"{FIRESTORE_BASE}/confianca/"
           f"{urllib.parse.quote(marca, safe='')}"
           f"?updateMask.fieldPaths=marca&key={key}")
    payload = json.dumps(
        {"fields": {"marca": {"stringValue": marca}}}).encode()
    req = urllib.request.Request(
        url, data=payload, method="PATCH",
        headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=30) as r:
        r.read()


def listar_marcas_config_usuarios(key):
    """Marcas que os usuários têm configuradas (configs/marcas_confianca).

    Rede de segurança do auto-conserto: mesmo que a listagem de produtos
    caia no fallback de categorias conhecidas, uma marca nova configurada
    no app (ex.: dori) continua candidata a ganhar o doc-pai."""
    marcas = set()
    url = f"{FIRESTORE_BASE}/usuarios?pageSize=100&key={key}"
    with urllib.request.urlopen(url, timeout=30) as r:
        d = json.load(r)
    for doc in d.get("documents", []):
        usuario = doc["name"].split("/")[-1]
        try:
            cfg = ler_doc_generico(
                key,
                f"usuarios/{urllib.parse.quote(usuario, safe='')}"
                f"/configs/marcas_confianca")
        except Exception:
            continue
        for campo in (cfg or {}).get("fields", {}):
            if campo != "_excluidas":
                marcas.add(campo)
    return marcas


def marca_tem_itens(key, marca):
    """True se confianca/{marca}/itens tem pelo menos um produto."""
    url = (f"{FIRESTORE_BASE}/confianca/"
           f"{urllib.parse.quote(marca, safe='')}/itens"
           f"?pageSize=1&key={key}")
    with urllib.request.urlopen(url, timeout=30) as r:
        d = json.load(r)
    return bool(d.get("documents"))


def garantir_docs_marcas(key, docs, dry_run):
    """Cria os docs-pai que faltam para marcas que já têm itens.

    Conserta marcas adicionadas pelo app cujos produtos foram criados em
    confianca/{marca}/itens sem o doc-pai confianca/{marca} — sem ele a
    marca não aparece no Estoque Confiança nem ganha o selo "Pronta".
    Candidatas: categorias com itens + marcas configuradas pelos
    usuários. Só cria o doc-pai se a marca já tiver produtos, para não
    marcar como "Pronta" uma marca ainda aguardando raspagem."""
    candidatas = {i["categoria"] for i in docs.values()}
    try:
        candidatas |= listar_marcas_config_usuarios(key)
    except Exception as e:
        log(f"  não deu para ler configs dos usuários ({e}) — seguindo")
    if not candidatas:
        return
    try:
        existentes = listar_marcas_confianca(key)
    except Exception as e:
        log(f"  não deu para listar docs-pai de confianca ({e}) — seguindo")
        return
    for marca in sorted(candidatas):
        if marca in existentes:
            continue
        try:
            if not marca_tem_itens(key, marca):
                continue
        except Exception as e:
            log(f"  marca '{marca}': não deu para checar itens ({e})")
            continue
        log(f"  marca '{marca}': doc confianca/{marca} faltava — "
            f"{'criaria' if dry_run else 'criando'}")
        if not dry_run:
            try:
                garantir_doc_marca(key, marca)
            except Exception as e:
                log(f"    falhou ao criar doc-pai de '{marca}' ({e})")


# --------------------------------------------------------------------------
# Chegou Mercadoria — aumento de quantidade vira registro de chegada
# --------------------------------------------------------------------------
def quantidades_anteriores(cur):
    """Quantidade guardada por loja (mapa 'estoques'; docs antigos só
    têm estoque175/estoque183). Loja sem quantidade conhecida fica de
    fora: sem base de comparação, não dá para dizer que chegou."""
    qtds = {}
    atual = fv(cur, "estoques") or {}
    if isinstance(atual, dict):
        campos = atual.get("mapValue", {}).get("fields", {})
        for loja, vv in campos.items():
            try:
                qtds[str(loja)] = int(vv.get("integerValue", 0))
            except Exception:
                pass
    for loja in ("175", "183"):
        if loja not in qtds:
            v = fv(cur, f"estoque{loja}")
            if v is not None:
                qtds[loja] = int(v)
    return qtds


def detectar_chegadas(sku, info, st, site_item):
    """Compara a quantidade guardada com a nova do CPEweb, loja a
    loja. Aumento vira uma chegada: tinha X, ficou Y, chegou Y-X.
    Produto novo (criado pela fila) não passa por aqui — só entra
    aumento de produto que já existia."""
    if not st or not st.get("estoques"):
        return []
    cur = info["fields"]
    anteriores = quantidades_anteriores(cur)
    nome = (site_item or {}).get("nome") or fv(cur, "nome") or ""
    imagem = (site_item or {}).get("imagem") or fv(cur, "imagem") or ""
    preco = (fmt_preco(site_item["preco"]) if site_item
             else (fv(cur, "preco") or ""))
    chegadas = []
    for loja, qtd_nova in sorted(st["estoques"].items()):
        loja = str(loja)
        if loja not in anteriores:
            continue
        qtd_antes = anteriores[loja]
        qtd_nova = int(qtd_nova)
        if qtd_nova > qtd_antes:
            chegadas.append({
                "marca": info["categoria"],
                "sku": str(sku),
                "nome": nome,
                "imagem": imagem,
                "preco": preco,
                "loja": loja,
                "quantidade_anterior": qtd_antes,
                "quantidade_nova": qtd_nova,
                "chegou": qtd_nova - qtd_antes,
            })
    return chegadas


def registrar_chegadas(key, chegadas, dry_run):
    """Grava as chegadas na coleção 'chegadas' (aba Chegou
    Mercadoria). Um doc por produto/loja/rodada."""
    agora = datetime.now(timezone.utc).isoformat()
    gravadas = 0
    for c in chegadas:
        log(f"  chegada: {c['marca']} | {c['sku']} | loja {c['loja']} | "
            f"tinha {c['quantidade_anterior']} -> "
            f"{c['quantidade_nova']} (chegou {c['chegou']})")
        if dry_run:
            continue
        fields = {
            "marca": {"stringValue": c["marca"]},
            "sku": {"stringValue": c["sku"]},
            "nome": {"stringValue": c["nome"]},
            "preco": {"stringValue": str(c["preco"])},
            "loja": {"stringValue": c["loja"]},
            "quantidade_anterior": {
                "integerValue": c["quantidade_anterior"]},
            "quantidade_nova": {"integerValue": c["quantidade_nova"]},
            "chegou": {"integerValue": c["chegou"]},
            "criado_em": {"stringValue": agora},
        }
        if c["imagem"]:
            fields["imagem"] = {"stringValue": c["imagem"]}
        url = f"{FIRESTORE_BASE}/chegadas?key={key}"
        payload = json.dumps({"fields": fields}).encode()
        req = urllib.request.Request(
            url, data=payload, method="POST",
            headers={"Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                r.read()
            gravadas += 1
        except Exception as e:
            log(f"    falhou ao gravar chegada {c['sku']}/{c['loja']} ({e})")
    return gravadas


def limpar_chegadas_antigas(key, dry_run, dias=5):
    """Apaga registros de chegada com mais de `dias` dias (a aba só
    mostra os últimos 5 dias). Roda em toda rodada, fila ou diária."""
    try:
        url = f"{FIRESTORE_BASE}/chegadas?pageSize=300&key={key}"
        with urllib.request.urlopen(url, timeout=30) as r:
            d = json.load(r)
    except Exception as e:
        log(f"  não deu para listar chegadas ({e}) — seguindo")
        return
    limite = datetime.now(timezone.utc) - timedelta(days=dias)
    apagadas = 0
    for doc in d.get("documents", []):
        criado = fv(doc.get("fields", {}), "criado_em") or ""
        try:
            quando = datetime.fromisoformat(
                criado.replace("Z", "+00:00"))
        except Exception:
            continue
        if quando >= limite:
            continue
        doc_id = doc["name"].split("/")[-1]
        if dry_run:
            apagadas += 1
            continue
        try:
            apagar_doc(key, "chegadas", doc_id)
            apagadas += 1
        except Exception as e:
            log(f"    falhou ao apagar chegada antiga {doc_id} ({e})")
    if apagadas:
        log(f"  chegadas com mais de {dias} dias "
            f"{'seriam apagadas' if dry_run else 'apagadas'}: {apagadas}")


def ler_doc_generico(key, path):
    """GET de um doc qualquer (path sem a base). None se não existe."""
    url = f"{FIRESTORE_BASE}/{path}?key={key}"
    try:
        with urllib.request.urlopen(url, timeout=30) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return None
        raise


def patch_doc_generico(key, path, updates, masks):
    """PATCH genérico. Campo que está no mask mas não em `updates` é
    APAGADO do doc (comportamento documentado do REST do Firestore)."""
    q = "&".join(f"updateMask.fieldPaths={m}" for m in masks)
    url = f"{FIRESTORE_BASE}/{path}?{q}&key={key}"
    payload = json.dumps({"fields": updates}).encode()
    req = urllib.request.Request(url, data=payload, method="PATCH",
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=30) as r:
        r.read()

def listar_gatilhos(key):
    """Pedidos feitos pelos botões do app (coleção
    gatilhos_raspagem, tipo='marcas'/'site'/'cpeweb'/'tudo') ainda
    não atendidos, agrupados por tipo. A Cloud Function dispara o
    workflow da fila para qualquer gatilho; é aqui que o pedido
    vira o modo certo. Pedido com mais de 6 horas é ignorado (a
    atualização diária já cobre)."""
    url = f"{FIRESTORE_BASE}/gatilhos_raspagem?pageSize=50&key={key}"
    try:
        with urllib.request.urlopen(url, timeout=30) as r:
            d = json.load(r)
    except Exception as e:
        log(f"  não deu para listar gatilhos ({e}) — seguindo")
        return {}
    limite = datetime.now(timezone.utc) - timedelta(hours=6)
    pedidos = {}
    for doc in d.get("documents", []):
        fields = doc.get("fields", {})
        tipo = fv(fields, "tipo")
        if tipo not in ("site", "cpeweb", "tudo"):
            continue
        if fv(fields, "status") not in ("pendente", "disparado"):
            continue
        criado = fv(fields, "criado_em") or ""
        try:
            quando = datetime.fromisoformat(criado.replace("Z", "+00:00"))
        except Exception:
            continue
        if quando < limite:
            continue
        pedidos.setdefault(tipo, []).append(doc["name"].split("/")[-1])
    return pedidos


def concluir_gatilhos(key, ids, dry_run):
    """Marca os pedidos dos botões como concluídos depois da
    rodada, para a próxima rodada da fila não repetir de novo."""
    for gid in ids:
        if dry_run:
            continue
        try:
            patch_doc_generico(
                key, f"gatilhos_raspagem/{gid}",
                {"status": {"stringValue": "concluido"},
                 "concluido_em": {
                     "stringValue": datetime.now(timezone.utc).isoformat()}},
                ["status", "concluido_em"])
        except Exception as e:
            log(f"    falhou ao concluir gatilho {gid} ({e})")


def remover_marca_usuario(key, usuario, marca):
    """Tira a marca do doc configs/marcas_confianca do usuário e a põe
    em _excluidas, para ela sumir do card de config (e da aba)."""
    if not usuario:
        log("  sem usuário na fila — não dá para remover da config")
        return
    path = (f"usuarios/{urllib.parse.quote(usuario, safe='')}"
            f"/configs/marcas_confianca")
    doc = ler_doc_generico(key, path)
    if not doc:
        return
    fields = doc.get("fields", {})
    excluidas = []
    if "_excluidas" in fields:
        for v in fields["_excluidas"].get("arrayValue", {}).get("values", []):
            if v.get("stringValue"):
                excluidas.append(v["stringValue"])
    if marca not in excluidas:
        excluidas.append(marca)
    updates = {"_excluidas": {"arrayValue": {"values": [
        {"stringValue": m} for m in excluidas]}}}
    # `marca` vai só no mask (sem valor): o campo é apagado do doc.
    patch_doc_generico(key, path, updates, ["_excluidas", marca])
    log(f"  '{marca}' removida da config de {usuario}")


def processar_fila_marcas(key, cpe, pagina, docs_existentes, resumo_fila,
                          dry_run):
    """Processa as marcas pendentes em fila_marcas: busca a marca no site,
    cria os produtos novos em confianca/{marca}/itens com estoque do CPEweb
    (todas as lojas) e, se não achar nada, remove a marca da config do
    usuário que adicionou. `docs_existentes` é o dict sku->info da aba
    (só leitura, para não duplicar SKUs que já estão lá)."""
    fila = listar_fila_marcas(key)
    pendentes = [f for f in fila
                 if (f.get("status") or "pendente") == "pendente"]
    pendentes.sort(key=lambda f: f.get("criado_em") or "")
    log(f"fila de marcas: {len(pendentes)} pendente(s)")
    for item in pendentes:
        marca = (item.get("marca") or "").strip().lower()
        usuario = (item.get("usuario") or "").strip()
        if not marca or not re.fullmatch(r"[a-z0-9à-öø-ÿ][a-z0-9à-öø-ÿ &.'\-]*", marca):
            log(f"  fila: marca inválida '{marca}' — descartando")
            apagar_doc(key, "fila_marcas", item["id"])
            resumo_fila["descartadas"] += 1
            continue
        log(f"fila: marca '{marca}' (de {usuario or '?'}) — buscando no site...")
        site = raspar_site_requests([marca])
        if site is None or not site:
            log(f"  requests não trouxe nada para '{marca}' — tentando Playwright")
            site = raspar_site_playwright(pagina, [marca]) if pagina else {}
        disponiveis = {s: p for s, p in (site or {}).items()
                       if p.get("disponivel")}
        novos = {s: p for s, p in disponiveis.items()
                 if s not in docs_existentes}
        log(f"  '{marca}': {len(site or {})} no site, "
            f"{len(disponiveis)} disponíveis, {len(novos)} novos")
        if not disponiveis:
            # Não achou nada: exclui a marca da config do usuário e da fila.
            log(f"  '{marca}': nada no site — removendo a marca")
            remover_marca_usuario(key, usuario, marca)
            apagar_doc(key, "fila_marcas", item["id"])
            resumo_fila["removidas_sem_resultado"].append(marca)
            continue
        # Doc-pai confianca/{marca}: sem ele a marca não aparece no
        # Estoque Confiança nem ganha o selo "Pronta" no app.
        if not dry_run:
            try:
                garantir_doc_marca(key, marca)
            except Exception as e:
                log(f"  '{marca}': falhou ao garantir doc-pai ({e})")
        criados = 0
        falhas_cpe = 0
        for sku, p in sorted(novos.items()):
            fields = {
                "nome": {"stringValue": p["nome"]},
                "preco": {"stringValue": fmt_preco(p["preco"])},
                "marca": {"stringValue": marca},
                "tipo": {"stringValue": marca},
                "sku": {"stringValue": sku},
                "disponivel": {"booleanValue": True},
            }
            if p.get("imagem"):
                fields["imagem"] = {"stringValue": p["imagem"]}
            try:
                st = cpe.consultar(sku)
                if st.get("fora_de_linha"):
                    fields["estoque175"] = {"integerValue": 0}
                    fields["estoque183"] = {"integerValue": 0}
                    fields["preco175"] = {"doubleValue": 0.0}
                    fields["preco183"] = {"doubleValue": 0.0}
                    fields["estoques"] = {"mapValue": {"fields": {
                        l: {"integerValue": 0} for l in LOJAS_TODAS}}}
                else:
                    fields["estoque175"] = {"integerValue":
                                            int(st.get("estoque175", 0))}
                    fields["estoque183"] = {"integerValue":
                                            int(st.get("estoque183", 0))}
                    fields["preco175"] = {"doubleValue":
                                          float(st.get("preco175", 0.0))}
                    fields["preco183"] = {"doubleValue":
                                          float(st.get("preco183", 0.0))}
                    if st.get("estoques"):
                        fields["estoques"] = {"mapValue": {"fields": {
                            l: {"integerValue": int(q)}
                            for l, q in sorted(st["estoques"].items())}}}
            except Exception as e:
                # Cria o produto mesmo sem estoque; a atualização diária
                # completa o estoque na próxima rodada.
                log(f"    PLU {sku}: CPEweb falhou ({e}) — criando sem estoque")
                falhas_cpe += 1
            if dry_run:
                log(f"    DRY RUN criaria confianca/{marca}/itens/{sku}: "
                    f"{p['nome']}")
            elif criar_doc_confianca(key, marca, sku, fields):
                criados += 1
            time.sleep(SLEEP_CPEWEB)
        if not dry_run:
            apagar_doc(key, "fila_marcas", item["id"])
        resumo_fila["marcas_processadas"].append(
            {"marca": marca, "produtos_novos": criados,
             "cpeweb_falhas": falhas_cpe})
        log(f"  '{marca}': {criados} produto(s) novo(s) criado(s)")
    return resumo_fila


# --------------------------------------------------------------------------
# Site da Confiança — raspagem das 16 buscas
# --------------------------------------------------------------------------
def parse_busca_html(html, busca):
    """Extrai os produtos de uma página de busca do site.
    Retorna dict sku -> {sku, nome, preco(float), imagem, disponivel, busca}."""
    soup = BeautifulSoup(html, "html.parser")
    achados = {}
    ignorar = ("search", "busca", "carrinho", "checkout", "login", "categoria",
               "minha-conta", "atendimento", "institucional")
    for a in soup.find_all("a", href=True):
        href = a["href"]
        if any(x in href.lower() for x in ignorar):
            continue
        sku = extrair_sku(href)
        if not sku or sku in achados:
            continue
        # Sobe até o cartão do produto: o ancestral mais próximo que tenha preço.
        card = a
        texto_card = ""
        for _ in range(8):
            card = card.parent
            if card is None or getattr(card, "name", None) in ("body", "html"):
                card = None
                break
            texto_card = card.get_text(" ", strip=True)
            if "R$" in texto_card and len(texto_card) < 800:
                break
        if card is None or "R$" not in texto_card:
            continue
        preco = parse_preco_site(texto_card)
        if preco is None:
            continue
        img = None
        for tag in card.find_all("img", src=True):
            if "ccstore" in tag["src"]:
                img = normalizar_imagem(tag["src"])
                break
        if img is None:
            tag = card.find("img", src=True)
            if tag:
                img = normalizar_imagem(tag["src"])
        nome = (a.get_text(" ", strip=True) or "").strip()
        if len(nome) < 4:
            for sel in ("h1", "h2", "h3", "h4", "strong", "span"):
                t = card.find(sel)
                if t and len(t.get_text(" ", strip=True)) > 4:
                    nome = t.get_text(" ", strip=True)
                    break
        nome = re.sub(r"\s+", " ", nome)
        nome = re.sub(r"\s*R\$.*$", "", nome).strip()
        if not nome:
            continue
        disponivel = "indispon" not in texto_card.lower()
        achados[sku] = {"sku": sku, "nome": nome, "preco": preco,
                        "imagem": img, "disponivel": disponivel,
                        "busca": busca}
    return achados


def parse_preco_site(texto):
    """Primeiro preço 'R$ X,XX' do texto — é o preço de venda (se houver
    '(de R$ Y)' o de venda vem primeiro)."""
    m = re.search(r"R\$\s*([\d.]+,\d{2})", texto)
    if not m:
        return None
    return parse_numero_br(m.group(1))


def url_busca(termo):
    return (f"{SITE_BASE}/sorocaba/search?Ntt={urllib.parse.quote(termo)}"
            "&Ns=product.analytics.factorQuantitySold30d|1")


def proxima_pagina_url(html, url_atual):
    """Link de próxima página, se existir (rel=next ou texto 'Próxima')."""
    soup = BeautifulSoup(html, "html.parser")
    a = soup.find("a", rel="next")
    if a and a.get("href"):
        return urllib.parse.urljoin(url_atual, a["href"])
    for a in soup.find_all("a", href=True):
        txt = (a.get_text() or "").strip().lower()
        if txt in ("próxima", "proxima", "next", "›", "»", ">"):
            return urllib.parse.urljoin(url_atual, a["href"])
    return None


def raspar_site_requests(buscas=None):
    """Raspagem com requests+BeautifulSoup. Retorna None se alguma busca
    falhar (HTTP != 200, bloqueio, erro de rede) — aí o chamador usa o
    fallback com Playwright. `buscas` permite raspar só um termo
    (ex.: uma marca nova da fila)."""
    sess = requests.Session()
    sess.headers.update({"User-Agent": UA_CHROME,
                         "Accept-Language": "pt-BR,pt;q=0.9",
                         "Accept": "text/html,application/xhtml+xml"})
    todos = {}
    for busca in (buscas or BUSCAS):
        url = url_busca(busca)
        for pagina_n in range(5):
            try:
                r = sess.get(url, timeout=30)
            except Exception as e:
                log(f"  [requests] busca '{busca}': erro de rede ({e})")
                return None
            if r.status_code != 200:
                log(f"  [requests] busca '{busca}': HTTP {r.status_code}")
                return None
            antes = len(todos)
            achados = parse_busca_html(r.text, busca)
            log(f"  [requests] '{busca}' p{pagina_n + 1}: {len(achados)} produtos")
            for sku, p in achados.items():
                if sku not in todos:
                    todos[sku] = p
            proxima = proxima_pagina_url(r.text, url)
            if not proxima or len(todos) == antes:
                break
            url = proxima
    return todos


def raspar_site_playwright(pagina, buscas=None):
    """Fallback: mesmo parser, mas carregando as páginas num Chromium de
    verdade (o site já bloqueou fetch simples com 403 antes)."""
    todos = {}
    for busca in (buscas or BUSCAS):
        url = url_busca(busca)
        for pagina_n in range(5):
            pagina.goto(url, wait_until="domcontentloaded", timeout=60000)
            try:
                pagina.wait_for_selector("text=R$", timeout=20000)
            except Exception:
                log(f"  [playwright] '{busca}': nenhum 'R$' na página")
            html = pagina.content()
            antes = len(todos)
            achados = parse_busca_html(html, busca)
            log(f"  [playwright] '{busca}' p{pagina_n + 1}: {len(achados)} produtos")
            for sku, p in achados.items():
                if sku not in todos:
                    todos[sku] = p
            proxima = proxima_pagina_url(html, url)
            if not proxima or len(todos) == antes:
                break
            url = proxima
    return todos


# --------------------------------------------------------------------------
# CPEweb — Playwright (login com navegador de verdade, o caminho provado)
# --------------------------------------------------------------------------
class ErroCPEWeb(Exception):
    pass


class CPEWeb:
    def __init__(self, pagina, usuario, senha):
        self.pagina = pagina
        self.usuario = usuario
        self.senha = senha

    def _campo_senha_visivel(self):
        try:
            return self.pagina.locator(
                'input[type="password"]:visible').count() > 0
        except Exception:
            return False

    def login(self):
        p = self.pagina
        p.goto(LOGIN_URL, wait_until="domcontentloaded", timeout=60000)
        if not self._campo_senha_visivel():
            log("  CPEweb: já logado (sem campo de senha)")
            return
        # Seletores genéricos: a página de login do CPEweb é um form ASP.NET
        # com campo de usuário, campo de senha e botão de entrar.
        p.locator('input[type="password"]:visible').first.fill(self.senha)
        p.locator('input[type="text"]:visible, input[type="email"]:visible, '
                  'input:not([type]):visible').first.fill(self.usuario)
        p.locator('input[type="submit"]:visible, '
                  'button[type="submit"]:visible').first.click()
        try:
            p.wait_for_selector("text=Consulta Preço", timeout=30000)
        except Exception:
            raise ErroCPEWeb(
                "login falhou: o menu não apareceu (usuário/senha?)")
        log("  CPEweb: login OK")

    def consultar(self, plu):
        """Uma consulta por PLU, com 1 retentativa em erro transitório."""
        ultimo_erro = None
        for tentativa in (1, 2):
            try:
                return self._consultar_uma_vez(plu)
            except Exception as e:
                # ErroCPEWeb ou timeout do Playwright (ex.: página lenta):
                # tenta de novo uma vez antes de desistir deste PLU.
                ultimo_erro = e
                if tentativa == 1:
                    log(f"    PLU {plu}: tentativa 1 falhou ({e}); de novo")
                    time.sleep(2)
        raise ultimo_erro

    def _consultar_uma_vez(self, plu):
        p = self.pagina
        p.goto(CONSULTA_URL, wait_until="domcontentloaded", timeout=60000)
        if self._campo_senha_visivel():
            log("    sessão expirou; logando de novo")
            self.login()
            p.goto(CONSULTA_URL, wait_until="domcontentloaded", timeout=60000)
        # Tipo da busca = PLU (dropdown ou radios).
        selecionado = False
        for i in range(p.locator("select:visible").count()):
            sel = p.locator("select:visible").nth(i)
            try:
                opcoes = sel.locator("option").all_text_contents()
            except Exception:
                continue
            if any("PLU" in (o or "") for o in opcoes):
                sel.select_option(label="PLU")
                selecionado = True
                break
        if not selecionado:
            radios = p.locator('input[type="radio"]:visible')
            for i in range(radios.count()):
                try:
                    rotulo = radios.nth(i).evaluate(
                        "el => el.closest('label') ? "
                        "el.closest('label').innerText : "
                        "(el.parentElement ? el.parentElement.innerText : '')"
                    ) or ""
                except Exception:
                    rotulo = ""
                if "PLU" in rotulo:
                    radios.nth(i).check()
                    selecionado = True
                    break
        if not selecionado:
            raise ErroCPEWeb("não achei o seletor de tipo PLU na página")
        # Campo de busca: o nome HTML do ASP.NET vem "mangled"
        # (ex.: ctl00$...$txtBusca), então o seletor exato
        # name="txtBusca" não casa nada — na run #4 o robô caiu no
        # primeiro input de texto genérico (campo errado), a busca foi
        # vazia e a página devolveu "Apenas números devem ser
        # digitados!". Casar pelo SUFIXO do nome.
        campos = p.locator('input[name$="txtBusca"]:visible')
        busca = (campos.first if campos.count() > 0
                 else p.locator('input[type="text"]:visible').first)
        # Trocar o Tipo pode disparar postback e limpar o campo: esperar
        # assentar antes de digitar.
        time.sleep(1)
        busca.fill("")
        busca.fill(plu)
        # Confere o que realmente ficou no campo: se não for o PLU, o
        # campo está errado ou foi limpo — falhar alto em vez de buscar
        # vazio e receber "Apenas números devem ser digitados!".
        try:
            valor = busca.input_value(timeout=5000)
        except Exception:
            valor = None
        if valor != plu:
            raise ErroCPEWeb(
                f"campo de busca com valor inesperado: {valor!r} "
                f"(esperado {plu!r})")
        # Botão Buscar pelo texto/valor exato: o primeiro submit genérico
        # da página pode ser o "×" de limpar, que não dispara a busca.
        botoes = p.locator('input[value="Buscar"]:visible, '
                           'button:has-text("Buscar"):visible')
        botao = (botoes.first if botoes.count() > 0
                 else p.locator('input[type="submit"]:visible, '
                                'button[type="submit"]:visible').first)
        botao.click()
        # A busca é assíncrona (postback AJAX/UpdatePanel): a grade com o
        # cabeçalho LOJA já existe vazia antes da busca, então esperar a
        # tabela não prova nada. Esperar o resultado chegar de fato,
        # sondando o texto das tabelas (a espera por seletor exótico
        # falhava na hora na run #3, sem esperar nada).
        tem_grade = self._esperar_resultado(p, timeout=20)
        texto = (p.locator("body").inner_text(timeout=10000) or "")
        fora = "fora de linha" in texto.lower()
        if fora:
            return {"estoques": {l: 0 for l in LOJAS_TODAS},
                    "estoque175": 0, "preco175": 0.0,
                    "estoque183": 0, "preco183": 0.0,
                    "fora_de_linha": True}
        if not tem_grade:
            if not getattr(self, "_debug_form_logado", False):
                try:
                    html = p.locator("form").first.inner_html(
                        timeout=5000) or ""
                    log("    HTML do form (primeiros 2000 chars): "
                        + repr(html[:2000]))
                except Exception as e:
                    log(f"    não consegui ler o HTML do form ({e})")
                self._debug_form_logado = True
            raise ErroCPEWeb(
                "grade de resultado não apareceu; trecho: "
                + repr(texto[:200]))
        resultado = self._ler_grade(p)
        resultado["fora_de_linha"] = False
        return resultado

    def _esperar_resultado(self, p, timeout=20):
        """Sonda as tabelas até o resultado da busca aparecer.

        A única prova de que o resultado chegou é uma linha com a loja
        175/183, ou o texto "fora de linha". Usa só inner_text + Python
        (nenhum seletor exótico).
        """
        fim = time.time() + timeout
        while time.time() < fim:
            try:
                texto = p.locator("body").inner_text(timeout=5000) or ""
            except Exception:
                texto = ""
            if "fora de linha" in texto.lower():
                return True
            try:
                for t in p.locator("table").all():
                    try:
                        tt = t.inner_text(timeout=5000) or ""
                    except Exception:
                        continue
                    for ln in tt.splitlines():
                        cels = ln.split("\t")
                        if cels and cels[0].strip() in LOJAS:
                            return True
            except Exception:
                pass
            time.sleep(0.5)
        return False

    def _ler_grade(self, p):
        """Lê a tabela LOJA/ESTOQUE/PREÇO e devolve o estoque de TODAS
        as lojas da grade (mapa 'estoques'), mantendo estoque175/183
        e preco175/183 por compatibilidade."""
        tabelas = p.locator("table")
        for i in range(tabelas.count()):
            t = tabelas.nth(i)
            linhas = t.locator("tr")
            cab = None
            i_loja = i_est = i_preco = None
            resultado = {"fora_de_linha": False, "estoques": {}}
            for j in range(linhas.count()):
                cels = linhas.nth(j).locator("th, td").all_text_contents()
                cels = [c.strip() for c in cels]
                if cab is None:
                    upper = [c.upper() for c in cels]
                    if "LOJA" in upper and "ESTOQUE" in upper:
                        cab = upper
                        i_loja = upper.index("LOJA")
                        i_est = upper.index("ESTOQUE")
                        i_preco = (upper.index("PREÇO") if "PREÇO" in upper
                                   else upper.index("PRECO")
                                   if "PRECO" in upper else None)
                    continue
                if len(cels) <= max(i_loja, i_est, i_preco or 0):
                    continue
                loja = re.sub(r"\D", "", cels[i_loja])
                if not loja:
                    continue
                estoque = parse_numero_br(cels[i_est])
                preco = (parse_numero_br(cels[i_preco])
                         if i_preco is not None else 0.0)
                resultado["estoques"][loja] = (
                    int(estoque) if estoque is not None else 0)
                if loja in ("175", "183"):
                    resultado[f"estoque{loja}"] = resultado["estoques"][loja]
                    resultado[f"preco{loja}"] = (
                        float(preco) if preco is not None else 0.0)
            if resultado["estoques"]:
                resultado.setdefault("estoque175", 0)
                resultado.setdefault("preco175", 0.0)
                resultado.setdefault("estoque183", 0)
                resultado.setdefault("preco183", 0.0)
                return resultado
        raise ErroCPEWeb("grade sem linhas de lojas")


# --------------------------------------------------------------------------
# Execução principal
# --------------------------------------------------------------------------
def main():
    ap = argparse.ArgumentParser(
        description="Atualiza a aba Estoque Confiança (site + CPEweb).")
    ap.add_argument("--dry-run", action="store_true",
                    help="só mostra o que mudaria, não grava no Firestore")
    grupo = ap.add_mutually_exclusive_group()
    grupo.add_argument("--somente-fila", action="store_true",
                       help="processa só a fila de marcas e sai")
    grupo.add_argument("--somente-site", action="store_true",
                       help="só site Confiança (preços/itens novos/fotos)")
    grupo.add_argument("--somente-cpeweb", action="store_true",
                       help="só CPEweb (estoque/PLU/chegadas)")
    args = ap.parse_args()

    usuario = os.environ.get("CPEWEB_USER")
    senha = os.environ.get("CPEWEB_PASS")
    if not args.somente_site and (not usuario or not senha):
        print("ERRO: defina CPEWEB_USER e CPEWEB_PASS "
              "(Secrets do repositório).", file=sys.stderr)
        return 2

    resumo = {
        "data": datetime.now(timezone.utc).isoformat(),
        "dry_run": args.dry_run,
        "firestore_docs": 0,
        "modo": None,
        "site": {"buscas": len(BUSCAS), "produtos_encontrados": 0,
                 "skus_cobertos": 0, "nao_encontrados": [],
                 "produtos_novos": 0, "metodo": None},
        "cpeweb": {"consultados": 0, "ok": 0, "fora_de_linha": [],
                   "falhas": []},
        "atualizacoes": {"docs_atualizados": 0, "por_campo": {}},
        "fila": {"marcas_processadas": [], "removidas_sem_resultado": [],
                 "descartadas": 0},
        "chegadas": 0,
        "erros": [],
    }
    codigo_saida = 0

    try:
        # --- 1. Firestore: lista de SKUs vem daqui ---
        log("Firestore: lendo docs da coleção confianca...")
        key = obter_api_key()
        try:
            docs = listar_docs_confianca(key)
            log(f"  consulta por grupo: {len(docs)} docs")
        except Exception as e:
            detalhe = ""
            if isinstance(e, urllib.error.HTTPError):
                try:
                    detalhe = " " + e.read().decode(
                        "utf-8", "replace")[:300]
                except Exception:
                    pass
            log(f"  consulta por grupo falhou ({e}){detalhe}; "
                f"tentando por categoria")
            docs = listar_docs_por_categoria(key)
            log(f"  por categoria: {len(docs)} docs")
        if not docs:
            raise RuntimeError("nenhum doc com SKU lido do Firestore")
        resumo["firestore_docs"] = len(docs)

        # Termos buscados no site: os 16 fixos + as marcas que já estão
        # na aba (uma marca adicionada no app entra aqui sozinha e seus
        # produtos continuam com nome/preço atualizados todo dia).
        termos_site = list(dict.fromkeys(
            list(BUSCAS) + sorted({i["categoria"] for i in docs.values()})))
        resumo["site"]["buscas"] = len(termos_site)

        # Marcas com itens mas sem doc-pai não aparecem no app: cria os
        # docs-pai que faltam antes de qualquer outra coisa.
        garantir_docs_marcas(key, docs, args.dry_run)

        # Aba Chegou Mercadoria: apaga chegadas com mais de 5 dias.
        limpar_chegadas_antigas(key, args.dry_run)

        # Pedidos dos botões do app: mesmo no modo somente-fila,
        # roda o modo pedido (site/cpeweb/tudo) em vez de só a
        # fila. Site + CPEweb pedidos juntos = atualização completa.
        gatilhos = listar_gatilhos(key)
        if args.somente_site:
            modo = "site"
            gatilhos_atender = list(gatilhos.get("site", []))
        elif args.somente_cpeweb:
            modo = "cpeweb"
            gatilhos_atender = list(gatilhos.get("cpeweb", []))
        elif args.somente_fila and gatilhos:
            tipos = set(gatilhos)
            if "tudo" in tipos or {"site", "cpeweb"} <= tipos:
                modo = "tudo"
            elif "site" in tipos:
                modo = "site"
            else:
                modo = "cpeweb"
            gatilhos_atender = [gid for ids in gatilhos.values()
                                 for gid in ids]
        elif args.somente_fila:
            modo = "fila"
            gatilhos_atender = []
        else:
            modo = "tudo"
            gatilhos_atender = [gid for ids in gatilhos.values()
                                 for gid in ids]
        resumo["modo"] = modo
        if gatilhos:
            log(f"pedido(s) pelo app {sorted(gatilhos)} — modo: {modo}")
        else:
            log(f"modo: {modo}")

        # --- 1b. Somente fila: processa as marcas pendentes e sai ---
        if modo == "fila":
            pendentes = [f for f in listar_fila_marcas(key)
                         if (f.get("status") or "pendente") == "pendente"]
            if not pendentes:
                log("fila de marcas vazia — nada a fazer")
                return 0
            from playwright.sync_api import sync_playwright
            with sync_playwright() as pw:
                navegador = pw.chromium.launch(headless=True,
                                               args=["--no-sandbox"])
                pagina = navegador.new_page()
                try:
                    cpe = CPEWeb(pagina, usuario, senha)
                    cpe.login()
                    processar_fila_marcas(key, cpe, pagina, docs,
                                          resumo["fila"], args.dry_run)
                finally:
                    navegador.close()
            return 0

        # --- 2. Site da Confiança + 3. CPEweb (mesmo navegador) ---
        from playwright.sync_api import sync_playwright
        with sync_playwright() as pw:
            navegador = pw.chromium.launch(headless=True,
                                           args=["--no-sandbox"])
            pagina = navegador.new_page()
            site = {}
            estoque = {}
            try:
              if modo != "cpeweb":
                log(f"Site da Confiança: raspando {len(termos_site)} buscas "
                    f"(requests)...")
                site = raspar_site_requests(termos_site)
                if site is None or not site:
                    log("requests falhou/bloqueado ou não achou nada — "
                        "tentando via Playwright")
                    site = raspar_site_playwright(pagina, termos_site)
                    resumo["site"]["metodo"] = "playwright"
                else:
                    resumo["site"]["metodo"] = "requests"
                resumo["site"]["produtos_encontrados"] = len(site)
                cobertura = len(set(site) & set(docs))
                resumo["site"]["skus_cobertos"] = cobertura
                resumo["site"]["nao_encontrados"] = sorted(
                    s for s in docs if s not in site)
                log(f"site: {len(site)} produtos; "
                    f"cobrindo {cobertura}/{len(docs)} SKUs da aba")
                if cobertura < len(docs) * COBERTURA_MINIMA_SITE:
                    raise RuntimeError(
                        f"cobertura do site muito baixa "
                        f"({cobertura}/{len(docs)}) — raspagem falhou?")
                if resumo["site"]["nao_encontrados"]:
                    log("  não encontrados no site (ficam como estão): "
                        + ", ".join(resumo["site"]["nao_encontrados"][:20]))

              if modo != "site":
                  log("CPEweb: login...")
                  cpe = CPEWeb(pagina, usuario, senha)
                  cpe.login()
                  # Marcas adicionadas no app aguardando raspagem
                  # (precisa site + CPEweb: só na atualização completa).
                  if modo == "tudo":
                      processar_fila_marcas(key, cpe, pagina, docs,
                                            resumo["fila"], args.dry_run)
                  falhas_seguidas = 0
                  for idx, sku in enumerate(sorted(docs), 1):
                      try:
                          r = cpe.consultar(sku)
                          estoque[sku] = r
                          falhas_seguidas = 0
                          if r.get("fora_de_linha"):
                              resumo["cpeweb"]["fora_de_linha"].append(sku)
                      except Exception as e:
                          # ErroCPEWeb ou timeout do Playwright: registra a
                          # falha deste PLU e segue — uma página lenta não
                          # pode abortar a rodada inteira.
                          resumo["cpeweb"]["falhas"].append(
                              {"sku": sku, "erro": str(e)})
                          log(f"    PLU {sku}: FALHOU ({e})")
                          falhas_seguidas += 1
                          if falhas_seguidas >= 3:
                              raise RuntimeError(
                                  "CPEweb não retornou resultado em 3 PLUs "
                                  "seguidos — abortando cedo para não gastar "
                                  "a rodada inteira")
                      resumo["cpeweb"]["consultados"] = idx
                      if idx % 40 == 0:
                          log(f"  CPEweb {idx}/{len(docs)} "
                              f"falhas={len(resumo['cpeweb']['falhas'])}")
                      time.sleep(SLEEP_CPEWEB)
                  resumo["cpeweb"]["ok"] = len(estoque)
                  log(f"CPEweb: {len(estoque)}/{len(docs)} OK; "
                      f"fora de linha: {len(resumo['cpeweb']['fora_de_linha'])}; "
                      f"falhas: {len(resumo['cpeweb']['falhas'])}")
            finally:
                navegador.close()

        if modo != "site" and len(resumo["cpeweb"]["falhas"]) > len(docs) * LIMITE_FALHAS_CPEWEB:
            raise RuntimeError(
                f"consultas CPEweb falharam demais "
                f"({len(resumo['cpeweb']['falhas'])}/{len(docs)})")

        # --- 4. Monta as mudanças (só campos que mudam) ---
        mudancas = []
        por_campo = {}
        chegadas_por_sku = {}
        for sku, info in docs.items():
            cur = info["fields"]
            upd = {}
            masks = []

            def setf(nome, valor, tipo):
                old = fv(cur, nome)
                if old != valor:
                    upd[nome] = {tipo: valor}
                    masks.append(nome)

            s = site.get(sku)
            if s:
                setf("nome", s["nome"], "stringValue")
                setf("preco", fmt_preco(s["preco"]), "stringValue")
                if s.get("imagem"):
                    setf("imagem", s["imagem"], "stringValue")
                setf("disponivel", bool(s["disponivel"]), "booleanValue")
            st = estoque.get(sku)
            if st:
                chegadas_sku = detectar_chegadas(sku, info, st, s)
                if chegadas_sku:
                    chegadas_por_sku[sku] = chegadas_sku
                setf("estoque175", int(st["estoque175"]), "integerValue")
                setf("estoque183", int(st["estoque183"]), "integerValue")
                setf("preco175", float(st["preco175"]), "doubleValue")
                setf("preco183", float(st["preco183"]), "doubleValue")
                # Mapa com o estoque de todas as lojas da grade (é o
                # que a aba usa para as lojas marcadas em Configurações).
                if st.get("estoques"):
                    novo_mapa = {l: int(q)
                                 for l, q in st["estoques"].items()}
                    atual = fv(cur, "estoques") or {}
                    atual_mapa = {}
                    if isinstance(atual, dict):
                        campos = atual.get("mapValue", {}).get("fields", {})
                        for l, vv in campos.items():
                            try:
                                atual_mapa[l] = int(vv.get("integerValue", 0))
                            except Exception:
                                pass
                    if atual_mapa != novo_mapa:
                        upd["estoques"] = {"mapValue": {"fields": {
                            l: {"integerValue": q}
                            for l, q in sorted(novo_mapa.items())}}}
                        masks.append("estoques")
            if upd:
                mudancas.append({"sku": sku, "categoria": info["categoria"],
                                 "id": info["id"], "updates": upd,
                                 "masks": masks})
                for m in masks:
                    por_campo[m] = por_campo.get(m, 0) + 1
        resumo["atualizacoes"]["por_campo"] = por_campo
        log(f"docs com mudança: {len(mudancas)}/{len(docs)} — {por_campo}")

        # Itens novos do site (só no modo somente-site): produto
        # disponível, ainda fora da aba, encontrado na busca de uma
        # marca que já existe na aba. Entra sem estoque — o CPEweb
        # completa na próxima atualização completa/só CPEweb.
        novos_site = []
        if modo == "site":
            categorias = {i["categoria"] for i in docs.values()}
            for sku, item in sorted(site.items()):
                marca = (item.get("busca") or "").strip().lower()
                if sku in docs or marca not in categorias:
                    continue
                if not item.get("disponivel"):
                    continue
                novos_site.append((marca, sku, item))
            log(f"itens novos no site: {len(novos_site)}")

        total_chegadas = sum(len(v) for v in chegadas_por_sku.values())
        log(f"chegadas detectadas: {total_chegadas}")
        if args.dry_run:
            registrar_chegadas(
                key,
                [c for v in chegadas_por_sku.values() for c in v],
                dry_run=True)
            log("DRY RUN — nada foi gravado.")
            for c in mudancas[:15]:
                log(f"  {c['categoria']} | {c['sku']} -> {list(c['masks'])}")
            if len(mudancas) > 15:
                log(f"  ... e mais {len(mudancas) - 15}")
            for marca, sku, item in novos_site[:15]:
                log(f"  DRY RUN criaria confianca/{marca}/itens/{sku}: "
                    f"{item['nome']}")
            resumo["site"]["produtos_novos"] = len(novos_site)
            resumo["atualizacoes"]["docs_atualizados"] = len(mudancas)
            return 0

        # --- 5. PATCH ---
        ok = 0
        skus_ok = set()
        falhas_patch = []
        for i, c in enumerate(mudancas, 1):
            try:
                patch_doc(key, c["categoria"], c["id"], c["updates"],
                          c["masks"])
                ok += 1
                skus_ok.add(c["sku"])
            except Exception as e:
                falhas_patch.append({"sku": c["sku"], "erro": str(e)})
                log(f"  PATCH FAIL {c['categoria']} / {c['sku']}: {e}")
            if i % 40 == 0:
                log(f"  PATCH {i}/{len(mudancas)} ok={ok}")
        resumo["atualizacoes"]["docs_atualizados"] = ok
        resumo["erros"] = falhas_patch
        # Cria os itens novos do site (modo somente-site).
        criados_site = 0
        for marca, sku, item in novos_site:
            fields = {
                "nome": {"stringValue": item["nome"]},
                "preco": {"stringValue": fmt_preco(item["preco"])},
                "marca": {"stringValue": marca},
                "tipo": {"stringValue": marca},
                "sku": {"stringValue": sku},
                "disponivel": {"booleanValue": True},
            }
            if item.get("imagem"):
                fields["imagem"] = {"stringValue": item["imagem"]}
            try:
                garantir_doc_marca(key, marca)
                if criar_doc_confianca(key, marca, sku, fields):
                    criados_site += 1
                    log(f"  item novo: {marca} | {sku} | {item['nome']}")
            except Exception as e:
                falhas_patch.append({"sku": sku, "erro": str(e)})
                log(f"  falhou ao criar item novo {marca}/{sku}: {e}")
        resumo["site"]["produtos_novos"] = criados_site
        if novos_site:
            log(f"itens novos criados: {criados_site}/{len(novos_site)}")
        # Chegou Mercadoria: grava as chegadas dos produtos cuja
        # atualização deu certo nesta rodada.
        resumo["chegadas"] = registrar_chegadas(
            key,
            [c for sku, v in chegadas_por_sku.items()
             if sku in skus_ok for c in v],
            dry_run=False)
        log(f"PATCH: ok={ok} falhas={len(falhas_patch)}")
        if falhas_patch:
            codigo_saida = 1

        # --- 6. Verificação por amostra ---
        if ok:
            amostra = mudancas[::max(1, len(mudancas) // 12)][:12]
            bons = 0
            for c in amostra:
                try:
                    d = ler_doc(key, c["categoria"], c["id"])
                    f = d.get("fields", {})
                    if "estoque175" in c["updates"]:
                        exp = c["updates"]["estoque175"].get("integerValue")
                        got = f.get("estoque175", {}).get("integerValue")
                    elif "preco" in c["updates"]:
                        exp = c["updates"]["preco"].get("stringValue")
                        got = f.get("preco", {}).get("stringValue")
                    else:
                        exp = got = None
                    if exp is None or str(exp) == str(got):
                        bons += 1
                except Exception as e:
                    log(f"  verificação falhou {c['sku']}: {e}")
            log(f"verificação por amostra: {bons}/{len(amostra)} OK")
            if bons < len(amostra):
                codigo_saida = 1

        concluir_gatilhos(key, gatilhos_atender, args.dry_run)

    except Exception as e:
        log(f"ERRO FATAL: {e}")
        resumo["erros"].append({"fatal": str(e)})
        codigo_saida = 1
    finally:
        try:
            with open("atualizar-resumo.json", "w", encoding="utf-8") as f:
                json.dump(resumo, f, ensure_ascii=False, indent=1)
            log("resumo salvo: atualizar-resumo.json")
        except Exception as e:
            print(f"não consegui gravar o resumo: {e}", file=sys.stderr)
        print("RESUMO: " + json.dumps({
            "docs": resumo["firestore_docs"],
            "site_cobertos": resumo["site"]["skus_cobertos"],
            "cpeweb_ok": resumo["cpeweb"]["ok"],
            "cpeweb_falhas": len(resumo["cpeweb"]["falhas"]),
            "modo": resumo["modo"],
            "produtos_novos_site": resumo["site"]["produtos_novos"],
            "docs_atualizados": resumo["atualizacoes"]["docs_atualizados"],
            "por_campo": resumo["atualizacoes"]["por_campo"],
            "fila_marcas": len(resumo["fila"]["marcas_processadas"]),
            "fila_removidas": resumo["fila"]["removidas_sem_resultado"],
        }, ensure_ascii=False))

    return codigo_saida


if __name__ == "__main__":
    sys.exit(main())
