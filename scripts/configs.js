import { el, toque } from './utils.js';
import { db } from './firebase.js';
import { doc, setDoc, getDoc, collection, getDocs, deleteDoc } from "https://www.gstatic.com/firebasejs/9.6.1/firebase-firestore.js";
import { lerTemaAtual, initTemaControls } from './tema.js';

const CONFIG_PADRAO = { diasAviso: 7, horarios: ["07:00"] };
export const CONFIG_CHEGADAS_PADRAO = {
    horarioVerificacao: "05:00",
    horarioNotificacao: "07:30"
};

/* Administradores que podem adicionar/excluir marca no Estoque
   Confiança. Para os outros logins, o campo de adicionar, o ✕ de
   excluir e os botões de raspagem não aparecem — o resto
   do card fica (ordenar e mostrar/esconder marca na própria tela,
   que é config de cada usuário e não afeta os outros). */
const ADMINS_MARCAS_CONFIANCA = ['avenidasp', 'avenidaap'];

function ehAdminMarcasConfianca() {
    try {
        const s = JSON.parse(localStorage.getItem('sessao_ikeda'));
        return !!s && ADMINS_MARCAS_CONFIANCA.includes(
            String(s.nome || '').trim().toLowerCase());
    } catch (e) { return false; }
}

/* Horário válido: "HH:MM", de 00:00 a 23:59. */
const REGEX_HORARIO = /^([01]\d|2[0-3]):[0-5]\d$/;

/* Devolve só horários válidos, sem duplicatas, na ordem informada. */
export function normalizarHorarios(horarios) {
    const vistos = new Set();
    const validos = [];
    for (const h of (Array.isArray(horarios) ? horarios : [])) {
        const s = String(h || '').trim();
        if (!REGEX_HORARIO.test(s) || vistos.has(s)) continue;
        vistos.add(s);
        validos.push(s);
    }
    return validos;
}

/* Normaliza a config de notificações: diasAviso é número >= 0
   (0 vale 0 — antes "0" virava 7) e horarios é um array de
   horários válidos (se o campo não existir no doc, usa o padrão). */
export function normalizarConfig(dados) {
    const d = (dados && typeof dados === 'object') ? dados : {};
    const dias = Number(d.diasAviso);
    const diasAviso = Number.isFinite(dias) && dias >= 0 ? Math.floor(dias) : CONFIG_PADRAO.diasAviso;
    const horarios = Array.isArray(d.horarios) ? normalizarHorarios(d.horarios) : [...CONFIG_PADRAO.horarios];
    return { ...d, diasAviso, horarios };
}

/* Seções recolhíveis de Configurações — só UI, por aparelho.
   O estado (recolhido/expandido) fica no localStorage e não
   vai para o Firestore. Padrão: tudo expandido, para nada
   ficar escondido sem a usuária ter escolhido esconder. */
const CHAVE_CARDS_COLAPSADOS = 'ikeda_config_cards_colapsados';

function lerCardsColapsados() {
    try {
        const v = JSON.parse(localStorage.getItem(CHAVE_CARDS_COLAPSADOS));
        return Array.isArray(v) ? new Set(v.filter(x => typeof x === 'string')) : new Set();
    } catch (e) { return new Set(); }
}

/* Aplica o estado salvo a todos os cards (seta ▸/▾, classe
   que esconde o corpo e aria-expanded). */
function aplicarEstadoColapso() {
    const colapsados = lerCardsColapsados();
    document.querySelectorAll('#configs .config_card[data-card]').forEach(card => {
        const recolhido = colapsados.has(card.dataset.card);
        card.classList.toggle('config_colapsado', recolhido);
        const btn = card.querySelector('.config_card_toggle');
        if (btn) {
            btn.textContent = recolhido ? '▸' : '▾';
            btn.setAttribute('aria-expanded', String(!recolhido));
            btn.title = recolhido ? 'Expandir' : 'Minimizar';
        }
    });
}

function alternarCardConfig(card) {
    if (!card || !card.dataset.card) return;
    const colapsados = lerCardsColapsados();
    if (colapsados.has(card.dataset.card)) colapsados.delete(card.dataset.card);
    else colapsados.add(card.dataset.card);
    try { localStorage.setItem(CHAVE_CARDS_COLAPSADOS, JSON.stringify([...colapsados])); } catch (e) { /* preferência local não pode falhar a tela */ }
    aplicarEstadoColapso();
}

/* Liga o recolher/expandir (uma vez só): um clique no cabeçalho
   (h3) do card alterna só aquele card. Os controles ficam no
   corpo do card, fora do h3 — salvar, excluir, arrastar, tema e
   os demais botões não disparam o recolher. Delegado na seção
   #configs, então sobrevive às remontagens das listas. */
let colapsoConfigInicializado = false;
function initColapsoConfig() {
    if (colapsoConfigInicializado) return;
    const secao = document.getElementById('configs');
    if (!secao) return;
    colapsoConfigInicializado = true;
    secao.addEventListener('click', (e) => {
        const header = e.target.closest('.config_card > h3');
        if (!header) return;
        alternarCardConfig(header.closest('.config_card'));
    });
}

export async function getConfigs() {
    const userSessao = JSON.parse(localStorage.getItem('sessao_ikeda'));
    if (!userSessao) return { ...CONFIG_PADRAO, horarios: [...CONFIG_PADRAO.horarios] };
    try {
        const snap = await getDoc(doc(db, "usuarios", userSessao.nome, "configs", "geral"));
        return snap.exists() ? normalizarConfig(snap.data()) : { ...CONFIG_PADRAO, horarios: [...CONFIG_PADRAO.horarios] };
    } catch (e) { return { ...CONFIG_PADRAO, horarios: [...CONFIG_PADRAO.horarios] }; }
}

