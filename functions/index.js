/* functions/index.js — NOVO
 * Cloud Function do IKEDA App: raspagem imediata das marcas aguardando.
 *
 * Quando a Amanda clica em SALVAR TUDO em Configurações com marcas
 * "Aguardando raspagem", o app grava UM pedido na coleção
 * `gatilhos_raspagem` (scripts/configs.js). Esta função dispara na
 * criação desse pedido e chama a API do GitHub para rodar o workflow
 * "Processar Marcas Pendentes", que raspa SÓ as marcas da fila
 * (webscraping/atualizar_confianca.py --somente-fila) e as adiciona
 * em confianca/{marca}/itens. A atualização completa de tudo
 * continua sendo o workflow diário das 05:00.
 *
 * Push do Chat da Equipe (notificarMensagemChat) está neste mesmo
 * arquivo, abaixo — as duas funções sobem juntas no mesmo deploy.
 *
 * Nenhum segredo neste arquivo. O token do GitHub é um segredo do
 * Firebase, criado por um humano (ver README da PR):
 *   firebase functions:secrets:set GITHUB_PAT --project ikeda-e5dae
 * Um token fino (fine-grained PAT), só no repo jacksonxp7/app-nissin,
 * com permissão Actions: Read and write. Sem ele, a função marca o
 * gatilho como 'erro' e nada é disparado. Nunca colocar token no
 * código do app (ele seria visível para qualquer pessoa).
 */
const { onDocumentCreated } = require("firebase-functions/v2/firestore");
const { defineSecret } = require("firebase-functions/params");
const { setGlobalOptions } = require("firebase-functions/v2");
const logger = require("firebase-functions/logger");

// Região próxima aos usuários (São Paulo).
setGlobalOptions({ region: "southamerica-east1", maxInstances: 10 });

const githubPat = defineSecret("GITHUB_PAT");

const REPO = "jacksonxp7/app-nissin";
const WORKFLOW = "processar-marcas-pendentes.yml";

exports.dispararRaspagemMarcas = onDocumentCreated(
    { document: "gatilhos_raspagem/{gatilhoId}", secrets: [githubPat] },
    async (event) => {
        const snap = event.data;
        if (!snap) return;
        const gatilho = snap.data() || {};
        const marcas = Array.isArray(gatilho.marcas) ? gatilho.marcas : [];
        logger.info("dispararRaspagemMarcas: gatilho recebido", {
            marcas,
            usuario: gatilho.usuario || "",
        });

        try {
            const resp = await fetch(
                `https://api.github.com/repos/${REPO}/actions/workflows/${WORKFLOW}/dispatches`,
                {
                    method: "POST",
                    headers: {
                        Authorization: `Bearer ${githubPat.value()}`,
                        Accept: "application/vnd.github+json",
                        "X-GitHub-Api-Version": "2022-11-28",
                        "Content-Type": "application/json",
                    },
                    body: JSON.stringify({ ref: "main" }),
                }
            );
            if (!resp.ok) {
                throw new Error(`GitHub ${resp.status}: ${(await resp.text()).slice(0, 300)}`);
            }
            // 204 No Content = workflow disparado.
            await snap.ref.update({
                status: "disparado",
                disparado_em: new Date().toISOString(),
            });
            logger.info("dispararRaspagemMarcas: workflow disparado", { marcas });
        } catch (e) {
            logger.error("dispararRaspagemMarcas: falhou", { erro: String(e) });
            try {
                await snap.ref.update({ status: "erro", erro: String(e).slice(0, 500) });
            } catch (e2) { /* não há mais o que fazer */ }
        }
    }
);

/* ------------------------------------------------------------------ */
/* Push FCM do Chat da Equipe: mensagem nova -> notificação com       */
/* nome de quem mandou + texto, para todos da conversa menos o autor. */
/* Tokens em usuarios/{nome}/pushTokens/{id} { token, ... },         */
/* gravados pelo app (scripts/notificacoes-push.js).                  */
/* ------------------------------------------------------------------ */
const admin = require("firebase-admin");
if (!admin.apps.length) admin.initializeApp();
const dbAdmin = admin.firestore();

exports.notificarMensagemChat = onDocumentCreated(
    { document: "conversas/{conversaId}/mensagens/{mensagemId}" },
    async (event) => {
        const snap = event.data;
        if (!snap) return;
        const msg = snap.data() || {};
        const autor = msg.user || "";
        const conversaId = event.params.conversaId;
        if (!autor) return;

        const corpo = msg.type === "image" ? "📷 Foto"
            : msg.type === "validade" ? `📢 Validade: ${msg.vData?.nome || ""}`.trim()
            : String(msg.text || "Nova mensagem").slice(0, 180);
        const titulo = conversaId === "geral"
            ? `${autor} no Grupo Geral`
            : autor;

        // Destinatários: grupo geral = todos os usuários; 1:1 =
        // participantes da conversa (doc conversas/{id} ou o próprio
        // id "nome1_nome2"). Sempre sem o autor.
        let destinatarios = [];
        if (conversaId === "geral") {
            const usuarios = await dbAdmin.collection("usuarios").get();
            destinatarios = usuarios.docs.map((d) => d.id);
        } else {
            const conv = await dbAdmin.doc(`conversas/${conversaId}`).get();
            const participantes = conv.exists ? (conv.data().participantes || []) : [];
            destinatarios = participantes.length ? participantes : conversaId.split("_");
        }
        destinatarios = [...new Set(destinatarios)].filter((n) => n && n !== autor);
        if (!destinatarios.length) return;

        // Tokens de todos os aparelhos dos destinatários.
        const refs = [];
        const tokens = [];
        for (const nome of destinatarios) {
            const ts = await dbAdmin.collection(`usuarios/${nome}/pushTokens`).get();
            ts.forEach((d) => {
                const token = d.data().token;
                if (token) { tokens.push(token); refs.push(d.ref); }
            });
        }
        if (!tokens.length) {
            logger.info("notificarMensagemChat: sem tokens", { conversaId, autor });
            return;
        }

        const resp = await admin.messaging().sendEachForMulticast({
            tokens,
            notification: { title: titulo, body: corpo },
            data: { conversaId, autor, tipo: "chat" },
            android: {
                priority: "high",
                notification: {
                    icon: "ic_stat_name",
                    color: "#1256a8",
                    channelId: "chat",
                    clickAction: "FCM_PLUGIN_ACTIVITY",
                },
            },
        });

        // Limpa tokens mortos (app desinstalado / token rotacionado).
        const mortos = [];
        resp.responses.forEach((r, i) => {
            const code = r.error?.code || "";
            if (code === "messaging/registration-token-not-registered" ||
                code === "messaging/invalid-registration-token") {
                mortos.push(refs[i].delete().catch(() => {}));
            }
        });
        await Promise.all(mortos);
        logger.info("notificarMensagemChat: enviado", {
            conversaId, autor,
            sucesso: resp.successCount, falha: resp.failureCount,
            tokensRemovidos: mortos.length,
        });
    }
);
