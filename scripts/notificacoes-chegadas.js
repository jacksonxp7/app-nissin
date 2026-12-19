import { db } from './firebase.js';
import { getMarcasConfig, getMarcasConfiancaConfig, getLojasConfiancaConfig, getChegadasConfig, lojasVisiveis, LOJAS_CONFIANCA, nomeLoja } from './configs.js?v=10';

/**
 * Notificação "Chegou mercadoria" (só no app Capacitor).
 *
 * Horários configuráveis em Configurações > Notificações (doc
 * próprio configs/chegadas): "Verificar chegadas às" (padrão
 * 05:00) e "Notificar às" (padrão 07:30). Ao abrir o app logado,
 * consulta a coleção 'chegadas', filtra lojas/marcas visíveis e
 * agenda o aviso para o próximo horário de notificação, só com
 * chegadas registradas até o horário de verificação daquele
 * ciclo. Mais de 5 chegadas novas viram um resumo único.
 *
 * Limitação honesta: sem servidor de push, o app fechado não acorda
 * sozinho para descobrir chegadas novas — a verificação acontece na
 * abertura do app; o aviso já agendado dispara no horário
 * configurado mesmo com o app fechado.
 *
 * Fora do Capacitor (navegador) ou sem o plugin LocalNotifications,
 * tudo aqui é no-op e nada quebra.
 */

const CHAVE_AVISADAS = 'ikeda_chegadas_avisadas';
const CHAVE_AGENDADAS = 'ikeda_chegadas_agendadas';
const MAX_IDS_GUARDADOS = 500;
const JANELA_MS = 24 * 60 * 60 * 1000;
const LIMITE_RESUMO = 5;

/* Acesso PREGUIÇOSO ao plugin, na hora do uso: a ponte do
   Capacitor pode injetar depois do carregamento do módulo;
   capturar numa const no topo guardaria undefined para sempre. */
function obterLocalNotifications() {
  return window.Capacitor?.Plugins?.LocalNotifications;
}

let verificando = false;

function ehNativo() {
  return !!(window.Capacitor?.isNativePlatform?.() && obterLocalNotifications());
}

function lerLista(chave) {
  try {
    const lista = JSON.parse(localStorage.getItem(chave) || '[]');
    return Array.isArray(lista) ? lista.filter(id => typeof id === 'string') : [];
  } catch (e) {
    return [];
  }
}

function salvarLista(chave, ids) {
  try {
    localStorage.setItem(chave, JSON.stringify(ids.slice(-MAX_IDS_GUARDADOS)));
  } catch (e) { /* localStorage cheio/indisponível: avisa de novo depois */ }
}

function lerAvisadas() {
  return lerLista(CHAVE_AVISADAS);
}

function salvarAvisadas(ids) {
  salvarLista(CHAVE_AVISADAS, ids);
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
    console.warn('Permissão de notificações (chegadas) não verificada:', e);
    return false;
  }
}

function dataNoHorario(base, horario) {
  const [hora, minuto] = String(horario).split(':').map(Number);
  const data = new Date(base);
  data.setHours(hora, minuto, 0, 0);
  return data;
}

/* Próximo horário de notificação e o corte de verificação dele:
   a verificação mais recente até esse horário. Ex.: verificar
   05:00 + notificar 07:30 => corte às 05:00 do mesmo dia. */
function proximoCiclo(cfg, agora = new Date()) {
  const notificacao = dataNoHorario(agora, cfg.horarioNotificacao);
  if (notificacao.getTime() <= agora.getTime()) {
    notificacao.setDate(notificacao.getDate() + 1);
  }
  const verificacao = dataNoHorario(notificacao, cfg.horarioVerificacao);
  if (verificacao.getTime() > notificacao.getTime()) {
    verificacao.setDate(verificacao.getDate() - 1);
  }
  return {
    horarioAviso: notificacao.getTime(),
    corteVerificacao: verificacao.getTime()
  };
}

function nomeDaLoja(numero) {
  const loja = LOJAS_CONFIANCA.find(l => l.numero === String(numero));
  return loja ? nomeLoja(loja) : `Loja ${numero}`;
}

