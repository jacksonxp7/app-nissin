// Pull-to-refresh do IKEDA App: puxar a tela pra baixo no topo atualiza a
// tela atual reexecutando a função de renderização dela (dados do Firestore).
// NÃO usa location.reload()/replace()/window.open(): no wrapper Capacitor
// do Jackson essas chamadas abrem o Chrome. Tudo acontece in-page.
//
// IMPORTANTE: html/body têm height:100vh + overflow:hidden e quem rola são
// containers internos (.pagetabela, #menu etc., overflow-y:auto/scroll).
// Por isso window.scrollY é sempre 0 — o gesto só arma quando o container
// rolável sob o dedo está no topo (scrollTop <= 0) no touchstart.

let atualizarTelaAtual = null;

export function registrarAtualizacao(fn) {
    atualizarTelaAtual = fn;
}

export function esconderSplash() {
    const s = document.getElementById('tela-splash');
    if (!s) return;
    s.classList.add('splash-saindo');
    setTimeout(() => s.remove(), 400);
}

// Acha o ancestral rolável mais próximo do alvo do toque: elemento com
// overflow-y auto/scroll e conteúdo maior que a área visível. Retorna null
// se a tela não tem rolagem (conteúdo menor que a tela).
function containerRolavel(alvo) {
    let el = alvo instanceof Element ? alvo : null;
    while (el && el !== document.body && el !== document.documentElement) {
        const estilo = getComputedStyle(el);
        if ((estilo.overflowY === 'auto' || estilo.overflowY === 'scroll') &&
            el.scrollHeight > el.clientHeight + 1) {
            return el;
        }
        el = el.parentElement;
    }
    return null;
}

export function iniciarPullRefresh() {
    // Indicador visual
    const indicador = document.createElement('div');
    indicador.id = 'pull-refresh';
    indicador.innerHTML = '<div class="pull-spinner"></div><span class="pull-texto">Puxe para atualizar</span>';
    document.body.appendChild(indicador);
    const spinner = indicador.querySelector('.pull-spinner');
    const texto = indicador.querySelector('.pull-texto');

    const LIMIAR = 70;      // distância (com resistência) pra disparar
    const LIMIAR_INICIAL = 10; // só assume o gesto após puxar isso pra baixo
    let inicioX = null;
    let inicioY = null;
    let distancia = 0;
    let assumiu = false;    // já passou do limiar inicial puxando pra baixo
    let atualizando = false;

    const esconder = () => {
        indicador.style.transform = 'translate(-50%, -120%)';
    };

    document.addEventListener('touchstart', (e) => {
        inicioX = inicioY = null;
        distancia = 0;
        assumiu = false;
        if (atualizando || e.touches.length !== 1) return;
        if (e.target.closest('input, select, textarea')) return;
        // Só arma se o container que realmente rola estiver no topo.
        // Sem container rolável (tela curta), arma normalmente.
        const container = containerRolavel(e.target);
        if (container && container.scrollTop > 0) return;
        inicioX = e.touches[0].clientX;
        inicioY = e.touches[0].clientY;
    }, { passive: true });

    document.addEventListener('touchmove', (e) => {
        if (inicioY === null || atualizando) return;
        const dy = e.touches[0].clientY - inicioY;
        const dx = e.touches[0].clientX - inicioX;

        if (!assumiu) {
            // Rolando pra cima, pro lado, ou ainda no começo: não interfere
            // em nada. Se o dedo foi pra cima, desarma o gesto de vez.
            if (dy < -4) { inicioX = inicioY = null; return; }
            if (dy <= LIMIAR_INICIAL || Math.abs(dx) > dy) return;
            assumiu = true;
        }

        distancia = (dy - LIMIAR_INICIAL) * 0.65; // resistência igual app nativo
        if (distancia <= 0) { esconder(); return; }
        e.preventDefault(); // só depois de assumir o gesto puxando pra baixo
        const mostrar = Math.min(distancia, 110);
        indicador.style.transform = `translate(-50%, ${mostrar - 60}px)`;
        spinner.style.transform = `rotate(${distancia * 3}deg)`;
        texto.textContent = distancia >= LIMIAR ? 'Solte para atualizar' : 'Puxe para atualizar';
    }, { passive: false });

    const terminar = async () => {
        if (inicioY === null) return;
        inicioX = inicioY = null;
        if (!assumiu || distancia < LIMIAR || atualizando) {
            esconder();
            distancia = 0;
            assumiu = false;
            return;
        }
        atualizando = true;
        distancia = 0;
        assumiu = false;
        indicador.style.transform = 'translate(-50%, 14px)';
        spinner.classList.add('girando');
        texto.textContent = 'Atualizando…';
        try {
            if (atualizarTelaAtual) await atualizarTelaAtual();
        } catch (err) {
            console.error('pull-refresh', err);
        }
        setTimeout(() => {
            esconder();
            spinner.classList.remove('girando');
            atualizando = false;
        }, 500);
    };

    document.addEventListener('touchend', terminar, { passive: true });
    document.addEventListener('touchcancel', terminar, { passive: true });
}
