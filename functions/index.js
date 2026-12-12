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
 * ATENÇÃO — função do chat separada: a função de push do Chat da
 * Equipe (notificarMensagemChat) já está preparada em
 * ~/workspace/app-nissin-push/functions/index.js (ainda não enviada
 * nem implantada). Se um dia for implantar o push do chat junto,
 * os dois arquivos functions/index.js precisam ser combinados em
 * UM só antes do deploy — não basta copiar um por cima do outro.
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
