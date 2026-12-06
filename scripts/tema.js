import { db } from './firebase.js';
import { doc, setDoc, getDoc } from "https://www.gstatic.com/firebasejs/9.6.1/firebase-firestore.js";

/**
 * Tema do site (cor + letra + tamanho).
 *
 * Como funciona:
 * - A cor, a fonte e o tamanho ficam salvos por usuário em
 *   usuarios/{nome}/configs/geral, no campo `tema`:
 *   { cor: 'azul', fonte: 'padrao', tamanho: 'normal' }
 * - O tema é aplicado colocando data-tema / data-fonte / data-tamanho
 *   no <body>; as regras ficam em scss/style.css (seção "TEMAS").
 * - Ao trocar uma opção em Configurações o tema aplica na hora E já
 *   salva no Firestore (sem esperar o SALVAR TUDO, sem reload).
 * - Sem login, vale o padrão (azul) ou o último tema guardado no
 *   aparelho (localStorage 'tema_ikeda').
 *
 * Sem confirm() e sem location.reload() — o app do celular é um
 * wrapper do site e os dois abrem o navegador.
 */

export const TEMA_PADRAO = { cor: 'azul', fonte: 'padrao', tamanho: 'normal' };

// `cor` é a cor do botão na tela de Configurações; primary/secondary/accent
// são as variáveis CSS que o preset troca (devem bater com o style.css).
export const TEMAS = {
    azul:     { nome: 'Azul',     cor: '#5da1e1', primary: '#2c3e50', secondary: '#3498db', accent: '#0084ff' },
    preto:    { nome: 'Preto',    cor: '#333333', primary: '#111111', secondary: '#333333', accent: '#6b7280' },
    vermelho: { nome: 'Vermelho', cor: '#dc2626', primary: '#7f1d1d', secondary: '#dc2626', accent: '#ef4444' },
    verde:    { nome: 'Verde',    cor: '#22c55e', primary: '#14532d', secondary: '#22c55e', accent: '#16a34a' },
    roxo:     { nome: 'Roxo',     cor: '#8b5cf6', primary: '#4c1d95', secondary: '#8b5cf6', accent: '#7c3aed' },
};

export const FONTES = {
    padrao: 'Padrão',
    arial: 'Arial',
    verdana: 'Verdana',
};

export const TAMANHOS = {
    normal: 'Normal',
    grande: 'Grande',
};

// Garante um tema válido mesmo se o salvo estiver incompleto ou inválido.
function normalizarTema(tema) {
    const t = tema && typeof tema === 'object' ? tema : {};
    return {
        cor: TEMAS[t.cor] ? t.cor : TEMA_PADRAO.cor,
        fonte: FONTES[t.fonte] ? t.fonte : TEMA_PADRAO.fonte,
        tamanho: TAMANHOS[t.tamanho] ? t.tamanho : TEMA_PADRAO.tamanho,
    };
}

// Tema que está aplicado agora no <body> (ou o padrão, se nenhum).
export function lerTemaAtual() {
    return normalizarTema({
        cor: document.body.dataset.tema,
        fonte: document.body.dataset.fonte,
        tamanho: document.body.dataset.tamanho,
    });
}

// Aplica o tema no <body> e marca o botão da cor selecionada.
export function aplicarTema(tema) {
    const t = normalizarTema(tema);
    document.body.dataset.tema = t.cor;
    document.body.dataset.fonte = t.fonte;
    document.body.dataset.tamanho = t.tamanho;
    marcarCorSelecionada(t.cor);
    return t;
}

// Lê o tema salvo: Firestore do usuário logado, ou o do aparelho.
export async function lerTemaSalvo() {
    try {
        const sessao = JSON.parse(localStorage.getItem('sessao_ikeda'));
        if (sessao && sessao.nome) {
            const snap = await getDoc(doc(db, 'usuarios', sessao.nome, 'configs', 'geral'));
            if (snap.exists() && snap.data().tema) return normalizarTema(snap.data().tema);
        }
    } catch (e) { /* cai para o fallback do aparelho */ }
    try {
        const local = JSON.parse(localStorage.getItem('tema_ikeda'));
        if (local) return normalizarTema(local);
    } catch (e) { /* sem tema local */ }
    return { ...TEMA_PADRAO };
}

// Lê o salvo e aplica (usado no carregamento do site, em script.js).
export async function aplicarTemaSalvo() {
    return aplicarTema(await lerTemaSalvo());
}

// Aplica na hora e salva. Usa merge:true para NÃO apagar os outros
// campos do doc geral (diasAviso, horarios).
export async function salvarTema(tema) {
    const t = aplicarTema(tema);
    try {
        const sessao = JSON.parse(localStorage.getItem('sessao_ikeda'));
        if (sessao && sessao.nome) {
            await setDoc(doc(db, 'usuarios', sessao.nome, 'configs', 'geral'), { tema: t }, { merge: true });
            return t;
        }
    } catch (e) {
        console.error('Erro ao salvar tema:', e);
    }
    try { localStorage.setItem('tema_ikeda', JSON.stringify(t)); } catch (e) { /* sem armazenamento */ }
    return t;
}

function marcarCorSelecionada(cor) {
    document.querySelectorAll('.tema_cor_btn').forEach(btn => {
        btn.classList.toggle('selecionado', btn.dataset.cor === cor);
    });
}

// Liga os controles da tela de Configurações (chamado por configs_screen).
// Pinta cada botão com a sua cor, marca o atual e salva ao trocar.
export function initTemaControls(temaSalvo) {
    const t = aplicarTema(temaSalvo || lerTemaAtual());

    document.querySelectorAll('.tema_cor_btn').forEach(btn => {
        const preset = TEMAS[btn.dataset.cor];
        if (preset) btn.style.background = preset.cor;
        btn.onclick = () => { salvarTema({ ...lerTemaAtual(), cor: btn.dataset.cor }); };
    });

    const selFonte = document.getElementById('cfg_fonte');
    if (selFonte) {
        selFonte.value = t.fonte;
        selFonte.onchange = () => { salvarTema({ ...lerTemaAtual(), fonte: selFonte.value }); };
    }

    const selTamanho = document.getElementById('cfg_tamanho_fonte');
    if (selTamanho) {
        selTamanho.value = t.tamanho;
        selTamanho.onchange = () => { salvarTema({ ...lerTemaAtual(), tamanho: selTamanho.value }); };
    }

    return t;
}
