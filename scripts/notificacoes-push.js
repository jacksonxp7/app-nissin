/* scripts/notificacoes-push.js
 * Push FCM de mensagens do Chat da Equipe (app fechado).
 *
 * Só roda dentro do APK Capacitor (plugin PushNotifications).
 * No navegador é no-op total, sem quebrar nada.
 *
 * Fluxo: pede permissão -> registra no FCM -> salva o token em
 * usuarios/{nome}/pushTokens/{hashDoToken} { token, plataforma,
 * atualizadoEm }. A Cloud Function notificarMensagemChat lê esses
 * tokens e envia a notificação (nome de quem mandou + mensagem)
 * para todo mundo da conversa, menos o autor.
 *
 * Acesso ao plugin é preguiçoso (na hora do uso), nunca const no
 * topo do módulo — a ponte do Capacitor pode injetar depois.
 */
import { db } from './firebase.js';
import {
    doc, setDoc, serverTimestamp
} from "https://www.gstatic.com/firebasejs/9.6.1/firebase-firestore.js";

let iniciado = false;
let tokenAtual = null;

function obterPush() {
    return window.Capacitor?.Plugins?.PushNotifications || null;
}

function nomeLogado() {
    try {
        const sessao = JSON.parse(localStorage.getItem('sessao_ikeda'));
        return sessao?.nome || null;
    } catch { return null; }
}

/* ID do documento = SHA-256 do token (token FCM pode ter caracteres
   que não servem bem como ID; o token de verdade vai no campo). */
async function idDoToken(token) {
    try {
        const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
        return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
    } catch {
        // Sem crypto.subtle (contexto inseguro): usa o token sanitizado.
        return token.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 200);
    }
}

async function salvarToken(token) {
    const nome = nomeLogado();
    if (!nome || !token) return;
    tokenAtual = token;
    try {
        await setDoc(doc(db, 'usuarios', nome, 'pushTokens', await idDoToken(token)), {
            token,
            plataforma: window.Capacitor?.getPlatform?.() || 'android',
            atualizadoEm: serverTimestamp()
        }, { merge: true });
        console.log('Push: token salvo para', nome);
    } catch (e) {
        console.warn('Push: não consegui salvar o token:', e);
    }
}

function abrirChat() {
    // Mesmo caminho do botão do menu (header.js mostra a tela chat).
    const btn = document.getElementById('btn_chat');
    if (btn) { btn.click(); return; }
    const tela = document.getElementById('chat');
    if (tela) {
        document.querySelectorAll('.pagetabela').forEach(t => t.classList.replace('show', 'hide'));
        tela.classList.replace('hide', 'show');
    }
}

export async function iniciarNotificacoesPush() {
    const Push = obterPush();
    if (!Push) return; // navegador ou APK sem o plugin: silêncio
    if (!nomeLogado()) return;

    if (!iniciado) {
        iniciado = true;

        Push.addListener('registration', (t) => { salvarToken(t?.value); });
        Push.addListener('registrationError', (e) => {
            console.warn('Push: erro de registro FCM (google-services.json no APK?):', e);
        });

        // App aberto: NÃO mostra notificação do sistema (a mensagem já
        // aparece no chat via onSnapshot; mostrar duplicaria).
        Push.addListener('pushNotificationReceived', (n) => {
            console.log('Push recebido em foreground (ignorado):', n?.title);
        });

        // Toque na notificação (app fechado/background): abre o chat.
        Push.addListener('pushNotificationActionPerformed', () => { abrirChat(); });
    }

    try {
        let perm = await Push.checkPermissions();
        if (perm.receive === 'prompt' || perm.receive === 'prompt-with-rationale') {
            perm = await Push.requestPermissions();
        }
        if (perm.receive !== 'granted') {
            console.warn('Push: permissão não concedida:', perm.receive);
            return;
        }
        // Canal Android "chat" (a Cloud Function envia com channelId chat;
        // sem o canal criado, o Android descarta a notificação).
        try {
            await Push.createChannel({
                id: 'chat', name: 'Mensagens do chat',
                description: 'Avisos de mensagem nova no Chat da Equipe',
                importance: 5, visibility: 1, vibration: true
            });
        } catch { /* iOS/antigo: sem canal, segue o jogo */ }
        await Push.register();
        // Se já tínhamos token de um login anterior nesta sessão,
        // garante o vínculo com o usuário atual.
        if (tokenAtual) await salvarToken(tokenAtual);
    } catch (e) {
        console.warn('Push: falha ao registrar:', e);
    }
}
