// Pull-to-refresh do IKEDA App: puxar a tela pra baixo no topo atualiza a
// tela atual reexecutando a função de renderização dela (dados do Firestore).
// NÃO usa location.reload()/replace()/window.open(): no wrapper Capacitor
// do Jackson essas chamadas abrem o Chrome. Tudo acontece in-page.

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

export function iniciarPullRefresh() {
    // Indicador visual
    const indicador = document.createElement('div');
    indicador.id = 'pull-refresh';
    indicador.innerHTML = '<div class="pull-spinner"></div><span class="pull-texto">Puxe para atualizar</span>';
    document.body.appendChild(indicador);
    const spinner = indicador.querySelector('.pull-spinner');
    const texto = indicador.querySelector('.pull-texto');

    const LIMIAR = 70;
    let inicioY = null;
    let distancia = 0;
    let atualizando = false;

    const noTopo = () => (window.scrollY || document.documentElement.scrollTop || 0) <= 0;

    document.addEventListener('touchstart', (e) => {
        if (atualizando || e.touches.length !== 1) return;
        if (e.target.closest('input, select, textarea')) return;
        if (!noTopo()) return;
        inicioY = e.touches[0].clientY;
        distancia = 0;
    }, { passive: true });

    document.addEventListener('touchmove', (e) => {
        if (inicioY === null || atualizando) return;
        const dy = e.touches[0].clientY - inicioY;
        if (dy <= 0 || !noTopo()) {
            distancia = 0;
            indicador.style.transform = 'translate(-50%, -120%)';
            return;
        }
        distancia = dy * 0.65; // resistência igual app nativo
        e.preventDefault(); // só enquanto puxa pra baixo no topo
        const mostrar = Math.min(distancia, 110);
        indicador.style.transform = `translate(-50%, ${mostrar - 60}px)`;
        spinner.style.transform = `rotate(${distancia * 3}deg)`;
        texto.textContent = distancia >= LIMIAR ? 'Solte para atualizar' : 'Puxe para atualizar';
    }, { passive: false });

    document.addEventListener('touchend', async () => {
        if (inicioY === null) return;
        inicioY = null;
        if (distancia < LIMIAR || atualizando) {
            indicador.style.transform = 'translate(-50%, -120%)';
            distancia = 0;
            return;
        }
        atualizando = true;
        distancia = 0;
        indicador.style.transform = 'translate(-50%, 14px)';
        spinner.classList.add('girando');
        texto.textContent = 'Atualizando…';
        try {
            if (atualizarTelaAtual) await atualizarTelaAtual();
        } catch (err) {
            console.error('pull-refresh', err);
        }
        setTimeout(() => {
            indicador.style.transform = 'translate(-50%, -120%)';
            spinner.classList.remove('girando');
            atualizando = false;
        }, 500);
    }, { passive: true });
}
