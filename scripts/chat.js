import { el, toque } from './utils.js';
import { db } from './firebase.js';
import {
    collection, addDoc, query, orderBy, limitToLast, onSnapshot,
    serverTimestamp, doc, deleteDoc, getDoc, getDocs, where, setDoc
} from "https://www.gstatic.com/firebasejs/9.6.1/firebase-firestore.js";

const Camera = window.Capacitor?.Plugins?.Camera;
const IMGBB_API_KEY = "9f6fd322c28c3a3bd00598cc314ba73d";

let conversaAtualId = null;
let unsubMensagens = null;
let unsubConversaDoc = null;
let unsubLista = null;
let unsubGeral = null;
let meuNomeAtual = null;
let minhaFotoAtual = "";
let primeiraCarga = true;
let ultimoTotalMensagens = 0;
let leituraOutro = null; // Timestamp de leitura do outro (1:1)
let timerDigitando = null;
let ultimoEnvioDigitando = 0;

const FOTO_PADRAO = './img/user_placeholder.png';

export async function chat_screen() {
    const userSessao = JSON.parse(localStorage.getItem('sessao_ikeda'));
    if (!userSessao) return;

    meuNomeAtual = userSessao.nome;
    alternarView('chat_view_lista');

    const meuSnap = await getDoc(doc(db, "usuarios", meuNomeAtual));
    minhaFotoAtual = meuSnap.exists() ? (meuSnap.data().foto || "") : "";

    // -- NAVEGAÇÃO --
    el('btn_novo_chat').onclick = () => alternarView('chat_view_contatos');

    document.querySelectorAll('.btn_voltar_chat').forEach(btn => {
        btn.onclick = () => {
            fecharConversa();
            alternarView('chat_view_lista');
        };
    });

    // -- BUSCA NA LISTA --
    const busca = el('chat_busca');
    if (busca) {
        busca.oninput = () => {
            const termo = busca.value.trim().toLowerCase();
            document.querySelectorAll('#lista_conversas_ativas .chat_item').forEach(item => {
                item.style.display = item.textContent.toLowerCase().includes(termo) ? '' : 'none';
            });
        };
    }

    // -- LISTAS --
    carregarConversasRecentes();
    carregarContatos();

    // -- INPUTS --
    el('btn_chat_menu').onclick = () => el('chat_menu_opcoes').classList.toggle('hide');
    el('opt_foto').onclick = () => { el('chat_menu_opcoes').classList.add('hide'); prepararFoto(); };
    el('opt_validade').onclick = () => { el('chat_menu_opcoes').classList.add('hide'); abrirModalValidades(); };

    el('btn_enviar_chat').onclick = enviarMensagem;
    const input = el('chat_input_texto');
    input.onkeydown = (e) => {
        if (e.key === 'Enter') { e.preventDefault(); enviarMensagem(); }
    };
    input.oninput = avisarDigitando;

    const fileFallback = el('chat_file_fallback');
    if (fileFallback) {
        fileFallback.onchange = async () => {
            const arquivo = fileFallback.files?.[0];
            fileFallback.value = "";
            if (!arquivo) return;
            const base64 = await arquivoParaBase64(arquivo);
            if (base64) await enviarFotoBase64(base64);
        };
    }
}

function fecharConversa() {
    if (unsubMensagens) { unsubMensagens(); unsubMensagens = null; }
    if (unsubConversaDoc) { unsubConversaDoc(); unsubConversaDoc = null; }
    conversaAtualId = null;
    leituraOutro = null;
}

// ---------- LISTA DE CONVERSAS ----------

