import { el, hojeISO, toque } from './utils.js';
import { anexarSugestoes } from './sugestoes.js?v=1';
import { getConfigs, getMarcasConfig, normalizarHorarios } from './configs.js?v=10'; // Importado getMarcasConfig
import { db } from './firebase.js'; // Importado db
import { 
    collection, 
    getDocs, 
    doc, 
    setDoc, 
    deleteDoc, 
    query, 
    orderBy 
} from "https://www.gstatic.com/firebasejs/9.6.1/firebase-firestore.js";

/* ============================================================
   1. ACESSO AOS PLUGINS NATIVOS (CAPACITOR)
============================================================ */
const Plugins = window.Capacitor?.Plugins;
const Filesystem = Plugins?.Filesystem;
const FileOpener = Plugins?.FileOpener;
const Share = Plugins?.Share;
/* LocalNotifications: acesso PREGUIÇOSO, na hora do uso. A ponte
   do Capacitor pode injetar os plugins DEPOIS do carregamento
   deste módulo (o app abre a página embutida e redireciona para
   o site); capturar numa const no topo guardaria undefined para
   sempre e nenhuma permissão seria pedida. */
function obterLocalNotifications() {
    return window.Capacitor?.Plugins?.LocalNotifications;
}

/* Estado do PDF gerado (para o modal de visualização) */
let pdfBlob = null;
let pdfBlobUrl = null;
let pdfNomeArquivo = '';
let pdfResumo = '';

/* Nomes dos produtos para o dropdown de sugestões (seção 3) */
let nomesSugestoes = [];
let validadesCarregadas = []; // validades do usuário, para a pesquisa filtrar sem buscar de novo
let diasAvisoAtual = 7; // diasAviso da config, usado no destaque amarelo da lista

/* Minúsculas sem acento e sem espaços duplos, para comparar
   nomes dos dois estoques e para a pesquisa da lista. */
function normalizarNome(s) {
    return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim();
}

/* Dias (calendário) entre hoje e a data ISO (YYYY-MM-DD).
   Hoje = 0, amanhã = 1, ontem = -1. É a MESMA conta no banner,
   na lista e no agendador — antes o banner e a lista usavam
   'T12:00:00' + Math.ceil e somavam +1 dia em tudo. */
export function diasAteVencimento(dataISO) {
    const dataVal = new Date(String(dataISO || '') + 'T00:00:00');
    if (isNaN(dataVal)) return NaN;
    const hoje = new Date();
    hoje.setHours(0, 0, 0, 0);
    return Math.round((dataVal - hoje) / 86400000);
}

/* ID estável por validade + data do aviso (0..2.000.000.000).
   Antes era Math.random() — impossível cancelar ou atualizar um
   aviso, e duas validades podiam colidir no sorteio. */