/* Horários do aviso "Chegou Mercadoria" (doc próprio
   "configs/chegadas", separado do "geral" para o SALVAR TUDO —
   que grava o geral com setDoc sem merge — nunca apagá-los). */
export function normalizarConfigChegadas(dados) {
    const d = (dados && typeof dados === 'object') ? dados : {};
    return {
        horarioVerificacao: REGEX_HORARIO.test(String(d.horarioVerificacao || '').trim())
            ? String(d.horarioVerificacao).trim()
            : CONFIG_CHEGADAS_PADRAO.horarioVerificacao,
        horarioNotificacao: REGEX_HORARIO.test(String(d.horarioNotificacao || '').trim())
            ? String(d.horarioNotificacao).trim()
            : CONFIG_CHEGADAS_PADRAO.horarioNotificacao
    };
}

export async function getChegadasConfig() {
    const userSessao = JSON.parse(localStorage.getItem('sessao_ikeda'));
    if (!userSessao) return { ...CONFIG_CHEGADAS_PADRAO };
    try {
        const snap = await getDoc(doc(db, "usuarios", userSessao.nome, "configs", "chegadas"));
        return snap.exists() ? normalizarConfigChegadas(snap.data()) : { ...CONFIG_CHEGADAS_PADRAO };
    } catch (e) { return { ...CONFIG_CHEGADAS_PADRAO }; }
}

export async function getMarcasConfig() {
    const userSessao = JSON.parse(localStorage.getItem('sessao_ikeda'));
    if (!userSessao) return {};
    try {
        const snap = await getDoc(doc(db, "usuarios", userSessao.nome, "configs", "marcas"));
        return snap.exists() ? snap.data() : {};
    } catch (e) { return {}; }
}

/* Marcas do Estoque Confiança (doc "configs/marcas_confianca",
   separado do "marcas" do Estoque Tauste e do "geral" — o
   SALVAR TUDO grava o geral com setDoc sem merge). Formato:
   { marca: { ordem, visivel }, _excluidas: [marca, ...] }.
   Sem doc salvo, a aba usa a config do Estoque Tauste. */
export async function getMarcasConfiancaConfig() {
    const userSessao = JSON.parse(localStorage.getItem('sessao_ikeda'));
    if (!userSessao) return {};
    try {
        const snap = await getDoc(doc(db, "usuarios", userSessao.nome, "configs", "marcas_confianca"));
        return snap.exists() ? snap.data() : {};
    } catch (e) { return {}; }
}

/* Lojas do Confiança, na ordem da grade do CPEweb (Consulta
   Preço Estoque). O nome vem da grade quando disponível; sem
   nome, a tela mostra "Loja NNN". */
export const LOJAS_CONFIANCA = [
    { numero: '19', nome: '' },
    { numero: '27', nome: '' },
    { numero: '35', nome: '' },
    { numero: '60', nome: '' },
    { numero: '78', nome: '' },
    { numero: '86', nome: '' },
    { numero: '94', nome: '' },
    { numero: '116', nome: '' },
    { numero: '124', nome: '' },
    { numero: '132', nome: '' },
    { numero: '140', nome: '' },
    { numero: '159', nome: '' },
    { numero: '167', nome: '' },
    { numero: '175', nome: '' },
    { numero: '183', nome: '' },
    { numero: '191', nome: '' },
    { numero: '205', nome: '' },
    { numero: '523', nome: '' },
    { numero: '604', nome: '' },
    { numero: '1007', nome: '' },
    { numero: '1082', nome: '' },
    { numero: '1163', nome: '' },
    { numero: '1325', nome: '' },
    { numero: '1767', nome: '' },
    { numero: '17604', nome: '' },
    { numero: '18309', nome: '' },
    { numero: '18503', nome: '' },
];

/* Config de quais lojas aparecem na aba Estoque Confiança
   (doc "configs/lojas", separado do "geral" — o SALVAR TUDO
   grava o geral com setDoc sem merge, então nada que vive no
   geral sobrevive se não estiver no geralObj). */
export async function getLojasConfiancaConfig() {
    const userSessao = JSON.parse(localStorage.getItem('sessao_ikeda'));
    if (!userSessao) return {};
    try {
        const snap = await getDoc(doc(db, "usuarios", userSessao.nome, "configs", "lojas"));
        return snap.exists() ? snap.data() : {};
    } catch (e) { return {}; }
}

/* Mapa loja -> visível. Sem config salva, só 175 e 183
   aparecem (o comportamento de hoje). */
export function lojasVisiveis(cfgLojas) {
    const mapa = {};
    for (const loja of LOJAS_CONFIANCA) {
        if (cfgLojas && Object.prototype.hasOwnProperty.call(cfgLojas, loja.numero)) {
            mapa[loja.numero] = cfgLojas[loja.numero] !== false;
        } else {
            mapa[loja.numero] = (loja.numero === '175' || loja.numero === '183');
        }
    }
    return mapa;
}

/* Nome para mostrar na tela: "NOME (NNN)" ou "Loja NNN". */
export function nomeLoja(loja) {
    return loja.nome ? `${loja.nome} (${loja.numero})` : `Loja ${loja.numero}`;
}