function carregarConversasRecentes() {
    const lista = el('lista_conversas_ativas');
    const q = query(collection(db, "conversas"), where("participantes", "array-contains", meuNomeAtual));

    if (unsubLista) unsubLista();
    if (unsubGeral) unsubGeral();

    let convsCache = [];
    let geralCache = null;
    let geracao = 0;

    const renderizar = async () => {
        const minhaGeracao = ++geracao;
        const fotos = {};
        await Promise.all(convsCache.map(async conv => {
            const outro = conv.participantes.find(p => p !== meuNomeAtual);
            if (!outro) return;
            try {
                const s = await getDoc(doc(db, "usuarios", outro));
                fotos[outro] = s.exists() ? (s.data().foto || FOTO_PADRAO) : FOTO_PADRAO;
            } catch { fotos[outro] = FOTO_PADRAO; }
        }));
        if (minhaGeracao !== geracao) return; // snapshot mais novo já renderizou

        lista.innerHTML = "";

        // GRUPO GERAL (com prévia e não-lida de verdade)
        lista.appendChild(itemConversa({
            id: 'geral',
            nome: 'GRUPO GERAL',
            foto: './img/logo.png',
            conv: geralCache,
            destaque: true,
            onclick: () => abrirConversa('geral', 'Grupo Geral', './img/logo.png')
        }));

        const ordenadas = [...convsCache]
            .filter(c => c.id !== 'geral')
            .sort((a, b) => (b.ultimaMensagemTime?.seconds || 0) - (a.ultimaMensagemTime?.seconds || 0));

        if (!ordenadas.length) {
            const vazio = document.createElement('p');
            vazio.className = 'chat_vazio';
            vazio.textContent = 'Nenhuma conversa ainda. Toque no + para falar com alguém da equipe.';
            lista.appendChild(vazio);
        }

        for (const conv of ordenadas) {
            const outro = conv.participantes.find(p => p !== meuNomeAtual);
            if (!outro) continue;
            lista.appendChild(itemConversa({
                id: conv.id,
                nome: outro.toUpperCase(),
                foto: fotos[outro] || FOTO_PADRAO,
                conv,
                onclick: () => abrirConversa(conv.id, outro, fotos[outro] || FOTO_PADRAO)
            }));
        }

        const busca = el('chat_busca');
        if (busca && busca.value) busca.oninput();
    };

    unsubLista = onSnapshot(q, (snap) => {
        convsCache = snap.docs.map(d => ({ id: d.id, ...d.data() }));
        renderizar();
    });
    unsubGeral = onSnapshot(doc(db, "conversas", "geral"), (snap) => {
        geralCache = snap.exists() ? { id: 'geral', ...snap.data() } : null;
        renderizar();
    });
}

function itemConversa({ nome, foto, conv, destaque, onclick }) {
    const item = document.createElement('div');
    item.className = 'chat_item' + (destaque ? ' chat_item_geral' : '');

    const ultima = conv?.ultimaMensagem || 'Conversa aberta';
    const hora = conv?.ultimaMensagemTime ? formatarHoraLista(conv.ultimaMensagemTime.seconds * 1000) : '';
    const minhaUltima = conv?.ultimoRemetente === meuNomeAtual;
    const naoLida = !!(conv?.ultimaMensagemTime && conv?.ultimoRemetente && !minhaUltima &&
        (conv.leitura?.[meuNomeAtual]?.seconds || 0) < conv.ultimaMensagemTime.seconds);

    let ticks = '';
    if (minhaUltima && conv?.id !== 'geral') {
        const outro = conv.participantes?.find(p => p !== meuNomeAtual);
        const lida = outro && (conv.leitura?.[outro]?.seconds || 0) >= (conv.ultimaMensagemTime?.seconds || 0);
        ticks = `<span class="chat_ticks${lida ? ' lido' : ''}">${lida ? '✓✓' : '✓'}</span> `;
    }

    item.innerHTML = `
        <img src="${escapar(foto)}" class="chat_avatar" alt="">
        <div class="chat_info">
            <strong>${escapar(nome)}</strong>
            <span class="${naoLida ? 'chat_preview_nova' : ''}">${ticks}${minhaUltima ? 'Você: ' : ''}${escapar(ultima)}</span>
        </div>
        <div class="chat_item_lado">
            ${hora ? `<span class="chat_item_hora${naoLida ? ' nova' : ''}">${hora}</span>` : ''}
            ${naoLida ? '<span class="chat_badge"></span>' : ''}
        </div>
    `;
    item.onclick = onclick;
    return item;
}