export function idNotificacaoValidade(idValidade, dataAlvoISO) {
    const chave = String(idValidade) + ':' + String(dataAlvoISO);
    let h = 2166136261;
    for (let i = 0; i < chave.length; i++) {
        h ^= chave.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return (h >>> 0) % 2000000000;
}
let pdfItens = [];       // itens do relatório, para a tabela HTML do modal
let pdfTotalQtd = 0;
let pdfTextoRelatorio = ''; // texto simples do relatório, para copiar

/* ============================================================
   2. INICIALIZAÇÃO DA TELA
============================================================ */
export function validadesfunc() {
    const btnAdd = el('buttonadd_vldd');
    const btnPrint = el('imprimir_pdf');

    if (btnAdd) btnAdd.onclick = adicionarValidade;
    if (btnPrint) btnPrint.onclick = gerarPDF;

    // Botões do modal do PDF (ver seção 6b)
    const btnFecharPdf = el('fechar_modal_pdf');
    const btnBaixarPdf = el('pdf_baixar');
    const btnCompartilharPdf = el('pdf_compartilhar');
    if (btnFecharPdf) btnFecharPdf.onclick = fecharModalPdf;
    if (btnBaixarPdf) btnBaixarPdf.onclick = baixarPdfAtual;
    if (btnCompartilharPdf) btnCompartilharPdf.onclick = compartilharPdfAtual;
    const btnCopiarPdf = el('pdf_copiar');
    if (btnCopiarPdf) btnCopiarPdf.onclick = copiarRelatorioAtual;

    // Carrega o autocomplete respeitando as marcas ativas e a lista da nuvem
    carregarSugestoesParaValidade();
    carregarValidades();

    // Pesquisa dentro da lista de validades (seção 5): filtra sem buscar de novo.
    const inputPesquisa = el('pesquisar_validade');
    if (inputPesquisa) inputPesquisa.addEventListener('input', () => renderizarValidades());

    // Dropdown próprio de sugestões (o popup do <datalist> não abre no WebView do celular).
    // Se a lista estiver vazia ao focar, o dropdown recarrega sozinho.
    anexarSugestoes(
        el('add_item_validade'),
        () => (nomesSugestoes.length ? nomesSugestoes : null),
        async () => { await carregarSugestoesParaValidade(); return nomesSugestoes; }
        );
}

/* ============================================================
   3. BUSCAR PRODUTOS (FILTRADO POR MARCAS ATIVAS)
============================================================ */
async function carregarSugestoesParaValidade() {
    const datalist = el('lista-itens');
    if (!datalist) return;

    try {
        const userSessao = JSON.parse(localStorage.getItem('sessao_ikeda'));
        if (!userSessao) return;

        // Pega as configurações de visibilidade e ordem
        const cfgMarcas = await getMarcasConfig();

        // Busca todas as marcas (categorias)
        const categoriasSnap = await getDocs(collection(db, 'produtos'));
        
        // Filtra apenas as que estão visíveis e ordena
        const marcasAtivas = categoriasSnap.docs
            .map(d => ({ id: d.id, ...d.data() }))
            .filter(marca => cfgMarcas[marca.id]?.visivel !== false)
            .sort((a, b) => {
                const ordemA = cfgMarcas[a.id]?.ordem ?? 999;
                const ordemB = cfgMarcas[b.id]?.ordem ?? 999;
                return ordemA - ordemB;
            });

        let nomesEncontrados = [];

        // Busca os itens apenas das marcas que passaram no filtro
        for (const marca of marcasAtivas) {
            const itensSnap = await getDocs(collection(db, 'produtos', marca.id, 'itens'));
            itensSnap.forEach(docItem => {
                const data = docItem.data();
                if (data.nome) nomesEncontrados.push({ nome: data.nome, imagem: data.imagem || '' });
            });
        }

        // Confiança: soma os produtos da aba Estoque Confiança
        // (coleção 'confianca'), que não existem no estoque
        // normal — sem eles, vários itens do Confiança não
        // apareciam na lista de validades. Inclui todas as
        // marcas, mesmo as ocultas na aba Estoque.
        try {
            const confSnap = await getDocs(collection(db, 'confianca'));
            for (const catDoc of confSnap.docs) {
                const itensSnap = await getDocs(collection(db, 'confianca', catDoc.id, 'itens'));
                itensSnap.forEach(docItem => {
                    const data = docItem.data();
                    if (data.nome) nomesEncontrados.push({ nome: data.nome, imagem: data.imagem || '' });
                });
            }
        } catch (e) {
            console.warn('Não foi possível carregar nomes do Confiança:', e);
        }

        // Remove duplicatas (mesmo nome com maiúsculas ou acentos
        // diferentes conta uma vez só), guarda para o dropdown e
        // preenche o datalist
        const vistos = new Set();
        const unicos = [];
        for (const item of nomesEncontrados) {
            const chave = normalizarNome(item.nome);
            if (!chave || vistos.has(chave)) continue;
            vistos.add(chave);
            unicos.push(item);
        }
        nomesSugestoes = unicos;
        datalist.innerHTML = unicos.map(item => `<option value="${item.nome}">`).join('');
        return nomesSugestoes;
        
    } catch (err) {
        console.error("Erro ao carregar sugestões:", err);
        return nomesSugestoes;
    }
}

/* ============================================================
   4. ADICIONAR VALIDADE (APENAS NA PASTA DO USUÁRIO)
============================================================ */
async function adicionarValidade() {
    const userSessao = JSON.parse(localStorage.getItem('sessao_ikeda'));
    if (!userSessao) return alert("Você precisa estar logado!");

    const nomeInput = el('add_item_validade');
    const qtdInput = el('quantidade_itens_validade');
    const validadeInput = el('validade_item_add');
    const btn = el('buttonadd_vldd');

    const nome = nomeInput.value.trim();
    const quantidade = qtdInput.value || 0;
    const validade = validadeInput.value;

    if (!nome || !validade) {
        alert('Preencha o nome do produto e a data de vencimento!');
        return;
    }

    btn.innerText = "SALVANDO...";
    btn.disabled = true;

    // Busca imagem para o registro (opcional)
    let imagemEncontrada = "";
    try {
        const categoriasSnap = await getDocs(collection(db, 'produtos'));
        for (const catDoc of categoriasSnap.docs) {
            const itensSnap = await getDocs(collection(db, 'produtos', catDoc.id, 'itens'));
            const itemMatch = itensSnap.docs.find(d => d.data().nome.toLowerCase() === nome.toLowerCase());
            if (itemMatch) {
                imagemEncontrada = itemMatch.data().imagem || "";
                break;
            }
        }
    } catch (e) { console.warn("Imagem não encontrada."); }

    // Se não achou no estoque normal, procura no Confiança.
    if (!imagemEncontrada) {
        try {
            const confSnap = await getDocs(collection(db, 'confianca'));
            for (const catDoc of confSnap.docs) {
                const itensSnap = await getDocs(collection(db, 'confianca', catDoc.id, 'itens'));
                const itemMatch = itensSnap.docs.find(d => (d.data().nome || '').toLowerCase() === nome.toLowerCase());
                if (itemMatch) {
                    imagemEncontrada = itemMatch.data().imagem || "";
                    break;
                }
            }
        } catch (e) { console.warn("Imagem não encontrada no Confiança."); }
    }

    const idUnico = String(Date.now());
    const registro = {
        id: idUnico,
        nome: nome,
        quantidade: quantidade,
        validade: validade,
        imagem: imagemEncontrada,
        criadoEm: hojeISO(),
        usuario: userSessao.nome
    };

    try {
        // Salva SOMENTE na nuvem do usuário
        await setDoc(doc(db, "usuarios", userSessao.nome, "validades", idUnico), registro);

        // Agenda avisos no celular (se for App). Se a permissão
        // estiver negada, avisa em vez de falhar em silêncio.
        const agendado = await agendarAvisosCapacitor(registro);
        const avisoPermissao = agendado.motivo === 'permissao';

        // Feedback
        toque('mario_coin_s');
        nomeInput.value = ''; 
        qtdInput.value = ''; 
        validadeInput.value = '';
        
        carregarValidades();
        alert(avisoPermissao
            ? "Validade salva com sucesso! ⚠️ Mas as notificações estão desligadas: libere a permissão de notificações nas configurações do Android para ser avisado antes do vencimento."
            : "Validade salva com sucesso!");

    } catch (error) {
        alert("Erro ao salvar: " + error.message);
    } finally {
        btn.innerText = "AGENDAR";
        btn.disabled = false;
    }
}

/* ============================================================
   5. LISTAGEM (BUSCANDO DO FIREBASE DO USUÁRIO)
============================================================ */
async function carregarValidades() {
    const tbody = el('tbody_vldd');
    const userSessao = JSON.parse(localStorage.getItem('sessao_ikeda'));
    if (!tbody || !userSessao) return;

    tbody.innerHTML = '<tr><td colspan="4" style="text-align:center; padding:20px;">Carregando dados...</td></tr>';

    try {
        // Ordena por data de validade (mais próximas primeiro)
        const q = query(collection(db, "usuarios", userSessao.nome, "validades"), orderBy("validade", "asc"));
        const snap = await getDocs(q);

        // Guarda a lista e desenha (aplicando a pesquisa, se houver).
        validadesCarregadas = snap.docs.map(docSnap => docSnap.data());
        // A lista usa o diasAviso da config para o destaque amarelo.
        diasAvisoAtual = (await getConfigs()).diasAviso;
        renderizarValidades();
    } catch (err) {
        tbody.innerHTML = '<tr><td colspan="4" style="color:red;">Erro ao carregar dados.</td></tr>';
        console.error(err);
    }
}

/* Desenha a lista de validades aplicando o filtro do campo de
   pesquisa (se houver texto). A pesquisa não busca de novo:
   filtra a lista já carregada, por nome, sem acento. */
function renderizarValidades() {
    const tbody = el('tbody_vldd');
    if (!tbody) return;

    const termo = normalizarNome(el('pesquisar_validade')?.value || '');
    const lista = termo
        ? validadesCarregadas.filter(item => normalizarNome(item.nome).includes(termo))
        : validadesCarregadas;

    tbody.innerHTML = '';

    if (!validadesCarregadas.length) {
        tbody.innerHTML = '<tr><td colspan="4" style="text-align:center; padding:20px; color:gray;">Nenhuma validade cadastrada.</td></tr>';
        return;
    }

    if (!lista.length) {
        tbody.innerHTML = '<tr><td colspan="4" style="text-align:center; padding:20px; color:gray;">Nenhuma validade encontrada para essa pesquisa.</td></tr>';
        return;
    }

    lista.forEach(item => {
        const dias = diasAteVencimento(item.validade);

        const tr = document.createElement('tr');

        if (dias < 0) tr.style.backgroundColor = '#ffcccc'; // Vencido
        else if (dias <= diasAvisoAtual) tr.style.backgroundColor = '#fff3cd'; // Dentro do prazo de aviso

        tr.ondblclick = () => removerValidade(item);

        tr.innerHTML = `
            <td style="padding:12px; border-bottom:1px solid #eee;">${item.nome}</td>
            <td style="text-align:center;">${item.quantidade}</td>
            <td style="text-align:center;">${item.validade.split('-').reverse().join('/')}</td>
            <td style="text-align:center; font-weight:bold; color:${dias < 0 ? 'red' : 'inherit'}">
                ${dias < 0 ? 'VENCIDO' : dias + ' dias'}
            </td>
        `;
        tbody.appendChild(tr);
    });
}

/* ============================================================
   6. REMOVER VALIDADE
============================================================ */
async function removerValidade(item) {
    const userSessao = JSON.parse(localStorage.getItem('sessao_ikeda'));
    if (!userSessao) return;

    if (confirm(`Deseja excluir permanentemente a validade de "${item.nome}"?`)) {
        try {
            // Cancela os avisos agendados desta validade antes de
            // apagar — senão eles continuam disparando.
            await cancelarAvisosValidade(item);
            await deleteDoc(doc(db, "usuarios", userSessao.nome, "validades", String(item.id)));
            toque('decide_s');
            carregarValidades();
        } catch (e) {
            alert("Erro ao deletar.");
        }
    }
}

/* ============================================================
   6b. STATUS E MODAL DO PDF
   (o PDF é mostrado dentro do app, num modal, porque o download
   direto nem sempre aparece no app do celular)
   ============================================================ */
function mostrarStatusPdf(msg) {
    const st = el('pdf_status');
    if (st) st.textContent = msg || '';
}

/* Linha de status DENTRO do modal: é a única que o usuário vê
   com o modal aberto — a #pdf_status fica atrás do modal. */
function mostrarStatusPdfModal(msg) {
    const st = el('pdf_status_modal');
    if (st) st.textContent = msg || '';
}

function abrirModalPdf() {
    const modal = el('modal_pdf');
    const viewer = el('pdf_viewer');
    const resumo = el('pdf_resumo');
    const tabela = el('pdf_tabela');
    if (!modal || !viewer || !pdfBlobUrl) return;
    viewer.src = pdfBlobUrl;
    // O botão COMPARTILHAR fica SEMPRE visível. Se o aparelho não
    // suportar compartilhar, o clique avisa e indica o COPIAR
    // (antes o botão era escondido aqui quando o canShare falhava,
    // e no navegador de teste ele sumia do modal).
    if (resumo) resumo.textContent = pdfResumo || '';
    // Relatório legível dentro do modal: o iframe fica em branco
    // no WebView do Android (sem visualizador de PDF), mas a tabela
    // em HTML sempre aparece — dá para ler e tirar print.
    if (tabela) tabela.innerHTML = montarTabelaHtml(pdfItens, pdfTotalQtd);
    mostrarStatusPdfModal('');
    modal.classList.remove('hide');
}

function fecharModalPdf() {
    const modal = el('modal_pdf');
    const viewer = el('pdf_viewer');
    const tabela = el('pdf_tabela');
    if (modal) modal.classList.add('hide');
    if (viewer) viewer.removeAttribute('src');
    if (tabela) tabela.innerHTML = '';
    mostrarStatusPdfModal('');
    if (pdfBlobUrl) { URL.revokeObjectURL(pdfBlobUrl); pdfBlobUrl = null; }
    pdfBlob = null;
    pdfResumo = '';
    pdfItens = [];
    pdfTotalQtd = 0;
    pdfTextoRelatorio = '';
}

/* Escapa texto para inserir no HTML da tabela (o nome vem do
   Firestore e pode conter caracteres como <, > ou &). */
function escHtml(s) {
    return String(s == null ? '' : s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

/* Tabela HTML do relatório, igual à do PDF: dá para ler dentro
   do modal mesmo quando o iframe fica em branco no celular. */
function montarTabelaHtml(itens, totalQtd) {
    if (!itens || !itens.length) return '';
    const hoje = new Date();
    hoje.setHours(0, 0, 0, 0);
    const linhas = itens.map(item => {
        const venc = String(item.validade || '').split('-').reverse().join('/');
        const dataVal = new Date(String(item.validade || '') + 'T12:00:00');
        const vencido = !isNaN(dataVal) && dataVal < hoje;
        return '<tr><td>' + escHtml(item.nome) + '</td>'
            + '<td class="col_qtd">' + escHtml(item.quantidade) + '</td>'
            + '<td class="col_venc' + (vencido ? ' vencido' : '') + '">' + escHtml(venc) + '</td></tr>';
    }).join('');
    return '<table class="tabela_relatorio"><thead><tr><th>Produto</th><th>Qtd</th><th>Vencimento</th></tr></thead>'
        + '<tbody>' + linhas + '</tbody>'
        + '<tfoot><tr><td colspan="3">TOTAL DE ITENS: ' + escHtml(totalQtd) + '</td></tr></tfoot></table>';
}

/* Texto simples do relatório, para copiar e colar (WhatsApp,
   notas...). Não passa pelo Latin-1 do jsPDF: a área de
   transferência é UTF-8, então os acentos ficam intactos. */
function montarTextoRelatorio(dados) {
    const linhas = ['Distribuidora Francisco Ikeda',
        'Relatório de Validades - ' + String(dados.usuario).toUpperCase(),
        'Gerado em: ' + dados.dataHora, ''];
    dados.itens.forEach(item => {
        const venc = String(item.validade || '').split('-').reverse().join('/');
        linhas.push(item.nome + ' — ' + item.quantidade + ' un — ' + venc);
    });
    linhas.push('', 'TOTAL DE ITENS: ' + dados.totalQtd);
    return linhas.join('\n');
}

/* Copia o relatório como texto. Funciona no WebView do Android:
   tenta a Clipboard API e cai para o textarea + execCommand,
   que é o método que funciona nos WebViews antigos. O resultado
   aparece DENTRO do modal. */
async function copiarRelatorioAtual() {
    if (!pdfTextoRelatorio) {
        mostrarStatusPdfModal('Nada para copiar.');
        return;
    }
    // 1) Clipboard API (navegador moderno / WebView com HTTPS).
    if (navigator.clipboard && navigator.clipboard.writeText) {
        try {
            await navigator.clipboard.writeText(pdfTextoRelatorio);
            mostrarStatusPdfModal('Relatório copiado! Cole onde quiser (WhatsApp, notas...).');
            return;
        } catch (e) {
            console.warn('clipboard.writeText falhou, tentando fallback:', e);
        }
    }
    // 2) Fallback: textarea escondido + execCommand('copy').
    try {
        const ta = document.createElement('textarea');
        ta.value = pdfTextoRelatorio;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.top = '0';
        ta.style.left = '0';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        ta.setSelectionRange(0, ta.value.length);
        const ok = document.execCommand('copy');
        ta.remove();
        if (ok) {
            mostrarStatusPdfModal('Relatório copiado! Cole onde quiser (WhatsApp, notas...).');
            return;
        }
    } catch (e) {
        console.warn('execCommand copy falhou:', e);
    }
    mostrarStatusPdfModal('Não foi possível copiar aqui. Leia o relatório na tela acima.');
}

async function baixarPdfAtual() {
    if (!pdfBlob) return;
    // 1) App Capacitor com os plugins: salva no aparelho e abre o PDF.
    if (window.Capacitor?.isNativePlatform() && Filesystem && FileOpener) {
        try {
            const base64 = await blobParaBase64(pdfBlob);
            const result = await Filesystem.writeFile({
                path: pdfNomeArquivo,
                data: base64,
                directory: 'CACHE'
            });
            await FileOpener.open({ filePath: result.uri, contentType: 'application/pdf' });
            mostrarStatusPdfModal('PDF aberto!');
            return;
        } catch (e) {
            console.warn('Download nativo falhou, caindo para o download do navegador:', e);
        }
    }
    // 2) Navegador / WebView sem os plugins: download pelo link.
    // No WebView do Android esse clique não baixa nada (o sistema
    // não tem gerenciador de downloads para blob:) — por isso o
    // aviso aparece DENTRO do modal, apontando para o COPIAR.
    const ehAppCelular = (window.Capacitor?.isNativePlatform && window.Capacitor.isNativePlatform())
        || (/Android/i.test(navigator.userAgent) && /; wv\)/.test(navigator.userAgent));
    if (!pdfBlobUrl) pdfBlobUrl = URL.createObjectURL(pdfBlob);
    const a = document.createElement('a');
    a.href = pdfBlobUrl;
    a.download = pdfNomeArquivo;
    document.body.appendChild(a);
    a.click();
    a.remove();
    if (ehAppCelular) {
        mostrarStatusPdfModal('Baixar não funciona neste app — use COPIAR RELATÓRIO.');
    } else {
        mostrarStatusPdfModal('PDF baixado!');
    }
}

async function compartilharPdfAtual() {
    if (!pdfBlob) return;
    // 1) App Capacitor com o plugin Share: salva e compartilha o arquivo.
    if (window.Capacitor?.isNativePlatform() && Share && Filesystem) {
        try {
            const base64 = await blobParaBase64(pdfBlob);
            const result = await Filesystem.writeFile({
                path: pdfNomeArquivo,
                data: base64,
                directory: 'CACHE'
            });
            await Share.share({
                title: 'Relatório de Validades',
                url: result.uri,
                dialogTitle: 'Compartilhar PDF'
            });
            mostrarStatusPdfModal('Compartilhado!');
            return;
        } catch (e) {
            console.warn('Compartilhar via Capacitor falhou, tentando Web Share:', e);
        }
    }
    // 2) Web Share API com arquivo (Chrome/Android).
    const arquivo = new File([pdfBlob], pdfNomeArquivo, { type: 'application/pdf' });
    if (navigator.canShare && navigator.canShare({ files: [arquivo] })) {
        try {
            await navigator.share({ files: [arquivo], title: 'Relatório de Validades' });
            mostrarStatusPdfModal('Compartilhado!');
            return;
        } catch (e) {
            // Usuário cancelou: volta ao modal sem mensagem.
            if (e && e.name === 'AbortError') return;
            console.warn('Web Share falhou:', e);
        }
    }
    // 3) Sem compartilhamento disponível neste aparelho/navegador:
    // avisa DENTRO do modal (a linha de fora fica atrás dele).
    mostrarStatusPdfModal('Compartilhar não funciona neste app — use COPIAR RELATÓRIO.');
}

function blobParaBase64(blob) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onloadend = () => resolve(String(reader.result).split(',')[1]);
        reader.onerror = reject;
        reader.readAsDataURL(blob);
    });
}