/**
 * LÓGICA DE ARRASTE CUSTOMIZADA (SEM BIBLIOTECAS)
 */
function initManualDrag(container) {
    let dragItem = null;
    let placeholder = null;

    container.addEventListener('mousedown', startDrag);
    container.addEventListener('touchstart', startDrag, { passive: false });

    function startDrag(e) {
        // Só arrasta se clicar na handle (☰)
        const handle = e.target.closest('.handle');
        if (!handle) return;

        e.preventDefault();
        dragItem = handle.closest('.marca_item');
        
        // Cria um espaço vazio (placeholder) para manter o buraco na lista
        placeholder = document.createElement('div');
        placeholder.className = 'drag-placeholder';
        placeholder.style.height = dragItem.offsetHeight + 'px';
        placeholder.style.marginBottom = '10px';
        placeholder.style.borderRadius = '12px';
        placeholder.style.background = '#f1f2f6';
        placeholder.style.border = '2px dashed #ccc';

        // Estiliza o item que está sendo carregado
        const rect = dragItem.getBoundingClientRect();
        dragItem.style.width = rect.width + 'px';
        dragItem.style.position = 'fixed';
        dragItem.style.top = rect.top + 'px';
        dragItem.style.left = rect.left + 'px';
        dragItem.style.zIndex = '9999';
        dragItem.style.pointerEvents = 'none';
        dragItem.classList.add('dragging-active');

        dragItem.after(placeholder);

        window.addEventListener('mousemove', moveDrag);
        window.addEventListener('touchmove', moveDrag, { passive: false });
        window.addEventListener('mouseup', endDrag);
        window.addEventListener('touchend', endDrag);
    }

    function moveDrag(e) {
        if (!dragItem) return;

        const clientY = e.type.includes('touch') ? e.touches[0].clientY : e.clientY;
        
        // Faz o item seguir o mouse exatamente no centro
        const height = dragItem.offsetHeight;
        dragItem.style.top = (clientY - height / 2) + 'px';

        // Detecta sobre qual item estamos passando
        const siblings = [...container.querySelectorAll('.marca_item:not(.dragging-active)')];
        const nextSibling = siblings.find(sibling => {
            const rect = sibling.getBoundingClientRect();
            return clientY < rect.top + rect.height / 2;
        });

        if (nextSibling) {
            container.insertBefore(placeholder, nextSibling);
        } else {
            container.appendChild(placeholder);
        }
    }

    function endDrag() {
        if (!dragItem) return;

        // Finaliza o arraste colocando o item real no lugar do placeholder
        placeholder.after(dragItem);
        
        // Reseta estilos
        dragItem.style.position = '';
        dragItem.style.top = '';
        dragItem.style.left = '';
        dragItem.style.width = '';
        dragItem.style.zIndex = '';
        dragItem.style.pointerEvents = '';
        dragItem.classList.remove('dragging-active');
        
        placeholder.remove();
        dragItem = null;

        window.removeEventListener('mousemove', moveDrag);
        window.removeEventListener('touchmove', moveDrag);
        window.removeEventListener('mouseup', endDrag);
        window.removeEventListener('touchend', endDrag);
    }
}


/* Botão "Testar notificação" (Configurações > Notificações):
   diagnóstico no aparelho — mostra se o plugin existe, o estado
   da permissão e agenda um aviso em 10 segundos. O acesso ao
   plugin é preguiçoso (na hora do clique), nunca const no topo:
   a ponte do Capacitor pode injetar depois do módulo carregar. */
function initTesteNotificacao() {
    const btn = el('cfg_testar_notificacao');
    const status = el('cfg_teste_notificacao_status');
    if (!btn || btn.dataset.ligado) return;
    btn.dataset.ligado = '1';
    btn.addEventListener('click', async () => {
        const mostrar = (txt) => { if (status) status.textContent = txt; };
        btn.disabled = true;
        try {
            const nativo = !!(window.Capacitor?.isNativePlatform?.());
            const LocalNotifications = window.Capacitor?.Plugins?.LocalNotifications;
            if (!LocalNotifications) {
                mostrar(nativo
                    ? '❌ Plugin de notificações NÃO encontrado no app. Instale o APK mais novo e tente de novo.'
                    : '❌ Você está no navegador (sem plugin). Abra pelo app IKEDA instalado para testar.');
                return;
            }
            let permissao = 'desconhecida';
            if (typeof LocalNotifications.checkPermissions === 'function') {
                permissao = (await LocalNotifications.checkPermissions())?.display || permissao;
            }
            if (permissao !== 'granted' && typeof LocalNotifications.requestPermissions === 'function') {
                mostrar('Pedindo permissão de notificações… (permissão atual: ' + permissao + ')');
                permissao = (await LocalNotifications.requestPermissions())?.display || permissao;
            }
            if (permissao !== 'granted') {
                mostrar('❌ Permissão de notificações: ' + permissao + '. Libere em Configurações do Android > Apps > IKEDA > Notificações e teste de novo.');
                return;
            }
            let exato = '';
            if (typeof LocalNotifications.checkExactNotificationSetting === 'function') {
                try {
                    const r = await LocalNotifications.checkExactNotificationSetting();
                    exato = ' Alarme exato: ' + (r?.exact_alarm || 'desconhecido') + '.';
                } catch (e) { /* nem toda versão do plugin expõe */ }
            }
            const quando = new Date(Date.now() + 10000);
            await LocalNotifications.schedule({
                notifications: [{
                    title: '🔔 IKEDA — teste de notificação',
                    body: 'Funcionou! As notificações do IKEDA estão ativas neste aparelho.',
                    id: 987654321,
                    schedule: { at: quando },
                    android: { importance: 'high', smallIcon: 'ic_stat_name', color: '#1256a8' }
                }]
            });
            mostrar('✅ Plugin presente, permissão granted.' + exato + ' Notificação de teste agendada para daqui a 10 segundos — pode fechar o app.');
        } catch (e) {
            mostrar('❌ Erro ao agendar o teste: ' + (e?.message || e));
        } finally {
            btn.disabled = false;
        }
    });
}