// ---------- CONTATOS ----------

async function carregarContatos() {
    const snap = await getDocs(collection(db, "usuarios"));
    const lista = el('lista_todos_usuarios');
    lista.innerHTML = "";

    const usuarios = [];
    snap.forEach(d => {
        const user = d.data();
        if (user.nome && user.nome !== meuNomeAtual) usuarios.push(user);
    });
    usuarios.sort((a, b) => a.nome.localeCompare(b.nome));

    for (const user of usuarios) {
        const item = document.createElement('div');
        item.className = 'chat_item';
        item.innerHTML = `
            <img src="${escapar(user.foto || FOTO_PADRAO)}" class="chat_avatar" alt="">
            <div class="chat_info"><strong>${escapar(user.nome.toUpperCase())}</strong><span>Toque para conversar</span></div>
        `;
        item.onclick = () => {
            const chatId = [meuNomeAtual, user.nome].sort().join('_');
            abrirConversa(chatId, user.nome, user.foto || FOTO_PADRAO);
        };
        lista.appendChild(item);
    }
}

// ---------- CONVERSA ABERTA ----------

async function abrirConversa(id, nomeDestino, fotoDestino) {
    fecharConversa();
    conversaAtualId = id;
    primeiraCarga = true;
    ultimoTotalMensagens = 0;
    alternarView('chat_view_room');

    let fotoCabecalho = fotoDestino;
    if (id !== 'geral') {
        try {
            const dSnap = await getDoc(doc(db, "usuarios", nomeDestino));
            if (dSnap.exists()) fotoCabecalho = dSnap.data().foto || fotoCabecalho;
        } catch { /* mantém a foto que já tinha */ }
    }

    el('chat_room_nome').innerText = nomeDestino.toUpperCase();
    el('chat_room_foto').src = fotoCabecalho || FOTO_PADRAO;
    el('chat_room_status').innerText = id === 'geral' ? 'Chat da equipe' : '';
    el('chat_mensagens').innerHTML = '<p class="chat_vazio">Carregando mensagens...</p>';
    esconderPillNovas();

    marcarLida();

    // Doc da conversa: leitura do outro (✓✓) + digitando
    unsubConversaDoc = onSnapshot(doc(db, "conversas", id), (snap) => {
        if (!snap.exists() || conversaAtualId !== id) return;
        const dados = snap.data();
        if (id !== 'geral') {
            const outro = (dados.participantes || []).find(p => p !== meuNomeAtual) || nomeDestino;
            leituraOutro = dados.leitura?.[outro] || null;
            atualizarTicks();
        }
        const agora = Date.now();
        const digitando = Object.entries(dados.digitando || {})
            .filter(([quem, quando]) => quem !== meuNomeAtual && quando?.toMillis && agora - quando.toMillis() < 4000)
            .map(([quem]) => quem);
        const status = el('chat_room_status');
        if (digitando.length) {
            status.innerText = id === 'geral' ? `${digitando[0]} está digitando...` : 'digitando...';
            status.classList.add('digitando');
        } else {
            status.innerText = id === 'geral' ? 'Chat da equipe' : '';
            status.classList.remove('digitando');
        }
    });

    // Últimas 100 mensagens (antes: as 70 mais ANTIGAS — mensagem nova sumia)
    const q = query(collection(db, "conversas", id, "mensagens"), orderBy("timestamp", "asc"), limitToLast(100));

    unsubMensagens = onSnapshot(q, (snap) => {
        if (conversaAtualId !== id) return;
        const box = el('chat_mensagens');
        const pertoDoFim = box.scrollHeight - box.scrollTop - box.clientHeight < 140;
        const mensagens = snap.docs.map(d => ({ id: d.id, ...d.data() }));
        const chegouNova = mensagens.length > ultimoTotalMensagens;
        const ultimaEhMinha = mensagens.length && mensagens[mensagens.length - 1].user === meuNomeAtual;

        renderizarMensagens(mensagens);

        if (primeiraCarga || pertoDoFim || ultimaEhMinha) {
            box.scrollTop = box.scrollHeight;
            esconderPillNovas();
        } else if (chegouNova) {
            mostrarPillNovas();
        }
        primeiraCarga = false;
        ultimoTotalMensagens = mensagens.length;
        marcarLida();
    });
}