/* ============================================================
   7. GERAÇÃO DE PDF
   (jsPDF nativo, sem html2canvas: o relatório é desenhado
   como texto, por isso o PDF sai com conteúdo e gera rápido)
   ============================================================ */
async function gerarPDF() {
    const btn = el('imprimir_pdf');

    if (!window.jspdf || !window.jspdf.jsPDF) {
        mostrarStatusPdf('Biblioteca PDF não carregada. Feche e abra o app novamente.');
        return;
    }

    const userSessao = JSON.parse(localStorage.getItem('sessao_ikeda'));
    if (!userSessao) {
        mostrarStatusPdf('Você precisa estar logado!');
        return;
    }

    if (btn) { btn.innerText = 'GERANDO...'; btn.disabled = true; }
    mostrarStatusPdf('Gerando PDF...');

    try {
        const snap = await getDocs(query(collection(db, "usuarios", userSessao.nome, "validades"), orderBy("validade", "asc")));
        if (snap.empty) {
            mostrarStatusPdf('Não há validades para gerar o relatório.');
            return;
        }

        const itens = [];
        let totalQtd = 0;
        snap.forEach(d => {
            const item = d.data();
            itens.push(item);
            totalQtd += Number(item.quantidade) || 0;
        });

        const nomeArquivo = `Validades_${userSessao.nome}.pdf`;
        const blob = montarPdfValidades({
            usuario: userSessao.nome,
            itens: itens,
            totalQtd: totalQtd
        });

        const dataHora = new Date().toLocaleString('pt-BR');
        pdfResumo = itens.length + (itens.length === 1 ? ' item' : ' itens')
            + ' • Total ' + totalQtd + ' unidades • Gerado em ' + dataHora;
        // Guarda os dados do relatório para a tabela HTML e para o
        // COPIAR RELATÓRIO dentro do modal.
        pdfItens = itens;
        pdfTotalQtd = totalQtd;
        pdfTextoRelatorio = montarTextoRelatorio({
            usuario: userSessao.nome,
            itens: itens,
            totalQtd: totalQtd,
            dataHora: dataHora
        });

        // Entrega: tenta abrir direto no app (Capacitor com os
        // plugins) e, se não existir ou falhar, mostra o PDF no
        // modal dentro do app, com COMPARTILHAR e BAIXAR.
        let entregueNativo = false;
        if (window.Capacitor?.isNativePlatform() && Filesystem && FileOpener) {
            try {
                const base64 = await blobParaBase64(blob);
                const result = await Filesystem.writeFile({
                    path: nomeArquivo,
                    data: base64,
                    directory: 'CACHE'
                });
                await FileOpener.open({ filePath: result.uri, contentType: 'application/pdf' });
                mostrarStatusPdf('PDF aberto!');
                entregueNativo = true;
            } catch (e) {
                console.warn('Abertura nativa falhou, caindo para o modal:', e);
            }
        }
        if (!entregueNativo) {
            pdfBlob = blob;
            pdfNomeArquivo = nomeArquivo;
            if (pdfBlobUrl) URL.revokeObjectURL(pdfBlobUrl);
            pdfBlobUrl = URL.createObjectURL(blob);
            mostrarStatusPdf('PDF pronto!');
            abrirModalPdf();
        }
    } catch (err) {
        console.error(err);
        mostrarStatusPdf('Erro ao gerar PDF. Tente novamente.');
    } finally {
        if (btn) { btn.innerText = 'BAIXAR PDF'; btn.disabled = false; }
    }
}

