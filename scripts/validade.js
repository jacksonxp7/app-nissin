import { el, hojeISO, toque } from './utils.js';
import { getConfigs, getMarcasConfig } from './configs.js'; // Importado getMarcasConfig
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
const LocalNotifications = Plugins?.LocalNotifications;

/* Estado do PDF gerado (para o modal de visualização) */
let pdfBlob = null;
let pdfBlobUrl = null;
let pdfNomeArquivo = '';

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

    // Carrega o autocomplete respeitando as marcas ativas e a lista da nuvem
    carregarSugestoesParaValidade();
    carregarValidades();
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
                if (data.nome) nomesEncontrados.push(data.nome);
            });
        }

        // Remove duplicatas e preenche o datalist
        const unicos = [...new Set(nomesEncontrados)];
        datalist.innerHTML = unicos.map(nome => `<option value="${nome}">`).join('');
        
    } catch (err) {
        console.error("Erro ao carregar sugestões:", err);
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

        // Agenda avisos no celular (se for App)
        agendarAvisosCapacitor(registro);

        // Feedback
        toque('mario_coin_s');
        nomeInput.value = ''; 
        qtdInput.value = ''; 
        validadeInput.value = '';
        
        carregarValidades();
        alert("Validade salva com sucesso!");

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

        tbody.innerHTML = '';
        const hoje = new Date();
        hoje.setHours(0, 0, 0, 0);

        if (snap.empty) {
            tbody.innerHTML = '<tr><td colspan="4" style="text-align:center; padding:20px; color:gray;">Nenhuma validade cadastrada.</td></tr>';
            return;
        }

        snap.forEach(docSnap => {
            const item = docSnap.data();
            const dataVal = new Date(item.validade + 'T12:00:00');
            const dias = Math.ceil((dataVal - hoje) / 86400000);

            const tr = document.createElement('tr');
            
            if (dias < 0) tr.style.backgroundColor = '#ffcccc'; // Vencido
            else if (dias <= 7) tr.style.backgroundColor = '#fff3cd'; // Alerta crítico

            tr.ondblclick = () => removerValidade(item.id, item.nome);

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
    } catch (err) {
        tbody.innerHTML = '<tr><td colspan="4" style="color:red;">Erro ao carregar dados.</td></tr>';
        console.error(err);
    }
}

/* ============================================================
   6. REMOVER VALIDADE
============================================================ */
async function removerValidade(id, nome) {
    const userSessao = JSON.parse(localStorage.getItem('sessao_ikeda'));
    if (!userSessao) return;

    if (confirm(`Deseja excluir permanentemente a validade de "${nome}"?`)) {
        try {
            await deleteDoc(doc(db, "usuarios", userSessao.nome, "validades", String(id)));
            toque('decide_s');
            carregarValidades();
        } catch (e) {
            alert("Erro ao deletar.");
        }
    }
}

/* ============================================================
   7. GERAÇÃO DE PDF
============================================================ */
/* ============================================================
   6b. STATUS E MODAL DO PDF
   (o PDF é mostrado dentro do app, num modal, porque o download
   direto não aparece no app do celular, que é um WebView)
============================================================ */
function mostrarStatusPdf(msg) {
    const st = el('pdf_status');
    if (st) st.textContent = msg || '';
}

function abrirModalPdf() {
    const modal = el('modal_pdf');
    const viewer = el('pdf_viewer');
    const btnCompartilhar = el('pdf_compartilhar');
    if (!modal || !viewer || !pdfBlobUrl) return;
    viewer.src = pdfBlobUrl;
    // O botão COMPARTILHAR só aparece quando o aparelho suporta
    // compartilhar arquivos (é o caminho que funciona no celular).
    if (btnCompartilhar) {
        const arquivo = new File([pdfBlob], pdfNomeArquivo, { type: 'application/pdf' });
        const podeCompartilhar = !!(navigator.canShare && navigator.canShare({ files: [arquivo] }));
        btnCompartilhar.style.display = podeCompartilhar ? '' : 'none';
    }
    modal.classList.remove('hide');
}

function fecharModalPdf() {
    const modal = el('modal_pdf');
    const viewer = el('pdf_viewer');
    if (modal) modal.classList.add('hide');
    if (viewer) viewer.removeAttribute('src');
    if (pdfBlobUrl) { URL.revokeObjectURL(pdfBlobUrl); pdfBlobUrl = null; }
    pdfBlob = null;
}

function baixarPdfAtual() {
    if (!pdfBlobUrl) return;
    const a = document.createElement('a');
    a.href = pdfBlobUrl;
    a.download = pdfNomeArquivo;
    document.body.appendChild(a);
    a.click();
    a.remove();
}

async function compartilharPdfAtual() {
    if (!pdfBlob) return;
    const arquivo = new File([pdfBlob], pdfNomeArquivo, { type: 'application/pdf' });
    if (navigator.canShare && navigator.canShare({ files: [arquivo] })) {
        try {
            await navigator.share({ files: [arquivo], title: 'Relatório de Validades' });
            return;
        } catch (e) {
            // Usuário cancelou ou o compartilhamento falhou: cai para o download.
        }
    }
    baixarPdfAtual();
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
============================================================ */
async function gerarPDF() {
    const btn = el('imprimir_pdf');

    if (typeof html2pdf === 'undefined') {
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

    // O relatório precisa estar ANEXADO ao documento para o html2canvas
    // conseguir medir e desenhar o conteúdo. Um nó solto (createElement
    // sem append) não tem layout: o PDF saía em branco ou dava erro.
    const containerPdf = document.createElement('div');
    containerPdf.style.cssText = 'position:fixed; left:-10000px; top:0; width:794px; background:#ffffff; padding:20px;';

    try {
        const snap = await getDocs(query(collection(db, "usuarios", userSessao.nome, "validades"), orderBy("validade", "asc")));
        if (snap.empty) {
            mostrarStatusPdf('Não há validades para gerar o relatório.');
            return;
        }

        let linhasHtml = "";
        snap.forEach(d => {
            const item = d.data();
            linhasHtml += `
                <tr>
                    <td style="border:1px solid #ccc; padding:8px;">${item.nome}</td>
                    <td style="border:1px solid #ccc; padding:8px; text-align:center;">${item.quantidade}</td>
                    <td style="border:1px solid #ccc; padding:8px; text-align:center;">${item.validade.split('-').reverse().join('/')}</td>
                </tr>`;
        });

        containerPdf.innerHTML = `
            <div style="text-align:center; margin-bottom:20px;">
                <h2 style="margin:0;">Distribuidora Francisco Ikeda</h2>
                <h3 style="margin:0;">Relatório de Validades - ${userSessao.nome.toUpperCase()}</h3>
                <p style="font-size:12px;">Gerado em: ${new Date().toLocaleString()}</p>
            </div>
            <table style="width:100%; border-collapse:collapse;">
                <thead>
                    <tr style="background:#f2f2f2;">
                        <th style="border:1px solid #ccc; padding:8px;">Produto</th>
                        <th style="border:1px solid #ccc; padding:8px;">Qtd</th>
                        <th style="border:1px solid #ccc; padding:8px;">Vencimento</th>
                    </tr>
                </thead>
                <tbody>${linhasHtml}</tbody>
            </table>
        `;

        // Anexa fora da tela (invisível, mas com layout) antes de renderizar.
        document.body.appendChild(containerPdf);

        const nomeArquivo = `Validades_${userSessao.nome}.pdf`;
        const opt = {
            margin: 10,
            filename: nomeArquivo,
            html2canvas: { scale: 2 },
            jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' }
        };

        const blob = await html2pdf().set(opt).from(containerPdf).outputPdf('blob');

        if (window.Capacitor?.isNativePlatform() && Filesystem && FileOpener) {
            const base64 = await blobParaBase64(blob);
            const result = await Filesystem.writeFile({
                path: nomeArquivo,
                data: base64,
                directory: 'CACHE'
            });
            await FileOpener.open({ filePath: result.uri, contentType: 'application/pdf' });
            mostrarStatusPdf('PDF aberto!');
        } else {
            // Navegador e app do celular (WebView): mostra o PDF dentro do
            // app, num modal. O download direto (.save) não aparece no
            // WebView, por isso o modal tem COMPARTILHAR (abre a tela de
            // compartilhar do Android: WhatsApp, Arquivos, imprimir...)
            // e BAIXAR (funciona no navegador do computador).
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
        containerPdf.remove();
        if (btn) { btn.innerText = 'BAIXAR PDF'; btn.disabled = false; }
    }
}

/* ============================================================
   8. NOTIFICAÇÕES LOCAIS (CAPACITOR)
============================================================ */
async function agendarAvisosCapacitor(item) {
    if (!LocalNotifications) return;

    const config = await getConfigs();
    const permission = await LocalNotifications.requestPermissions();
    if (permission.display !== 'granted') return;

    const dataVal = new Date(item.validade + 'T00:00:00');
    const hoje = new Date();
    const diffDias = Math.ceil((dataVal - hoje) / 86400000);
    const limiteAviso = config.diasAviso || 7;

    let notifications = [];

    config.horarios.forEach((horaStr) => {
        const [h, m] = horaStr.split(':');
        
        for (let i = 0; i <= limiteAviso; i++) {
            const diasRestantes = diffDias - i;
            if (diasRestantes < 0) continue;

            const dataAlvo = new Date();
            dataAlvo.setDate(dataAlvo.getDate() + i);
            dataAlvo.setHours(parseInt(h), parseInt(m), 0, 0);

            if (dataAlvo > new Date()) {
                notifications.push({
                    title: "⚠️ Alerta de Validade",
                    body: `${item.nome}: Vence em ${diasRestantes} dias (${item.validade.split('-').reverse().join('/')})`,
                    id: Math.floor(Math.random() * 1000000),
                    schedule: { at: dataAlvo },
                    android: { importance: 'high', smallIcon: 'ic_stat_name', color: '#f39c12' }
                });
            }
        }
    });

    if (notifications.length > 0) {
        await LocalNotifications.schedule({ notifications });
    }
}