function renderizarMensagens(mensagens) {
    const box = el('chat_mensagens');
    box.innerHTML = "";

    if (!mensagens.length) {
        box.innerHTML = '<p class="chat_vazio">Nenhuma mensagem ainda. Diga oi 👋</p>';
        return;
    }

    let diaAnterior = null;
    let remetenteAnterior = null;

    for (const msg of mensagens) {
        const data = msg.timestamp ? new Date(msg.timestamp.seconds * 1000) : new Date();
        const dia = data.toDateString();
        if (dia !== diaAnterior) {
            const sep = document.createElement('div');
            sep.className = 'chat_data_sep';
            sep.innerHTML = `<span>${rotuloDia(data)}</span>`;
            box.appendChild(sep);
            diaAnterior = dia;
            remetenteAnterior = null;
        }
        const agrupada = msg.user === remetenteAnterior;
        remetenteAnterior = msg.user;
        box.appendChild(elementoMensagem(msg, data, agrupada));
    }
}

function elementoMensagem(msg, data, agrupada) {
    const isMinha = msg.user === meuNomeAtual;
    const hora = formatarHora(data);

    const div = document.createElement('div');
    div.className = `msg_row ${isMinha ? 'minha' : 'outra'}${agrupada ? ' agrupada' : ''}`;

    let html = "";
    if (msg.type === 'image' && msg.image) {
        html = `<img src="${escapar(msg.image)}" class="chat_img_msg" loading="lazy" alt="Foto enviada">`;
    } else if (msg.type === 'validade' && msg.vData) {
        const venc = String(msg.vData.venc || '').split('-').reverse().join('/');
        html = `<div class="card_validade_chat">
            <div class="info_vld"><strong>⚠️ VALIDADE</strong><span>${escapar(msg.vData.nome || '')}</span><span>Vence: ${escapar(venc)}</span></div>
            ${msg.vData.imagem ? `<img src="${escapar(msg.vData.imagem)}" class="img_vld_mini" alt="">` : ''}
        </div>`;
    } else {
        html = `<div class="msg_texto">${escapar(msg.text || '').replace(/\n/g, '<br>')}</div>`;
    }

    const mostrarAvatar = !isMinha && !agrupada;
    const mostrarNome = conversaAtualId === 'geral' && !isMinha && !agrupada;
    const pendente = !msg.timestamp;
    let ticks = '';
    if (isMinha && conversaAtualId !== 'geral') {
        const lida = !pendente && leituraOutro && leituraOutro.seconds >= msg.timestamp.seconds;
        ticks = `<span class="chat_ticks${lida ? ' lido' : ''}" data-ticks="${msg.timestamp?.seconds || 0}">${pendente ? '🕐' : (lida ? '✓✓' : '✓')}</span>`;
    }

    div.innerHTML = `
        ${mostrarAvatar
            ? `<img src="${escapar(msg.userFoto || FOTO_PADRAO)}" class="chat_avatar chat_avatar_msg" alt="">`
            : '<span class="chat_avatar_espaco"></span>'}
        <div class="msg_corpo">
            ${mostrarNome ? `<span class="msg_user">${escapar(msg.user)}</span>` : ''}
            ${html}
            <span class="msg_hora">${hora} ${ticks}</span>
        </div>
    `;

    const img = div.querySelector('.chat_img_msg');
    if (img) img.onclick = () => window.open(msg.image, '_blank');

    if (isMinha) {
        const apagar = async () => {
            if (confirm("Apagar esta mensagem para todos?")) {
                try { await deleteDoc(doc(db, "conversas", conversaAtualId, "mensagens", msg.id)); }
                catch { alert("Não consegui apagar agora. Tenta de novo."); }
            }
        };
        div.ondblclick = apagar;
        let timerToque = null;
        div.addEventListener('touchstart', () => { timerToque = setTimeout(apagar, 650); }, { passive: true });
        div.addEventListener('touchend', () => clearTimeout(timerToque));
        div.addEventListener('touchmove', () => clearTimeout(timerToque), { passive: true });
    }
    return div;
}