/* Desenha o relatório com a API de texto do jsPDF (sem canvas,
   sem print de tela): o PDF tem texto de verdade, gera em menos
   de 1 s e funciona em qualquer navegador/WebView. */
function montarPdfValidades(dados) {
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait' });

    const margem = 14;                 // margem esquerda/direita
    const largura = 210 - margem * 2;  // 182 mm
    const rodapeY = 287;
    const fimPagina = 277;             // y máximo do conteúdo

    // Colunas: Produto | Qtd | Vencimento
    const colProduto = { x: margem, w: 118 };
    const colQtd = { x: margem + 118, w: 20 };
    const colVenc = { x: margem + 138, w: 44 };

    const hoje = new Date();
    hoje.setHours(0, 0, 0, 0);
    const dataHora = new Date().toLocaleString('pt-BR');

    // jsPDF (fonte helvetica) só cobre o Latin-1: tira qualquer
    // caractere fora dessa faixa para não sair símbolo estranho.
    const txt = s => String(s == null ? '' : s).replace(/[^\x20-\xFF]/g, '');

    function desenharCabecalhoTabela(y) {
        doc.setFillColor(242, 242, 242);
        doc.setDrawColor(204, 204, 204);
        doc.rect(margem, y, largura, 8, 'FD');
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(11);
        doc.setTextColor(0, 0, 0);
        doc.text('Produto', colProduto.x + 2, y + 5.5);
        doc.text('Qtd', colQtd.x + colQtd.w / 2, y + 5.5, { align: 'center' });
        doc.text('Vencimento', colVenc.x + colVenc.w / 2, y + 5.5, { align: 'center' });
        return y + 8;
    }

    // --- Cabeçalho do relatório ---
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(16);
    doc.text(txt('Distribuidora Francisco Ikeda'), 105, 18, { align: 'center' });
    doc.setFontSize(12);
    doc.text(txt('Relatório de Validades - ' + String(dados.usuario).toUpperCase()), 105, 26, { align: 'center' });
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10);
    doc.setTextColor(100, 100, 100);
    doc.text(txt('Gerado em: ' + dataHora), 105, 32, { align: 'center' });
    doc.setTextColor(0, 0, 0);
    doc.setDrawColor(180, 180, 180);
    doc.line(margem, 36, 210 - margem, 36);

    // --- Tabela ---
    let y = desenharCabecalhoTabela(40);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10);

    dados.itens.forEach(item => {
        const nome = txt(item.nome);
        const qtd = txt(item.quantidade);
        const venc = txt(String(item.validade || '').split('-').reverse().join('/'));
        const linhas = doc.splitTextToSize(nome, colProduto.w - 4);
        const alturaLinha = Math.max(8, linhas.length * 5 + 3);

        if (y + alturaLinha > fimPagina) {
            doc.addPage();
            y = desenharCabecalhoTabela(15);
            doc.setFont('helvetica', 'normal');
            doc.setFontSize(10);
        }

        const dataVal = new Date(String(item.validade || '') + 'T12:00:00');
        const vencido = !isNaN(dataVal) && dataVal < hoje;

        doc.setDrawColor(204, 204, 204);
        doc.setFillColor(255, 255, 255);
        doc.rect(colProduto.x, y, colProduto.w, alturaLinha, 'S');
        doc.rect(colQtd.x, y, colQtd.w, alturaLinha, 'S');
        doc.rect(colVenc.x, y, colVenc.w, alturaLinha, 'S');

        doc.setTextColor(0, 0, 0);
        doc.text(linhas, colProduto.x + 2, y + 5.5);
        doc.text(qtd, colQtd.x + colQtd.w / 2, y + 5.5, { align: 'center' });
        if (vencido) doc.setTextColor(200, 0, 0);
        doc.text(venc, colVenc.x + colVenc.w / 2, y + 5.5, { align: 'center' });
        doc.setTextColor(0, 0, 0);

        y += alturaLinha;
    });

    // --- Total ---
    if (y + 10 > fimPagina) {
        doc.addPage();
        y = 15;
    }
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.text(txt('TOTAL DE ITENS: ' + dados.totalQtd), margem, y + 7);

    // --- Rodapé com número da página ---
    const totalPaginas = doc.getNumberOfPages();
    for (let i = 1; i <= totalPaginas; i++) {
        doc.setPage(i);
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(9);
        doc.setTextColor(120, 120, 120);
        doc.text(txt('Página ' + i + ' de ' + totalPaginas), 105, rodapeY, { align: 'center' });
    }
    doc.setTextColor(0, 0, 0);

    return doc.output('blob');
}

