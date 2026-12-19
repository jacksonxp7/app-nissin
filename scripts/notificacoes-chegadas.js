import { db } from './firebase.js';
import { getMarcasConfig, getMarcasConfiancaConfig, getLojasConfiancaConfig, lojasVisiveis, LOJAS_CONFIANCA, nomeLoja } from './configs.js?v=8';

/**
 * Notificação "Chegou mercadoria" (só no app Capacitor).
 *
 * Ao abrir o app (logado), consulta a coleção 'chegadas' (gravada
 * pelo robô quando o estoque aumenta), filtra as últimas 24h, as
 * lojas visíveis e as marcas visíveis do usuário (mesma regra da
 * aba Chegou Mercadoria) e agenda uma notificação local para cada
 * chegada ainda não avisada, para a próxima 05:00 da manhã (pedido
 * do Jackson: só uma vez de manhã, às 5h — nada de verificar a
 * cada 15 min). Mais de 5 chegadas novas viram um resumo único.
 *
 * Limitação honesta: sem servidor de push, o app fechado não acorda
 * sozinho para descobrir chegadas novas — a verificação acontece na
 * abertura do app; o aviso agendado para as 05:00 dispara mesmo com
 * o app fechado.
 *
 * Fora do Capacitor (navegador) ou sem o plugin LocalNotifications,
 * tudo aqui é no-op e nada quebra.
 */

const CHAVE_AVISADAS = 'ikeda_chegadas_avisadas';
const MAX_IDS_GUARDADOS = 500;
const JANELA_MS = 24 * 60 * 60 * 1000;
const LIMITE_RESUMO = 5;

const Plugins = window.Capacitor?.Plugins;
const LocalNotifications = Plugins?.LocalNotifications;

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

/* Próxima 05:00 da manhã: se ainda não passou das 05:00 de hoje,
   hoje 05:00; senão, amanhã 05:00. */
function proximaCincoDaManha() {
  const alvo = new Date();
  alvo.setHours(5, 0, 0, 0);
  if (alvo.getTime() <= Date.now()) alvo.setDate(alvo.getDate() + 1);
  return alvo.getTime();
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

    const horarioAviso = proximaCincoDaManha();
    let notifications;
    if (novas.length > LIMITE_RESUMO) {
      const lojas = [...new Set(novas.map(c => nomeDaLoja(c.loja)))].join(', ');
      notifications = [{
        title: '📦 Chegou mercadoria',
        body: `${novas.length} itens novos chegaram (${lojas}). Abra a aba Chegou Mercadoria.`,
        id: idNotificacao('chegadas-resumo-' + novas.map(c => c.id).join(',')),
        schedule: { at: new Date(horarioAviso) },
        android: { importance: 'high', smallIcon: 'ic_stat_name', color: '#1256a8' }
      }];
    } else {
      notifications = novas.map((c, i) => ({
        title: '📦 Chegou mercadoria',
        body: `${c.nome ?? 'Produto'} — ${nomeDaLoja(c.loja)}: chegou ${typeof c.chegou === 'number' ? c.chegou.toLocaleString('pt-BR') : '?'} un.`,
        id: idNotificacao('chegada-' + c.id),
        schedule: { at: new Date(horarioAviso + i * 1000) },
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
  // Só na abertura do app: agenda os avisos para a próxima 05:00.
  verificarChegadas();
}