async function buscarChegadasNovas(corteVerificacao) {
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
  const limiteInferior = corteVerificacao - JANELA_MS;
  const avisadas = new Set(lerAvisadas());

  const novas = [];
  snap.forEach(docChegada => {
    if (avisadas.has(docChegada.id)) return;
    const c = docChegada.data();
    const quando = Date.parse(c.criado_em || '');
    if (Number.isNaN(quando) || quando < limiteInferior || quando > corteVerificacao) return;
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
    const cfg = await getChegadasConfig();
    const { horarioAviso, corteVerificacao } = proximoCiclo(cfg);
    const novas = await buscarChegadasNovas(corteVerificacao);
    if (!novas.length) return;
    if (!await garantirPermissao()) return;
    const LocalNotifications = obterLocalNotifications();
    let notifications;
    if (novas.length > LIMITE_RESUMO) {
      const lojas = [...new Set(novas.map(c => nomeDaLoja(c.loja)))].join(', ');
      notifications = [{
        title: '📦 Chegou mercadoria',
        body: `${novas.length} itens novos chegaram (${lojas}). Abra a aba Chegou Mercadoria.`,
        id: idNotificacao('chegadas-resumo-' + novas.map(c => c.id).join(',')),
        schedule: { at: new Date(horarioAviso) },
        extra: { tipo: 'chegadas' },
        android: { importance: 'high', smallIcon: 'ic_stat_name', color: '#1256a8' }
      }];
    } else {
      notifications = novas.map((c, i) => ({
        title: '📦 Chegou mercadoria',
        body: `${c.nome ?? 'Produto'} — ${nomeDaLoja(c.loja)}: chegou ${typeof c.chegou === 'number' ? c.chegou.toLocaleString('pt-BR') : '?'} un.`,
        id: idNotificacao('chegada-' + c.id),
        schedule: { at: new Date(horarioAviso + i * 1000) },
        extra: { tipo: 'chegadas' },
        android: { importance: 'high', smallIcon: 'ic_stat_name', color: '#1256a8' }
      }));
    }

    await LocalNotifications.schedule({ notifications });

    // Só marca como avisada depois de agendar com sucesso; guarda
    // também quais estão agendadas para poder reagendar se os
    // horários mudarem em Configurações.
    salvarAvisadas([...lerAvisadas(), ...novas.map(c => c.id)]);
    salvarLista(CHAVE_AGENDADAS, [...lerLista(CHAVE_AGENDADAS), ...novas.map(c => c.id)]);
  } catch (e) {
    console.warn('Verificação de chegadas falhou:', e);
  } finally {
    verificando = false;
  }
}

/* Chamado ao salvar Configurações: cancela o aviso pendente de
   chegadas e agenda de novo já nos horários novos. */
export async function reagendarNotificacoesChegadas() {
  if (!ehNativo()) return;
  const LocalNotifications = obterLocalNotifications();
  try {
    if (typeof LocalNotifications.getPending === 'function' &&
        typeof LocalNotifications.cancel === 'function') {
      const pendentes = await LocalNotifications.getPending();
      const deChegadas = (pendentes?.notifications || []).filter(n =>
        n.extra?.tipo === 'chegadas' || n.title === '📦 Chegou mercadoria');
      if (deChegadas.length) {
        await LocalNotifications.cancel({
          notifications: deChegadas.map(n => ({ id: n.id }))
        });
        const agendadas = new Set(lerLista(CHAVE_AGENDADAS));
        if (agendadas.size) {
          salvarAvisadas(lerAvisadas().filter(id => !agendadas.has(id)));
        } else {
          // Aviso agendado pela versão antiga (sem registro local):
          // libera as chegadas para reagendar no horário novo.
          salvarAvisadas([]);
        }
        salvarLista(CHAVE_AGENDADAS, []);
      }
    }
  } catch (e) {
    console.warn('Reagendamento de chegadas falhou:', e);
  }
  await verificarChegadas();
}

export function iniciarNotificacoesChegadas() {
  if (!ehNativo()) return;
  // Só na abertura do app: agenda para o próximo horário de
  // notificação configurado (padrão 07:30).
  verificarChegadas();
}