/* ============================================================
   8. NOTIFICAÇÕES LOCAIS (CAPACITOR)
============================================================ */

/* Pede a permissão só quando ela ainda não foi decidida; se o
   usuário já negou, não insiste (o aviso aparece quando ele
   tenta agendar de novo, em adicionarValidade / Configurações). */
async function garantirPermissaoNotificacoes() {
    const LocalNotifications = obterLocalNotifications();
    if (!LocalNotifications) return false;
    try {
        if (typeof LocalNotifications.checkPermissions === 'function') {
            const atual = await LocalNotifications.checkPermissions();
            if (atual.display === 'granted') return true;
            if (atual.display === 'denied') return false;
        }
        const pedido = await LocalNotifications.requestPermissions();
        return pedido.display === 'granted';
    } catch (e) {
        console.warn('Não foi possível verificar a permissão de notificações:', e);
        return false;
    }
}

/* Agenda os avisos de UM item (só o miolo, sem pedir permissão).
   Retorna quantos avisos foram agendados. */
async function agendarAvisosItem(item, config) {
    const LocalNotifications = obterLocalNotifications();
    if (!LocalNotifications) return 0;
    const diffDias = diasAteVencimento(item.validade);
    if (Number.isNaN(diffDias)) return 0;
    const limiteAviso = config.diasAviso;
    const horarios = normalizarHorarios(config.horarios);
    if (!horarios.length) return 0;

    const agora = new Date();
    let notifications = [];

    horarios.forEach((horaStr) => {
        const [h, m] = horaStr.split(':');

        for (let i = 0; i <= limiteAviso; i++) {
            const diasRestantes = diffDias - i;
            // Só agenda dentro da janela de aviso: item que vence
            // em 30 dias não recebe "Vence em 30 dias" hoje.
            if (diasRestantes < 0 || diasRestantes > limiteAviso) continue;

            const dataAlvo = new Date();
            dataAlvo.setDate(dataAlvo.getDate() + i);
            dataAlvo.setHours(parseInt(h, 10), parseInt(m, 10), 0, 0);

            if (dataAlvo > agora) {
                const dataAlvoISO = dataAlvo.getFullYear() + '-'
                    + String(dataAlvo.getMonth() + 1).padStart(2, '0') + '-'
                    + String(dataAlvo.getDate()).padStart(2, '0');
                notifications.push({
                    title: "⚠️ Alerta de Validade",
                    body: `${item.nome}: Vence em ${diasRestantes} dias (${item.validade.split('-').reverse().join('/')})`,
                    id: idNotificacaoValidade(item.id, dataAlvoISO),
                    schedule: { at: dataAlvo },
                    android: { importance: 'high', smallIcon: 'ic_stat_name', color: '#f39c12' }
                });
            }
        }
    });

    if (notifications.length > 0) {
        await LocalNotifications.schedule({ notifications });
    }
    return notifications.length;
}

