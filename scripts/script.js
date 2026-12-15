import { header } from './header.js?v=4';
import { verificar_login, pushvalidade } from './login.js?v=1';
import { abastecer_screen } from './abastecimento.js?v=1';
import { rodarEstoqueCompleto } from './estoque.js';
import { rodarEstoqueConfianca } from './estoque-confianca.js?v=4';
import { validadesfunc, reagendarTodasValidades } from './validade.js?v=3';
import { rodarDashboard } from './dashboard.js';
import { giro_vendas_screen } from './giro.js';
import { configs_screen } from './configs.js?v=7';
import { layout } from './layout.js';
import { chat_screen } from './chat.js?v=1';
import { aplicarTemaSalvo } from './tema.js';

document.addEventListener('DOMContentLoaded', async () => {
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
        chat_screen();
    }
});