function atualizarTicks() {
    if (!leituraOutro) return;
    document.querySelectorAll('[data-ticks]').forEach(span => {
        const quando = Number(span.dataset.ticks);
        if (quando && leituraOutro.seconds >= quando) {
            span.textContent = '✓✓';
            span.classList.add('lido');
        }
    });
}

function marcarLida() {
    if (!conversaAtualId) return;
    setDoc(doc(db, "conversas", conversaAtualId), {
        [`leitura.${meuNomeAtual}`]: serverTimestamp()
    }, { merge: true }).catch(() => {});
}

function avisarDigitando() {
    if (!conversaAtualId) return;
    const agora = Date.now();
    if (agora - ultimoEnvioDigitando < 2000) return;
    ultimoEnvioDigitando = agora;
    setDoc(doc(db, "conversas", conversaAtualId), {
        [`digitando.${meuNomeAtual}`]: serverTimestamp()
    }, { merge: true }).catch(() => {});
    clearTimeout(timerDigitando);
}

// ---------- ENVIAR ----------

async function salvarMensagem(dados) {
    const refChat = doc(db, "conversas", conversaAtualId);
    const updateData = {
        participantes: conversaAtualId === 'geral' ? [] : conversaAtualId.split('_'),
        ultimaMensagem: dados.text || "Mídia",
        ultimoRemetente: meuNomeAtual,
        ultimaMensagemTime: serverTimestamp(),
        [`leitura.${meuNomeAtual}`]: serverTimestamp()
    };
    if (conversaAtualId !== 'geral') updateData[`fotos.${meuNomeAtual}`] = minhaFotoAtual;

    await setDoc(refChat, updateData, { merge: true });
    await addDoc(collection(db, "conversas", conversaAtualId, "mensagens"), {
        ...dados,
        user: meuNomeAtual,
        userFoto: minhaFotoAtual,
        timestamp: serverTimestamp()
    });
    toque('z_s');
}

let enviando = false;
async function enviarMensagem() {
    const input = el('chat_input_texto');
    const texto = input.value.trim();
    if (!texto || !conversaAtualId || enviando) return;
    enviando = true;
    input.value = "";
    try {
        await salvarMensagem({ type: 'text', text: texto });
    } catch {
        input.value = texto;
        alert("Não consegui enviar. Confere a internet e tenta de novo.");
    } finally {
        enviando = false;
        input.focus();
    }
}

// ---------- FOTO E VALIDADE ----------

async function prepararFoto() {
    if (!conversaAtualId) return;
    if (Camera) {
        try {
            const image = await Camera.getPhoto({ quality: 60, resultType: "base64" });
            if (image?.base64String) await enviarFotoBase64(image.base64String);
            return;
        } catch { /* cancelou ou sem câmera: tenta o seletor de arquivo */ }
    }
    el('chat_file_fallback')?.click();
}

function arquivoParaBase64(arquivo) {
    return new Promise((resolve) => {
        const leitor = new FileReader();
        leitor.onload = () => resolve(String(leitor.result).split(',')[1] || null);
        leitor.onerror = () => resolve(null);
        leitor.readAsDataURL(arquivo);
    });
}