/* Agenda os avisos de um item. Retorna { ok, agendados, motivo }:
   motivo 'sem-plugin' (web, sem notificação de sistema),
   'permissao' (negada) ou 'erro'. */
async function agendarAvisosCapacitor(item) {
    const LocalNotifications = obterLocalNotifications();
    if (!LocalNotifications) return { ok: false, motivo: 'sem-plugin', agendados: 0 };

    try {
        const config = await getConfigs();
        if (!await garantirPermissaoNotificacoes()) {
            console.warn('Permissão de notificações negada: nenhum aviso agendado para "' + item.nome + '".');
            return { ok: false, motivo: 'permissao', agendados: 0 };
        }
        const agendados = await agendarAvisosItem(item, config);
        return { ok: true, motivo: '', agendados };
    } catch (e) {
        console.warn('Falha ao agendar avisos de validade:', e);
        return { ok: false, motivo: 'erro', agendados: 0 };
    }
}

/* Cancela TODOS os avisos pendentes (qualquer item). Usado pelo
   reagendamento: antes de agendar tudo de novo, limpa o que já
   existe para não duplicar — inclusive avisos da versão antiga,
   que tinham IDs aleatórios e não dá para cancelar um por um. */
async function cancelarTodosAvisos() {
    const LocalNotifications = obterLocalNotifications();
    if (!LocalNotifications) return;
    try {
        if (typeof LocalNotifications.getPending !== 'function') return;
        const pendentes = await LocalNotifications.getPending();
        const lista = (pendentes && pendentes.notifications) || [];
        if (lista.length) {
            await LocalNotifications.cancel({ notifications: lista.map(n => ({ id: n.id })) });
        }
    } catch (e) {
        console.warn('Não foi possível cancelar os avisos pendentes:', e);
    }
}