export async function configs_screen() {
    const userSessao = JSON.parse(localStorage.getItem('sessao_ikeda'));
    if (!userSessao) return;

    // Adicionar/excluir marca no Confiança: só administradores.
    const adminMarcas = ehAdminMarcasConfianca();

    // Seções recolhíveis (só UI): liga o clique no cabeçalho
    // e aplica o estado salvo neste aparelho.
    initColapsoConfig();
    aplicarEstadoColapso();
    initTesteNotificacao();

    const [marcasFirebaseSnap, cfgMarcas, cfgGeral, cfgLojas, marcasConfFirebaseSnap, cfgMarcasConfianca, filaMarcasSnap, cfgChegadas] = await Promise.all([
        getDocs(collection(db, 'produtos')),
        getMarcasConfig(),
        getConfigs(),
        getLojasConfiancaConfig(),
        getDocs(collection(db, 'confianca')),
        getMarcasConfiancaConfig(),
        getDocs(collection(db, 'fila_marcas')),
        getChegadasConfig()
    ]);

    const marcasFirebase = marcasFirebaseSnap.docs.map(d => d.id);

    // Marcas excluídas com o ✕ no card do Confiança. A exclusão
    // de verdade (produtos incluídos) acontece no SALVAR TUDO;
    // até lá a marca só some da lista. Vale até a marca ser
    // adicionada de novo pelo campo abaixo.
    let excluidasConf = [];
    // Marcas marcadas com o ✕ para exclusão de verdade no salvar.
    const marcasParaExcluir = new Set();
    // Marcas com pedido pendente em 'fila_marcas' (aguardando
    // raspagem). Atualizado ao adicionar/excluir e após o salvar.
    let filaPendentes = new Set();
    // Montada junto com a lista do Confiança; o SALVAR usa ela
    // para recolocar uma marca na lista se a exclusão falhar.
    let linhaMarcaConf = () => '';

    // Preenche inputs
    const cAviso = el('cfg_dias_aviso');
    const cHoras = el('cfg_horarios');
    if (cAviso) cAviso.value = Number.isFinite(cfgGeral.diasAviso) ? cfgGeral.diasAviso : 7;
    if (cHoras) cHoras.value = (cfgGeral.horarios || []).join(', ');
    const cChegadasVerificacao = el('cfg_chegadas_verificacao');
    const cChegadasNotificacao = el('cfg_chegadas_notificacao');
    if (cChegadasVerificacao) cChegadasVerificacao.value = cfgChegadas.horarioVerificacao;
    if (cChegadasNotificacao) cChegadasNotificacao.value = cfgChegadas.horarioNotificacao;
    // Preenche e liga os controles de tema (cor, letra, tamanho)
    initTemaControls(cfgGeral.tema);

    const container = el('lista_marcas_sortable');
    if (!container) return;

    // Estilos para o efeito visual
    if (!document.getElementById('manual-drag-style')) {
        const style = document.createElement('style');
        style.id = 'manual-drag-style';
        style.innerHTML = `
            .marca_item { transition: box-shadow 0.2s; }
            .dragging-active { 
                box-shadow: 0 15px 30px rgba(0,0,0,0.2) !important; 
                opacity: 0.95; 
                border-color: #3498db !important;
            }
            .handle { 
                cursor: grab; 
                padding: 10px 15px; 
                font-size: 20px; 
                color: #ccc; 
                user-select: none; 
            }
            .handle:active { cursor: grabbing; }
        `;
        document.head.appendChild(style);
    }

    // Estilos do recolher/expandir dos cards de Configurações
    // (injetados aqui, como o estilo do arraste acima).
    if (!document.getElementById('config-collapse-style')) {
        const styleColapso = document.createElement('style');
        styleColapso.id = 'config-collapse-style';
        styleColapso.innerHTML = `
            #configs .config_card > h3 { cursor: pointer; user-select: none; }
            #configs .config_card_toggle { background: none; border: none; font-size: 18px; line-height: 1; padding: 0 8px 0 0; color: inherit; cursor: pointer; }
            #configs .config_card.config_colapsado .config_card_corpo { display: none; }
            #configs .config_card.config_colapsado > h3 { margin-bottom: 0; border-bottom: none; padding-bottom: 0; }
        `;
        document.head.appendChild(styleColapso);
    }

    // Ordena
    const marcasOrdenadas = marcasFirebase.sort((a, b) => {
        const ordemA = cfgMarcas[a]?.ordem ?? 999;
        const ordemB = cfgMarcas[b]?.ordem ?? 999;
        return ordemA - ordemB;
    });

    container.innerHTML = marcasOrdenadas.map(marca => `
        <div class="marca_item" data-marca="${marca}" style="display:flex; align-items:center; justify-content:space-between; padding:5px 15px; background:white; margin-bottom:10px; border-radius:12px; border:1px solid #ddd;">
            <div style="display:flex; align-items:center; flex:1;">
                <div class="handle">☰</div>
                <span style="font-weight:bold; color:#2c3e50;">${marca.toUpperCase()}</span>
            </div>
            <input type="checkbox" class="check_visivel" style="width:22px; height:22px; cursor:pointer;" ${cfgMarcas[marca]?.visivel !== false ? 'checked' : ''}>
        </div>
    `).join('');

    // Inicializa o sistema manual
    initManualDrag(container);

    // Marcas do Estoque Confiança: ordem + visibilidade próprias,
    // separadas do Estoque Tauste. Lista = união das marcas que
    // estão no banco com as que já foram salvas no config (marca
    // adicionada à mão continua na lista mesmo sem produto).
    // Sem config salva, usa a mesma ordem/visibilidade da config
    // do Tauste, para a aba continuar igual a hoje.
    const marcasConfFirebase = marcasConfFirebaseSnap.docs.map(d => d.id);
    filaPendentes = new Set(
        filaMarcasSnap.docs
            .filter(d => (d.data().status || 'pendente') === 'pendente')
            .map(d => d.id)
    );
    const cfgConfRaw = cfgMarcasConfianca || {};
    const temCfgConf = Object.keys(cfgConfRaw).length > 0;
    const cfgConf = temCfgConf ? cfgConfRaw : cfgMarcas;
    excluidasConf = Array.isArray(cfgConfRaw._excluidas) ? [...cfgConfRaw._excluidas] : [];
    const todasMarcasConf = [...new Set([
        ...marcasConfFirebase,
        ...Object.keys(cfgConfRaw).filter(k => !k.startsWith('_'))
    ])].filter(m => !excluidasConf.includes(m));
    const marcasConfOrdenadas = todasMarcasConf.sort((a, b) => {
        const ordemA = cfgConf[a]?.ordem ?? 999;
        const ordemB = cfgConf[b]?.ordem ?? 999;
        return ordemA - ordemB;
    });

    // Selo de estado da marca no Confiança: "Aguardando raspagem"
    // (pedido em fila_marcas, sem produtos ainda) ou "Pronta"
    // (já tem produtos em 'confianca'). Sem selo quando a marca
    // está só na config, sem pedido e sem produtos.
    const badgeMarcaConf = (marca) => {
        if (filaPendentes.has(marca)) {
            return `<span class="badge_marca_conf" style="font-size:11px; font-weight:bold; color:#92400e; background:#fef3c7; padding:2px 8px; border-radius:10px; white-space:nowrap;">Aguardando raspagem</span>`;
        }
        if (marcasConfFirebase.includes(marca)) {
            return `<span class="badge_marca_conf" style="font-size:11px; font-weight:bold; color:#166534; background:#dcfce7; padding:2px 8px; border-radius:10px; white-space:nowrap;">Pronta</span>`;
        }
        return '';
    };

    // Relê a fila e atualiza os selos sem recarregar a página.
    // Chamado depois do SALVAR TUDO.
    const atualizarBadgesConf = async () => {
        try {
            const snap = await getDocs(collection(db, 'fila_marcas'));
            filaPendentes = new Set(
                snap.docs
                    .filter(d => (d.data().status || 'pendente') === 'pendente')
                    .map(d => d.id)
            );
            const cc = el('lista_marcas_confianca_sortable');
            if (!cc) return;
            cc.querySelectorAll('.marca_item').forEach((item) => {
                const marca = item.dataset.marca;
                const selo = item.querySelector('.badge_marca_conf');
                const html = badgeMarcaConf(marca);
                if (selo) {
                    if (html) selo.outerHTML = html;
                    else selo.remove();
                } else if (html) {
                    const nomeSpan = item.querySelector('span');
                    if (nomeSpan) nomeSpan.insertAdjacentHTML('afterend', html);
                }
            });
        } catch (e) { /* selo desatualizado não pode falhar o salvar */ }
    };

    const containerConf = el('lista_marcas_confianca_sortable');
    if (containerConf) {
        linhaMarcaConf = (marca) => `
        <div class="marca_item" data-marca="${marca}" style="display:flex; align-items:center; justify-content:space-between; padding:5px 15px; background:white; margin-bottom:10px; border-radius:12px; border:1px solid #ddd;">
            <div style="display:flex; align-items:center; flex:1;">
                <div class="handle">☰</div>
                <span style="font-weight:bold; color:#2c3e50;">${marca.toUpperCase()}</span>
                ${badgeMarcaConf(marca)}
            </div>
            ${adminMarcas ? '<button type="button" class="btn_excluir_marca" title="Excluir marca de verdade (apaga os produtos ao salvar)" style="background:none; border:none; font-size:18px; color:#e74c3c; cursor:pointer; padding:0 8px;">✕</button>' : ''}
            <input type="checkbox" class="check_visivel" style="width:22px; height:22px; cursor:pointer;" ${cfgConf[marca]?.visivel !== false ? 'checked' : ''}>
        </div>`;
        containerConf.innerHTML = marcasConfOrdenadas.map(linhaMarcaConf).join('');
        initManualDrag(containerConf);

        // ✕ marca a marca para exclusão de verdade: no SALVAR TUDO
        // os produtos em confianca/{marca}/itens e o doc da marca
        // são apagados do banco, junto com o pedido na fila. Até
        // salvar, a linha só some da lista. Para só esconder a
        // marca da aba sem apagar os produtos, desmarque o checkbox.
        containerConf.addEventListener('click', (e) => {
            if (!adminMarcas) return;
            const btn = e.target.closest('.btn_excluir_marca');
            if (!btn) return;
            const item = btn.closest('.marca_item');
            if (!item) return;
            const marca = item.dataset.marca;
            marcasParaExcluir.add(marca);
            excluidasConf.push(marca);
            filaPendentes.delete(marca);
            // Se a marca ainda estava aguardando raspagem, cancela o pedido.
            deleteDoc(doc(db, 'fila_marcas', marca)).catch(() => {});
            item.remove();
        });

        // Adicionar marca por nome (vale também para trazer de
        // volta uma marca excluída com o ✕).
        const inputNovaMarcaConf = el('nova_marca_confianca');
        const btnAddMarcaConf = el('add_marca_confianca');
        // Sem ser administrador, some a linha de adicionar marca e o
        // link "Rodar raspagem agora".
        if (inputNovaMarcaConf && inputNovaMarcaConf.parentElement) {
            inputNovaMarcaConf.parentElement.style.display =
                adminMarcas ? 'flex' : 'none';
        }
        // Botões de raspagem (só administradores): marcas
        // pendentes (só fila), só site Confiança (preços, itens
        // novos e fotos, sem CPEweb), só CPEweb (estoque/PLU e
        // detecção de chegadas, sem site/foto) e atualizar tudo
        // (site + CPEweb). Todos gravam um pedido em
        // 'gatilhos_raspagem' e a Cloud Function
        // dispararRaspagemMarcas dispara o workflow da fila; o
        // robô lê o tipo e roda o modo pedido. A automática das
        // 05:00 continua valendo do mesmo jeito.
        const botoesRaspagem = el('botoes_raspagem');
        if (botoesRaspagem) {
            botoesRaspagem.style.display = adminMarcas ? '' : 'none';
        }
        const btnAtualizarMarcas = el('btn_atualizar_marcas');
        const btnAtualizarSite = el('btn_atualizar_site');
        const btnAtualizarCpeweb = el('btn_atualizar_cpeweb');
        const btnAtualizarTudo = el('btn_atualizar_tudo');
        const botoesAtualizar = [btnAtualizarMarcas, btnAtualizarSite,
            btnAtualizarCpeweb, btnAtualizarTudo].filter(Boolean);
        const statusRaspagem = el('status_raspagem');
        const pedirRaspagem = async (tipo) => {
            if (!adminMarcas) return;
            if (tipo === 'marcas' && !filaPendentes.size) {
                if (statusRaspagem) statusRaspagem.textContent =
                    'Nenhuma marca aguardando raspagem agora.';
                return;
            }
            botoesAtualizar.forEach(b => { b.disabled = true; });
            try {
                const gatilhoRef = doc(collection(db, 'gatilhos_raspagem'));
                await setDoc(gatilhoRef, {
                    tipo,
                    marcas: [...filaPendentes],
                    usuario: userSessao.nome,
                    criado_em: new Date().toISOString(),
                    status: 'pendente'
                });
                const mensagensRaspagem = {
                    tudo: 'Pedido enviado ✓ A atualização completa roda em segundo plano e leva cerca de 1 hora.',
                    site: 'Pedido enviado ✓ Só o site Confiança será atualizado (preços, itens novos e fotos), sem CPEweb.',
                    cpeweb: 'Pedido enviado ✓ Só o CPEweb será atualizado (estoque, PLU e chegadas), sem trocar fotos.',
                    marcas: 'Pedido enviado ✓ As marcas pendentes são raspadas em segundo plano (alguns minutos).'
                };
                if (statusRaspagem) statusRaspagem.textContent =
                    mensagensRaspagem[tipo] || mensagensRaspagem.marcas;
                if (typeof toque === 'function') toque('mario_coin_s');
            } catch (e) {
                if (statusRaspagem) statusRaspagem.textContent =
                    'Não deu para enviar o pedido. Tenta de novo.';
            } finally {
                setTimeout(() => {
                    botoesAtualizar.forEach(b => { b.disabled = false; });
                }, 4000);
            }
        };
        if (btnAtualizarMarcas) {
            btnAtualizarMarcas.onclick = () => pedirRaspagem('marcas');
        }
        if (btnAtualizarSite) {
            btnAtualizarSite.onclick = () => pedirRaspagem('site');
        }
        if (btnAtualizarCpeweb) {
            btnAtualizarCpeweb.onclick = () => pedirRaspagem('cpeweb');
        }
        if (btnAtualizarTudo) {
            btnAtualizarTudo.onclick = () => pedirRaspagem('tudo');
        }
        if (inputNovaMarcaConf && btnAddMarcaConf) {
            btnAddMarcaConf.onclick = () => {
                if (!adminMarcas) return;
                const nome = inputNovaMarcaConf.value.trim().toLowerCase();
                if (!nome) return;
                if (containerConf.querySelector(`[data-marca="${nome}"]`)) {
                    inputNovaMarcaConf.value = '';
                    return;
                }
                const idx = excluidasConf.indexOf(nome);
                if (idx !== -1) excluidasConf.splice(idx, 1);
                marcasParaExcluir.delete(nome);
                // O selo da linha nova já nasce como "Aguardando
                // raspagem" quando a marca ainda não tem produtos.
                const precisaRaspagem = !marcasConfFirebase.includes(nome);
                if (precisaRaspagem) filaPendentes.add(nome);
                const div = document.createElement('div');
                div.innerHTML = linhaMarcaConf(nome).trim();
                containerConf.appendChild(div.firstElementChild);
                inputNovaMarcaConf.value = '';
                // Avisa o robô: ele busca a marca no site da Confiança e
                // cria os produtos (com estoque) — em até ~30 min, ou na
                // atualização diária das 08:00. Se não achar nada, o robô
                // tira a marca da lista sozinho. Marca que já tem produtos
                // no banco não precisa de raspagem. Clique em SALVAR TUDO
                // para a marca não se perder ao recarregar a página.
                if (precisaRaspagem) {
                    setDoc(doc(db, 'fila_marcas', nome), {
                        marca: nome,
                        usuario: userSessao.nome,
                        status: 'pendente',
                        criado_em: new Date().toISOString()
                    }).catch(() => {});
                }
            };
        }
    }

    // Lojas Confiança: marca/desmarca quais lojas aparecem na
    // aba Estoque Confiança (sem arrastar — só liga/desliga).
    const containerLojas = el('lista_lojas_sortable');
    if (containerLojas) {
        const visiveis = lojasVisiveis(cfgLojas);
        containerLojas.innerHTML = LOJAS_CONFIANCA.map(loja => `
            <div class="marca_item" data-loja="${loja.numero}" style="display:flex; align-items:center; justify-content:space-between; padding:5px 15px; background:white; margin-bottom:10px; border-radius:12px; border:1px solid #ddd;">
                <div style="display:flex; align-items:center; flex:1;">
                    <span style="font-weight:bold; color:#2c3e50;">${nomeLoja(loja).toUpperCase()}</span>
                </div>
                <input type="checkbox" class="check_visivel" style="width:22px; height:22px; cursor:pointer;" ${visiveis[loja.numero] ? 'checked' : ''}>
            </div>
        `).join('');
    }

    // Botão Salvar
    const btn = el('salvar_configs');
    if (btn) {
        btn.onclick = async () => {
            btn.innerText = "SALVANDO...";
            btn.disabled = true;

            try {
                const marcasObj = {};
                container.querySelectorAll('.marca_item').forEach((item, index) => {
                    const nomeMarca = item.dataset.marca;
                    const estaVisivel = item.querySelector('.check_visivel').checked;
                    marcasObj[nomeMarca] = { ordem: index + 1, visivel: estaVisivel };
                });

                // diasAviso: 0 vale 0 (antes "0" virava 7).
                const diasRaw = parseInt(el('cfg_dias_aviso').value, 10);
                const diasAviso = Number.isFinite(diasRaw) && diasRaw >= 0 ? diasRaw : 7;
                // Horários: só "HH:MM" válidos, sem duplicatas.
                const horariosRaw = el('cfg_horarios').value.split(',').map(h => h.trim()).filter(h => h !== "");
                const horarios = normalizarHorarios(horariosRaw);
                const horariosInvalidos = horariosRaw.filter(h => !horarios.includes(h));
                if (horariosRaw.length && !horarios.length) {
                    alert('Horário de notificação inválido: use o formato HH:MM, por exemplo "07:00, 13:00". Nada foi salvo — corrija e clique em SALVAR TUDO de novo.');
                    btn.innerText = "SALVAR TUDO";
                    btn.disabled = false;
                    return;
                }
                if (horariosInvalidos.length) {
                    alert('Horário(s) ignorado(s) por ser(em) inválido(s): ' + horariosInvalidos.join(', ') + '. Use o formato HH:MM, por exemplo "07:00".');
                }

                const horarioVerificacao = String(el('cfg_chegadas_verificacao')?.value || '').trim();
                const horarioNotificacao = String(el('cfg_chegadas_notificacao')?.value || '').trim();
                if (!REGEX_HORARIO.test(horarioVerificacao) || !REGEX_HORARIO.test(horarioNotificacao)) {
                    alert('Horário de Chegou Mercadoria inválido: preencha "Verificar chegadas às" e "Notificar às". Nada foi salvo — corrija e clique em SALVAR TUDO de novo.');
                    btn.innerText = "SALVAR TUDO";
                    btn.disabled = false;
                    return;
                }
                const chegadasObj = { horarioVerificacao, horarioNotificacao };

                const geralObj = {
                    diasAviso,
                    horarios,
                    tema: lerTemaAtual()
                };

                const marcasConfObj = {};
                const containerConf = el('lista_marcas_confianca_sortable');
                if (containerConf) {
                    containerConf.querySelectorAll('.marca_item').forEach((item, index) => {
                        const nomeMarca = item.dataset.marca;
                        const estaVisivel = item.querySelector('.check_visivel').checked;
                        marcasConfObj[nomeMarca] = { ordem: index + 1, visivel: estaVisivel };
                    });
                    if (excluidasConf.length) marcasConfObj._excluidas = [...excluidasConf];
                }

                const lojasObj = {};
                const containerLojas = el('lista_lojas_sortable');
                if (containerLojas) {
                    containerLojas.querySelectorAll('.marca_item').forEach(item => {
                        lojasObj[item.dataset.loja] = item.querySelector('.check_visivel').checked;
                    });
                }

                // Exclusão de verdade (só 'confianca', nunca 'produtos'):
                // apaga os itens e o doc da marca, o pedido na fila, as
                // chegadas dela na aba Chegou Mercadoria, e tira a
                // marca da config que será gravada abaixo. Se alguma
                // exclusão falhar, aborta o salvar, recoloca a marca
                // na lista e avisa — nada é gravado pela metade.
                if (marcasParaExcluir.size) {
                    const falhasExcluir = [];
                    // Chegadas de todas as marcas, para apagar as das
                    // excluídas. Se a leitura falhar, a exclusão segue
                    // sem essa limpeza (a aba também esconde chegada de
                    // marca que não existe mais).
                    const chegadasSnap = await getDocs(collection(db, 'chegadas')).catch(() => null);
                    for (const marca of [...marcasParaExcluir]) {
                        try {
                            const itensSnap = await getDocs(collection(db, 'confianca', marca, 'itens'));
                            for (const itemDoc of itensSnap.docs) {
                                await deleteDoc(itemDoc.ref);
                            }
                            await deleteDoc(doc(db, 'confianca', marca));
                            await deleteDoc(doc(db, 'fila_marcas', marca)).catch(() => {});
                            if (chegadasSnap) {
                                for (const chegadaDoc of chegadasSnap.docs) {
                                    if (chegadaDoc.data().marca === marca) {
                                        await deleteDoc(chegadaDoc.ref);
                                    }
                                }
                            }
                            delete marcasConfObj[marca];
                            const iEx = excluidasConf.indexOf(marca);
                            if (iEx !== -1) excluidasConf.splice(iEx, 1);
                            marcasParaExcluir.delete(marca);
                        } catch (errExcluir) {
                            falhasExcluir.push(marca);
                        }
                    }
                    // A lista de excluídas pode ter mudado na exclusão acima.
                    if (excluidasConf.length) marcasConfObj._excluidas = [...excluidasConf];
                    else delete marcasConfObj._excluidas;
                    if (falhasExcluir.length) {
                        const ccSalvar = el('lista_marcas_confianca_sortable');
                        for (const marca of falhasExcluir) {
                            if (ccSalvar && !ccSalvar.querySelector(`[data-marca="${marca}"]`)) {
                                const div = document.createElement('div');
                                div.innerHTML = linhaMarcaConf(marca).trim();
                                ccSalvar.appendChild(div.firstElementChild);
                            }
                        }
                        btn.innerText = "ERRO AO EXCLUIR";
                        setTimeout(() => { btn.innerText = "SALVAR TUDO"; }, 2500);
                        return;
                    }
                }

                await setDoc(doc(db, "usuarios", userSessao.nome, "configs", "geral"), geralObj);
                await setDoc(doc(db, "usuarios", userSessao.nome, "configs", "marcas"), marcasObj);
                await setDoc(doc(db, "usuarios", userSessao.nome, "configs", "marcas_confianca"), marcasConfObj);
                await setDoc(doc(db, "usuarios", userSessao.nome, "configs", "lojas"), lojasObj);
                await setDoc(doc(db, "usuarios", userSessao.nome, "configs", "chegadas"), chegadasObj);

                const { rodarEstoqueCompleto } = await import('./estoque.js');
                const { validadesfunc, reagendarTodasValidades } = await import('./validade.js?v=4');
                const { rodarEstoqueConfianca } = await import('./estoque-confianca.js?v=7');
                await rodarEstoqueCompleto();
                validadesfunc();
                await rodarEstoqueConfianca();
                await atualizarBadgesConf();
                // Reagenda os avisos com a config nova (dias/horários)
                // — sem isso, mudar a config não afetava os itens
                // já cadastrados.
                try {
                    const { reagendarNotificacoesChegadas } = await import('./notificacoes-chegadas.js?v=4');
                    await reagendarNotificacoesChegadas();
                } catch (eChegadas) { /* navegador/sem plugin: horários já salvos */ }
                const reag = await reagendarTodasValidades();
                if (reag && reag.motivo === 'permissao') {
                    alert('Configurações salvas! ⚠️ As notificações de validade estão desligadas no celular: libere a permissão de notificações nas configurações do Android para ser avisado.');
                }
                // Raspagem imediata das marcas aguardando (só as que
                // estão em filaPendentes): grava UM pedido em
                // 'gatilhos_raspagem' e a Cloud Function
                // dispararRaspagemMarcas dispara o workflow
                // "Processar Marcas Pendentes" (que raspa só a fila).
                // Só acontece no SALVAR TUDO — marca adicionada e
                // não salva não é raspada. Se gravar o gatilho
                // falhar, o salvar NÃO falha: só não dispara agora
                // (o agendamento de 30 min / diário continua valendo).
                if (filaPendentes.size) {
                    try {
                        const gatilhoRef = doc(collection(db, 'gatilhos_raspagem'));
                        await setDoc(gatilhoRef, {
                            marcas: [...filaPendentes],
                            usuario: userSessao.nome,
                            criado_em: new Date().toISOString(),
                            status: 'pendente'
                        });
                    } catch (eGatilho) { /* sem raspagem imediata desta vez */ }
                }
                if (typeof toque === 'function') toque('mario_coin_s');
                btn.innerText = "SALVO ✓";
                setTimeout(() => { btn.innerText = "SALVAR TUDO"; }, 2500);
            } catch (e) {
                btn.innerText = "ERRO AO SALVAR";
                setTimeout(() => { btn.innerText = "SALVAR TUDO"; }, 2500);
            } finally {
                btn.disabled = false;
            }
        };
    }

    // Reaplica o estado recolhido/expandido após a montagem
    // (as listas são recriadas por innerHTML).
    aplicarEstadoColapso();
}