async function enviarFotoBase64(base64) {
    const btn = el('opt_foto');
    const rotulo = btn.textContent;
    btn.textContent = '⏳';
    try {
        const body = new FormData();
        body.append('image', base64);
        const res = await fetch(`https://api.imgbb.com/1/upload?key=${IMGBB_API_KEY}`, { method: 'POST', body });
        const json = await res.json();
        if (!json.success) throw new Error('upload');
        await salvarMensagem({ type: 'image', image: json.data.url, text: '📷 Foto' });
    } catch {
        alert("Não consegui enviar a foto. Confere a internet e tenta de novo.");
    } finally {
        btn.textContent = rotulo;
    }
}

async function abrirModalValidades() {
    if (!conversaAtualId) return;
    const modal = el('modal_escolher_validade');
    const lista = el('lista_validades_chat');
    modal.classList.remove('hide');
    lista.innerHTML = "Buscando...";
    try {
        const snap = await getDocs(collection(db, "usuarios", meuNomeAtual, "validades"));
        lista.innerHTML = snap.empty ? '<p class="chat_vazio">Você não tem validades cadastradas.</p>' : "";
        snap.forEach(d => {
            const v = d.data();
            const div = document.createElement('div');
            div.className = 'item_vld_chat';
            div.innerHTML = `<img src="${escapar(v.imagem || './img/logo.png')}" style="width:40px" alt=""> <strong>${escapar(v.nome || '')}</strong>`;
            div.onclick = async () => {
                modal.classList.add('hide');
                try {
                    await salvarMensagem({ type: 'validade', vData: { nome: v.nome, venc: v.validade, imagem: v.imagem || '' }, text: '📢 Validade' });
                } catch { alert("Não consegui compartilhar a validade."); }
            };
            lista.appendChild(div);
        });
    } catch {
        lista.innerHTML = '<p class="chat_vazio">Erro ao buscar validades.</p>';
    }
    el('fechar_modal_vld').onclick = () => modal.classList.add('hide');
}

// ---------- UTILITÁRIOS ----------

function alternarView(idView) {
    document.querySelectorAll('.chat_view').forEach(v => v.classList.add('hide'));
    el(idView).classList.remove('hide');
    toque('cursor_s');
}

function pillNovas() {
    let pill = el('chat_pill_novas');
    if (!pill) {
        pill = document.createElement('button');
        pill.id = 'chat_pill_novas';
        pill.textContent = '↓ Novas mensagens';
        pill.onclick = () => {
            const box = el('chat_mensagens');
            box.scrollTop = box.scrollHeight;
            esconderPillNovas();
        };
        el('chat_view_room').appendChild(pill);
    }
    return pill;
}
function mostrarPillNovas() { pillNovas().classList.remove('hide'); }
function esconderPillNovas() { el('chat_pill_novas')?.classList.add('hide'); }

function escapar(valor) {
    return String(valor ?? '')
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function formatarHora(data) {
    return data.getHours().toString().padStart(2, '0') + ':' + data.getMinutes().toString().padStart(2, '0');
}

function rotuloDia(data) {
    const hoje = new Date();
    const ontem = new Date(); ontem.setDate(hoje.getDate() - 1);
    if (data.toDateString() === hoje.toDateString()) return 'Hoje';
    if (data.toDateString() === ontem.toDateString()) return 'Ontem';
    return data.toLocaleDateString('pt-BR');
}

function formatarHoraLista(ms) {
    const data = new Date(ms);
    const hoje = new Date();
    const ontem = new Date(); ontem.setDate(hoje.getDate() - 1);
    if (data.toDateString() === hoje.toDateString()) return formatarHora(data);
    if (data.toDateString() === ontem.toDateString()) return 'Ontem';
    return data.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: '2-digit' });
}
