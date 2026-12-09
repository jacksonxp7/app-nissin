/* ============================================================
   DROPDOWN DE SUGESTÕES (DOM puro)
   Substitui o popup do <datalist> nativo, que não aparece no
   WebView do celular. O dropdown é um <div> comum, por isso
   renderiza em qualquer navegador/WebView.

   Uso:
     anexarSugestoes(input, obterNomes, recarregar)
       input      — o <input> de texto (dentro de um
                    <div class="campo_sugestao"> que também
                    contém o <div class="dropdown_sugestoes">)
       obterNomes — () => string[] | null
                    (null = nomes ainda não carregados)
       recarregar — () => Promise<string[]>
                    recarrega os nomes; usado quando a lista
                    está vazia — cobre a falha do carregamento
                    único no arranque, que nunca tentava de novo
   ============================================================ */

const MAX_OPCOES = 50;

// Minúsculas sem acento, para "avela" achar "Avelã".
function normalizar(s) {
    return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

function escaparHtml(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function anexarSugestoes(input, obterNomes, recarregar) {
    if (!input) return;
    const caixa = input.parentElement;
    const dropdown = caixa ? caixa.querySelector('.dropdown_sugestoes') : null;
    if (!dropdown) return;

    let carregando = false;

    function fechar() {
        dropdown.classList.add('hide');
    }

    // A lista aceita string ("Nome") ou objeto ({ nome, imagem }).
    // Com imagem, a opção mostra uma miniatura à esquerda do nome.
    function renderizar(lista, termo) {
        const t = normalizar(termo);
        const itens = (lista || []).filter(Boolean).map(item => (
            typeof item === 'string'
                ? { nome: item, imagem: '' }
                : { nome: item.nome || '', imagem: item.imagem || '' }
        )).filter(item => item.nome);
        const vistos = new Set();
        const unicos = [];
        for (const item of itens) {
            const chave = normalizar(item.nome);
            if (!chave || vistos.has(chave)) continue;
            vistos.add(chave);
            unicos.push(item);
        }
        const filtrados = t ? unicos.filter(item => normalizar(item.nome).includes(t)) : unicos;
        const mostrar = filtrados.slice(0, MAX_OPCOES);

        let html = '';
        if (mostrar.length === 0) {
            html = '<div class="opcao_sugestao aviso" data-acao="vazio">Nenhum produto encontrado.</div>';
        } else {
            html = mostrar.map(item => {
                const nome = escaparHtml(item.nome);
                if (!item.imagem) {
                    return `<div class="opcao_sugestao" data-nome="${nome}"><span class="nome_sugestao">${nome}</span></div>`;
                }
                return `<div class="opcao_sugestao com_foto" data-nome="${nome}"><img class="thumb_sugestao" src="${escaparHtml(item.imagem)}" alt="" loading="lazy" onerror="this.style.display='none'"><span class="nome_sugestao">${nome}</span></div>`;
            }).join('');
            if (filtrados.length > MAX_OPCOES) {
                html += `<div class="opcao_sugestao mais">… e mais ${filtrados.length - MAX_OPCOES} — continue digitando para filtrar</div>`;
            }
        }
        dropdown.innerHTML = html;
        dropdown.classList.remove('hide');
    }

    function mostrarAviso(texto, acao) {
        dropdown.innerHTML = `<div class="opcao_sugestao aviso" data-acao="${acao || ''}">${escaparHtml(texto)}</div>`;
        dropdown.classList.remove('hide');
    }

    async function abrir() {
        let nomes = obterNomes();
        if (!nomes || nomes.length === 0) {
            // Lista vazia: tenta carregar de novo. O carregamento do
            // arranque pode ter falhado em silêncio no celular e
            // nunca tentava de novo.
            mostrarAviso('Carregando produtos...');
            if (carregando) return;
            carregando = true;
            try {
                nomes = await recarregar();
            } catch (e) {
                console.error('Erro ao recarregar sugestões:', e);
                nomes = [];
            }
            carregando = false;
            // O usuário pode ter fechado o dropdown enquanto carregava.
            if (dropdown.classList.contains('hide')) return;
            if (!nomes || nomes.length === 0) {
                mostrarAviso('Nenhum produto encontrado — toque para tentar de novo', 'tentar');
                return;
            }
        }
        renderizar(nomes, input.value);
    }

    // Foco com o campo vazio mostra a lista inteira (como antes);
    // com texto, mostra só os que batem com o que foi digitado.
    input.addEventListener('focus', abrir);

    input.addEventListener('input', () => {
        if (input.value.trim() === '') {
            abrir();
        } else {
            const nomes = obterNomes();
            if (!nomes || nomes.length === 0) { abrir(); return; }
            renderizar(nomes, input.value);
        }
    });

    // mousedown (não click): o blur do input fecha o dropdown
    // antes do click chegar; com mousedown + preventDefault a
    // escolha entra antes do blur.
    dropdown.addEventListener('mousedown', (e) => {
        e.preventDefault();
        const alvo = e.target.closest('.opcao_sugestao');
        if (!alvo) return;
        if (alvo.dataset.acao === 'tentar') {
            abrir();
            return;
        }
        if (alvo.dataset.acao === 'vazio' || alvo.classList.contains('mais')) return;
        input.value = alvo.dataset.nome || alvo.textContent;
        fechar();
    });

    input.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') fechar();
    });

    document.addEventListener('click', (e) => {
        if (!caixa.contains(e.target)) fechar();
    });
}
