import { db } from './firebase.js';
import { getMarcasConfig, getMarcasConfiancaConfig, getLojasConfiancaConfig, lojasVisiveis, LOJAS_CONFIANCA, nomeLoja } from './configs.js?v=10';


/**
 * Aba "Chegou Mercadoria": chegadas registradas pelo robô de
 * atualização quando a quantidade de um produto aumenta numa loja
 * (coleção 'chegadas' no Firestore). Mostra só as lojas marcadas em
 * Configurações, só as marcas marcadas no card "Marcas — Estoque
 * Confiança" (marca desmarcada ou excluída continua salva no
 * Firebase, só não aparece aqui) e só os últimos 5 dias.
 * Agrupado por loja e, dentro da loja, por marca — os dois níveis
 * fechados, com setinha para expandir, igual ao Estoque Confiança.
 * Visual compacto (linhas, não a grade do estoque): foto pequena
 * à esquerda; à direita nome, preço/PLU e, embaixo, a quantidade
 * que chegou, a data e a comparação.
 * O estilo fica em scss/style.css (#chegou_mercadoria).
 */

const DIAS_VISIVEIS = 5;

export async function rodarChegouMercadoria() {

  const container = document.getElementById('chegou_mercadoria');

  if (!container) return;

  container.innerHTML = '<p class="chegou_aviso">Carregando chegadas...</p>';

  try {

    const { collection, getDocs } = await import("https://www.gstatic.com/firebasejs/9.6.1/firebase-firestore.js");

    // Só as lojas marcadas em Configurações (sem config, 175 e 183).
    const cfgLojas = await getLojasConfiancaConfig();
    const visiveis = lojasVisiveis(cfgLojas);

    // Marcas do Confiança têm config própria (configs/marcas_confianca).
    // Sem config salva, usa a do Estoque Tauste — mesma regra da aba
    // Estoque Confiança. Marca desmarcada ou excluída (✕) não aparece.
    const cfgConfRaw = await getMarcasConfiancaConfig();
    const cfgMarcas = Object.keys(cfgConfRaw).length ? cfgConfRaw : await getMarcasConfig();
    const excluidasConf = Array.isArray(cfgConfRaw._excluidas) ? cfgConfRaw._excluidas : [];

    const marcaVisivel = marca => {
      if (excluidasConf.includes(marca)) return false;
      // Se não existir config da marca, mostra por padrão (visivel: true)
      return cfgMarcas[marca] ? cfgMarcas[marca].visivel !== false : true;
    };

    // Marca excluída some da coleção 'confianca'; chegada dela que
    // ainda estiver salva não aparece (a exclusão também apaga as
    // chegadas, isto aqui é a trava para registro antigo).
    const categoriasSnap = await getDocs(collection(db, 'confianca'));
    const marcasExistentes = new Set(categoriasSnap.docs.map(d => d.id));

    const snap = await getDocs(collection(db, 'chegadas'));

    const limite = Date.now() - DIAS_VISIVEIS * 24 * 60 * 60 * 1000;

    const chegadas = [];
    let escondidasPorMarca = 0;
    snap.forEach(docChegada => {
      const c = docChegada.data();
      const quando = Date.parse(c.criado_em || '');
      if (Number.isNaN(quando) || quando < limite) return;
      if (!visiveis[String(c.loja)]) return;
      if (!marcasExistentes.has(c.marca || 'sem marca')) {
        escondidasPorMarca++;
        return;
      }
      if (!marcaVisivel(c.marca || 'sem marca')) {
        escondidasPorMarca++;
        return;
      }
      chegadas.push({ ...c, quando });
    });

    if (!chegadas.length) {
      container.innerHTML = escondidasPorMarca
        ? '<p class="chegou_aviso">As chegadas dos últimos 5 dias são de marcas desmarcadas em Configurações.</p>'
        : '<p class="chegou_aviso">Nenhuma mercadoria chegou nos últimos 5 dias.</p>';
      return;
    }

    // Mais recentes primeiro dentro de cada marca.
    chegadas.sort((a, b) => b.quando - a.quando);

    // Agrupa loja -> marca -> itens.
    const porLoja = new Map();
    for (const c of chegadas) {
      const loja = String(c.loja);
      const marca = c.marca || 'sem marca';
      if (!porLoja.has(loja)) porLoja.set(loja, new Map());
      const porMarca = porLoja.get(loja);
      if (!porMarca.has(marca)) porMarca.set(marca, []);
      porMarca.get(marca).push(c);
    }

    // Lojas na ordem da grade do CPEweb (175 antes de 183 etc.).
    const lojasOrdenadas = [...porLoja.keys()].sort((a, b) => {
      const ia = LOJAS_CONFIANCA.findIndex(l => l.numero === a);
      const ib = LOJAS_CONFIANCA.findIndex(l => l.numero === b);
      return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
    });

    container.innerHTML = '';

    for (const numeroLoja of lojasOrdenadas) {

      const porMarca = porLoja.get(numeroLoja);
      const totalLoja = [...porMarca.values()].reduce((soma, itens) => soma + itens.length, 0);
      const loja = LOJAS_CONFIANCA.find(l => l.numero === numeroLoja);
      const nomeDaLoja = loja ? nomeLoja(loja) : `Loja ${numeroLoja}`;

      const idLoja = 'chegou-loja-' + numeroLoja;

      const tituloLoja = document.createElement('div');
      tituloLoja.className = 'chegou_marca chegou_loja';
      tituloLoja.dataset.target = idLoja;
      tituloLoja.innerHTML = `
        <span class="chegou_marca_nome">${nomeDaLoja}</span>
        <span class="chegou_marca_qtd">${totalLoja} ${totalLoja === 1 ? 'chegada' : 'chegadas'}</span>
        <span class="chegou_seta">▸</span>
      `;

      const listaLoja = document.createElement('div');
      // Tudo fechado; só abre ao clicar, igual ao Estoque Confiança.
      listaLoja.className = 'chegou_lista chegou_fechada';
      listaLoja.id = idLoja;

      container.append(tituloLoja, listaLoja);

      // Marcas na ordem salva em Configurações; sem ordem, a que
      // teve a chegada mais nova vem primeiro.
      const marcasOrdenadas = [...porMarca.keys()].sort((a, b) => {
        const ordemA = cfgMarcas[a]?.ordem ?? 999;
        const ordemB = cfgMarcas[b]?.ordem ?? 999;
        if (ordemA !== ordemB) return ordemA - ordemB;
        return porMarca.get(b)[0].quando - porMarca.get(a)[0].quando;
      });

      for (const marca of marcasOrdenadas) {

        const itens = porMarca.get(marca);
        const idMarca = idLoja + '-' + marca.toLowerCase().replace(/\s+/g, '_');

        const tituloMarca = document.createElement('div');
        tituloMarca.className = 'chegou_marca';
        tituloMarca.dataset.target = idMarca;
        tituloMarca.innerHTML = `
          <span class="chegou_marca_nome">${marca.toUpperCase()}</span>
          <span class="chegou_marca_qtd">${itens.length} ${itens.length === 1 ? 'chegada' : 'chegadas'}</span>
          <span class="chegou_seta">▸</span>
        `;

        const listaMarca = document.createElement('div');
        listaMarca.className = 'chegou_lista chegou_fechada';
        listaMarca.id = idMarca;

        listaLoja.append(tituloMarca, listaMarca);

        for (const item of itens) {

          const linha = document.createElement('div');
          linha.className = 'chegou_item';

          let preco = item.preco;
          if (typeof preco === 'string') preco = preco.replace(',', '.');
          preco = Number(preco);

          const data = new Date(item.quando).toLocaleDateString('pt-BR');
          const fmt = n => (typeof n === 'number' ? n.toLocaleString('pt-BR') : '—');

          linha.innerHTML = `
            <img class="chegou_foto" src="${item.imagem ?? ''}" alt="" loading="lazy">
            <div class="chegou_info">
              <p class="chegou_nome">${item.nome ?? 'Sem nome'}</p>
              <p class="chegou_detalhe">${!isNaN(preco)
                ? preco.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
                : '—'} • PLU ${item.sku ?? '—'}</p>
              <p class="chegou_qtd">📦 Chegou ${fmt(item.chegou)} un. • ${data}</p>
              <p class="chegou_comparacao">tinha ${fmt(item.quantidade_anterior)} → ficou ${fmt(item.quantidade_nova)}</p>
            </div>
          `;

          listaMarca.appendChild(linha);

        }

      }

    }

    ativarAccordionChegou(container);

  } catch (err) {
    console.error('❌ Erro ao carregar chegadas:', err);
    container.innerHTML = '<p class="chegou_aviso">Erro ao carregar dados.</p>';
  }

}


function ativarAccordionChegou(container) {

  container.querySelectorAll('.chegou_marca').forEach(titulo => {

    titulo.onclick = () => {

      const alvo = document.getElementById(titulo.dataset.target);

      if (!alvo) return;

      const aberta = alvo.classList.toggle('chegou_aberta');
      alvo.classList.toggle('chegou_fechada', !aberta);

      const seta = titulo.querySelector('.chegou_seta');
      if (seta) seta.textContent = aberta ? '▾' : '▸';

    };

  });

}