/* IDs de todos os avisos possíveis de um item: as datas dos
   avisos ficam sempre entre (vencimento - 365 dias) e o
   vencimento, qualquer que tenha sido o diasAviso na época do
   agendamento. */
function idsAvisosValidade(item) {
    const dataVal = new Date(String(item.validade || '') + 'T00:00:00');
    if (isNaN(dataVal)) return [];
    const ids = [];
    const inicio = new Date(dataVal.getTime() - 365 * 86400000);
    for (let d = inicio; d <= dataVal; d.setDate(d.getDate() + 1)) {
        const iso = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
        ids.push({ id: idNotificacaoValidade(item.id, iso) });
    }
    return ids;
}

/* Cancela os avisos de UMA validade (usado ao excluir). */
async function cancelarAvisosValidade(item) {
    const LocalNotifications = obterLocalNotifications();
    if (!LocalNotifications || !item) return;
    try {
        const ids = idsAvisosValidade(item);
        if (ids.length) await LocalNotifications.cancel({ notifications: ids });
    } catch (e) {
        console.warn('Não foi possível cancelar os avisos da validade excluída:', e);
    }
}

/* Cancela tudo que está pendente e agenda de novo todas as
   validades do usuário com a config atual. Chamado no login e
   após SALVAR TUDO — é isso que faz a mudança de diasAviso /
   horarios valer para os itens já cadastrados. */
export async function reagendarTodasValidades() {
    const LocalNotifications = obterLocalNotifications();
    if (!LocalNotifications) return { ok: false, motivo: 'sem-plugin', agendados: 0 };
    const userSessao = JSON.parse(localStorage.getItem('sessao_ikeda'));
    if (!userSessao) return { ok: false, motivo: 'sem-sessao', agendados: 0 };

    try {
        const config = await getConfigs();
        if (!await garantirPermissaoNotificacoes()) {
            console.warn('Permissão de notificações negada: validades não foram reagendadas.');
            return { ok: false, motivo: 'permissao', agendados: 0 };
        }
        await cancelarTodosAvisos();
        const snap = await getDocs(query(collection(db, "usuarios", userSessao.nome, "validades"), orderBy("validade", "asc")));
        let agendados = 0;
        for (const d of snap.docs) {
            agendados += await agendarAvisosItem(d.data(), config);
        }
        return { ok: true, motivo: '', agendados };
    } catch (e) {
        console.warn('Falha ao reagendar as validades:', e);
        return { ok: false, motivo: 'erro', agendados: 0 };
    }
}
