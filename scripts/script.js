import { header } from './header.js?v=8';
import { verificar_login, pushvalidade } from './login.js?v=3';
import { abastecer_screen } from './abastecimento.js?v=1';
import { rodarEstoqueCompleto } from './estoque.js';
import { rodarEstoqueConfianca } from './estoque-confianca.js?v=7';
import { validadesfunc, reagendarTodasValidades } from './validade.js?v=5';
import { rodarDashboard } from './dashboard.js';
import { giro_vendas_screen } from './giro.js';
import { configs_screen } from './configs.js?v=11';
import { layout } from './layout.js';
import { chat_screen } from './chat.js?v=1';
import { aplicarTemaSalvo } from './tema.js';
import { iniciarPullRefresh, registrarAtualizacao, esconderSplash } from './pull-refresh.js?v=3';
import { iniciarNotificacoesChegadas } from './notificacoes-chegadas.js?v=5';
import { iniciarNotificacoesPush } from './notificacoes-push.js?v=1';

// Pull-to-refresh: reexecuta a renderização da tela visível (in-page,
// sem location.reload, que abriria o Chrome no wrapper do celular)
registrarAtualizacao(async () => {
    const visivel = document.querySelector('.pagetabela.show');
    const id = visivel ? visivel.id : '';
    const logado = localStorage.getItem('sessao_ikeda');
    if (id === 'itens') rodarEstoqueCompleto();
    else if (id === 'itens_confianca' || id === 'chegou_mercadoria') rodarEstoqueConfianca();
    else if (id === 'dashboard') rodarDashboard();
    else if (id === 'abastecimento') abastecer_screen();
    else if (logado && id === 'validades') await validadesfunc();
    else if (logado && id === 'giro_vendas') await giro_vendas_screen();
    else if (logado && id === 'configs') await configs_screen();
    else if (logado && id === 'layout') await layout();
    else if (logado && id === 'chat') chat_screen();
    else await verificar_login();
});

document.addEventListener('DOMContentLoaded', async () => {
  try {
    iniciarPullRefresh();
    // 1. Verifica o login e aguarda a resposta do Firebase
    await verificar_login();

    // Pegamos a sessão para saber se devemos carregar o restante
    const logado = localStorage.getItem('sessao_ikeda');
    // Aplica o tema salvo do usuário antes de montar as telas
    await aplicarTemaSalvo();

    // 2. Inicializa os componentes da interface
    header();
    abastecer_screen();
    rodarEstoqueCompleto();
    rodarEstoqueConfianca();
    rodarDashboard();

    // Se estiver logado, carregamos as telas que buscam dados no Firebase
    if (logado) {
        await validadesfunc();
        await giro_vendas_screen();
        await configs_screen();
        await layout();
        await pushvalidade(); // Agora busca os alertas na nuvem
        await reagendarTodasValidades(); // Reagenda os avisos com a config atual (dias/horários)
        iniciarNotificacoesChegadas(); // Avisa chegadas novas (só no app Capacitor)
        iniciarNotificacoesPush(); // Push FCM do chat: registra token (só no APK)
        chat_screen();
    }
  } finally {
    // Splash some só quando login/app já foi decidido e montado:
    // quem está logado nunca vê a tela de login piscando
    esconderSplash();
  }
});
