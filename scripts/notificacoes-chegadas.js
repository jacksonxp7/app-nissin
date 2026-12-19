import { db } from './firebase.js';
import { getMarcasConfig, getMarcasConfiancaConfig, getLojasConfiancaConfig, lojasVisiveis, LOJAS_CONFIANCA, nomeLoja } from './configs.js?v=8';

/**
 * Notificação "Chegou mercadoria" (só no app Capacitor).
 *
 * Ao abrir o app (logado) e a cada 15 min com ele aberto, consulta
 * a coleção 'chegadas' (gravada pelo robô quando o estoque aumenta),
 * filtra as últimas 24h, as lojas visíveis e as marcas visíveis do
 * usuário (mesma regra da aba Chegou Mercadoria) e dispara uma
 * notificação local imediata para cada chegada ainda não avisada.
 * Mais de 5 chegadas novas viram uma notificação resumo.
 *
 * Limitação honesta: sem servidor de push, o app fechado não acorda
 * sozinho — a chegada é avisada na próxima abertura do app (ou na
 * verificação de 15 min com ele aberto).
 *
 * Fora do Capacitor (navegador) ou sem o plugin LocalNotifications,
 * tudo aqui é no-op e nada quebra.
 */

const CHAVE_AVISADAS = 'ikeda_chegadas_avisadas';
const MAX_IDS_GUARDADOS = 500;
const JANELA_MS = 24 * 60 * 60 * 1000;
const INTERVALO_MS = 15 * 60 * 1000;
const LIMITE_RESUMO = 5;

const Plugins = window.Capacitor?.Plugins;
const LocalNotifications = Plugins?.LocalNotifications;

let timer = null;
let verificando = false;

function ehNativo() {
  return !!(window.Capacitor?.isNativePlatform?.() && LocalNotifications);
}

function lerAvisadas() {
  try {
    const lista = JSON.parse(localStorage.getItem(CHAVE_AVISADAS) || '[]');
    return Array.isArray(lista) ? lista.filter(id => typeof id === 'string') : [];
  } catch (e) {
    return [];
  }
}

function salvarAvisadas(ids) {
  try {
    localStorage.setItem(CHAVE_AVISADAS, JSON.stringify(ids.slice(-MAX_IDS_GUARDADOS)));
  } catch (e) { /* localStorage cheio/indisponível: avisa de novo depois */ }
}

/* ID numérico determinístico (hash FNV-1a) a partir do id do doc,
   mesmo padrão das notificações de validade. */
function idNotificacao(texto) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < texto.length; i++) {
    hash ^= texto.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) % 2000000000;
}

async function garantirPermissao() {
  try {
    if (typeof LocalNotifications.checkPermissions === 'function') {
      const atual = await LocalNotifications.checkPermissions();
      if (atual.display === 'granted') return true;
      if (atual.display === 'denied') return false;
    }
    const pedido = await LocalNotifications.requestPermissions();
    return pedido.display === 'granted';
  } catch (e) {
    console.warn('Permissão de notificações (chegadas) não verificada:', e);
    return false;
  }
}

function nomeDaLoja(numero) {
  const loja = LOJAS_CONFIANCA.find(l => l.numero === String(numero));
  return loja ? nomeLoja(loja) : `Loja ${numero}`;
}

async function buscarChegadasNovas() {
  const { collection, getDocs } = await import("https://www.gstatic.com/firebasejs/9.6.1/firebase-firestore.js");

  const cfgLojas = await getLojasConfiancaConfig();
  const visiveis = lojasVisiveis(cfgLojas);

  const cfgConfRaw = await getMarcasConfiancaConfig();
  const cfgMarcas = Object.keys(cfgConfRaw).length ? cfgConfRaw : await getMarcasConfig();
  const excluidasConf = Array.isArray(cfgConfRaw._excluidas) ? cfgConfRaw._excluidas : [];
  const marcaVisivel = marca => {
    if (excluidasConf.includes(marca)) return false;
    return cfgMarcas[marca] ? cfgMarcas[marca].visivel !== false : true;
  };

  const categoriasSnap = await getDocs(collection(db, 'confianca'));
  const marcasExistentes = new Set(categoriasSnap.docs.map(d => d.id));

  const snap = await getDocs(collection(db, 'chegadas'));
  const limite = Date.now() - JANELA_MS;
  const avisadas = new Set(lerAvisadas());

  const novas = [];
  snap.forEach(docChegada => {
    if (avisadas.has(docChegada.id)) return;
    const c = docChegada.data();
    const quando = Date.parse(c.criado_em || '');
    if (Number.isNaN(quando) || quando < limite) return;
    if (!visiveis[String(c.loja)]) return;
    const marca = c.marca || 'sem marca';
    if (!marcasExistentes.has(marca) || !marcaVisivel(marca)) return;
    novas.push({ id: docChegada.id, ...c, quando });
  });

  novas.sort((a, b) => a.quando - b.quando);
  return novas;
}

export async function verificarChegadas() {
  if (!ehNativo() || verificando) return;
  if (!localStorage.getItem('sessao_ikeda')) return;
  verificando = true;
  try {
    const novas = await buscarChegadasNovas();
    if (!novas.length) return;
    if (!await garantirPermissao()) return;

    const agora = Date.now() + 1000;
    let notifications;
    if (novas.length > LIMITE_RESUMO) {
      const lojas = [...new Set(novas.map(c => nomeDaLoja(c.loja)))].join(', ');
      notifications = [{
        title: '📦 Chegou mercadoria',
        body: `${novas.length} itens novos chegaram (${lojas}). Abra a aba Chegou Mercadoria.`,
        id: idNotificacao('chegadas-resumo-' + novas.map(c => c.id).join(',')),
        schedule: { at: new Date(agora) },
        android: { importance: 'high', smallIcon: 'ic_stat_name', color: '#1256a8' }
      }];
    } else {
      notifications = novas.map((c, i) => ({
        title: '📦 Chegou mercadoria',
        body: `${c.nome ?? 'Produto'} — ${nomeDaLoja(c.loja)}: chegou ${typeof c.chegou === 'number' ? c.chegou.toLocaleString('pt-BR') : '?'} un.`,
        id: idNotificacao('chegada-' + c.id),
        schedule: { at: new Date(agora + i * 1000) },
        android: { importance: 'high', smallIcon: 'ic_stat_name', color: '#1256a8' }
      }));
    }

    await LocalNotifications.schedule({ notifications });

    // Só marca como avisada depois de agendar com sucesso.
    salvarAvisadas([...lerAvisadas(), ...novas.map(c => c.id)]);
  } catch (e) {
    console.warn('Verificação de chegadas falhou:', e);
  } finally {
    verificando = false;
  }
}

export function iniciarNotificacoesChegadas() {
  if (!ehNativo()) return;
  verificarChegadas();
  if (timer) clearInterval(timer);
  timer = setInterval(verificarChegadas, INTERVALO_MS);
}
