import { el, toque } from './utils.js';
import { db } from './firebase.js';
import { doc, setDoc, getDoc, collection, getDocs, deleteDoc } from "https://www.gstatic.com/firebasejs/9.6.1/firebase-firestore.js";
import { lerTemaAtual, initTemaControls } from './tema.js';

export async function getConfigs() {
    const userSessao = JSON.parse(localStorage.getItem('sessao_ikeda'));
    if (!userSessao) return { diasAviso: 7, horarios: ["07:00"] };
    try {
        const snap = await getDoc(doc(db, "usuarios", userSessao.nome, "configs", "geral"));
        return snap.exists() ? snap.data() : { diasAviso: 7, horarios: ["07:00"] };
    } catch (e) { return { diasAviso: 7, horarios: ["07:00"] }; }
}

export async function getMarcasConfig() {
    const userSessao = JSON.parse(localStorage.getItem('sessao_ikeda'));
    if (!userSessao) return {};
    try {
        const snap = await getDoc(doc(db, "usuarios", userSessao.nome, "configs", "marcas"));
        return snap.exists() ? snap.data() : {};
    } catch (e) { return {}; }
}

/* Marcas do Estoque Confiança (doc "configs/marcas_confianca",
   separado do "marcas" do Estoque Tauste e do "geral" — o
   SALVAR TUDO grava o geral com setDoc sem merge). Formato:
   { marca: { ordem, visivel }, _excluidas: [marca, ...] }.
   Sem doc salvo, a aba usa a config do Estoque Tauste. */
export async function getMarcasConfiancaConfig() {
    const userSessao = JSON.parse(localStorage.getItem('sessao_ikeda'));
    if (!userSessao) return {};
    try {
        const snap = await getDoc(doc(db, "usuarios", userSessao.nome, "configs", "marcas_confianca"));
        return snap.exists() ? snap.data() : {};
    } catch (e) { return {}; }
}

/* Lojas do Confiança, na ordem da grade do CPEweb (Consulta
   Preço Estoque). O nome vem da grade quando disponível; sem
   nome, a tela mostra "Loja NNN". */
export const LOJAS_CONFIANCA = [
    { numero: '19', nome: '' },
    { numero: '27', nome: '' },
    { numero: '35', nome: '' },
    { numero: '60', nome: '' },
    { numero: '78', nome: '' },
    { numero: '86', nome: '' },
    { numero: '94', nome: '' },
    { numero: '116', nome: '' },
    { numero: '124', nome: '' },
    { numero: '132', nome: '' },
    { numero: '140', nome: '' },
    { numero: '159', nome: '' },
    { numero: '167', nome: '' },
    { numero: '175', nome: '' },
    { numero: '183', nome: '' },
    { numero: '191', nome: '' },
    { numero: '205', nome: '' },
    { numero: '523', nome: '' },
    { numero: '604', nome: '' },
    { numero: '1007', nome: '' },
    { numero: '1082', nome: '' },
    { numero: '1163', nome: '' },
    { numero: '1325', nome: '' },
    { numero: '1767', nome: '' },
    { numero: '17604', nome: '' },
    { numero: '18309', nome: '' },
    { numero: '18503', nome: '' },
];

/* Config de quais lojas aparecem na aba Estoque Confiança
   (doc "configs/lojas", separado do "geral" — o SALVAR TUDO
   grava o geral com setDoc sem merge, então nada que vive no
   geral sobrevive se não estiver no geralObj). */
export async function getLojasConfiancaConfig() {
    const userSessao = JSON.parse(localStorage.getItem('sessao_ikeda'));
    if (!userSessao) return {};
    try {
        const snap = await getDoc(doc(db, "usuarios", userSessao.nome, "configs", "lojas"));
        return snap.exists() ? snap.data() : {};
    } catch (e) { return {}; }
}

/* Mapa loja -> visível. Sem config salva, só 175 e 183
   aparecem (o comportamento de hoje). */
export function lojasVisiveis(cfgLojas) {
    const mapa = {};
    for (const loja of LOJAS_CONFIANCA) {
        if (cfgLojas && Object.prototype.hasOwnProperty.call(cfgLojas, loja.numero)) {
            mapa[loja.numero] = cfgLojas[loja.numero] !== false;
        } else {
            mapa[loja.numero] = (loja.numero === '175' || loja.numero === '183');
        }
    }
    return mapa;
}

/* Nome para mostrar na tela: "NOME (NNN)" ou "Loja NNN". */
export function nomeLoja(loja) {
    return loja.nome ? `${loja.nome} (${loja.numero})` : `Loja ${loja.numero}`;
}

/**
 * LÓGICA DE ARRASTE CUSTOMIZADA (SEM BIBLIOTECAS)
 */
function initManualDrag(container) {
    let dragItem = null;
    let placeholder = null;

    container.addEventListener('mousedown', startDrag);
    container.addEventListener('touchstart', startDrag, { passive: false });

    function startDrag(e) {
        // Só arrasta se clicar na handle (☰)
        const handle = e.target.closest('.handle');
        if (!handle) return;

        e.preventDefault();
        dragItem = handle.closest('.marca_item');
        
        // Cria um espaço vazio (placeholder) para manter o buraco na lista
        placeholder = document.createElement('div');
        placeholder.className = 'drag-placeholder';
        placeholder.style.height = dragItem.offsetHeight + 'px';
        placeholder.style.marginBottom = '10px';
        placeholder.style.borderRadius = '12px';
        placeholder.style.background = '#f1f2f6';
        placeholder.style.border = '2px dashed #ccc';

        // Estiliza o item que está sendo carregado
        const rect = dragItem.getBoundingClientRect();
        dragItem.style.width = rect.width + 'px';
        dragItem.style.position = 'fixed';
        dragItem.style.top = rect.top + 'px';
        dragItem.style.left = rect.left + 'px';
        dragItem.style.zIndex = '9999';
        dragItem.style.pointerEvents = 'none';
        dragItem.classList.add('dragging-active');

        dragItem.after(placeholder);

        window.addEventListener('mousemove', moveDrag);
        window.addEventListener('touchmove', moveDrag, { passive: false });
        window.addEventListener('mouseup', endDrag);
        window.addEventListener('touchend', endDrag);
    }

    function moveDrag(e) {
        if (!dragItem) return;

        const clientY = e.type.includes('touch') ? e.touches[0].clientY : e.clientY;
        
        // Faz o item seguir o mouse exatamente no centro
        const height = dragItem.offsetHeight;
        dragItem.style.top = (clientY - height / 2) + 'px';

        // Detecta sobre qual item estamos passando
        const siblings = [...container.querySelectorAll('.marca_item:not(.dragging-active)')];
        const nextSibling = siblings.find(sibling => {
            const rect = sibling.getBoundingClientRect();
            return clientY < rect.top + rect.height / 2;
        });

        if (nextSibling) {
            container.insertBefore(placeholder, nextSibling);
        } else {
            container.appendChild(placeholder);
        }
    }

    function endDrag() {
        if (!dragItem) return;

        // Finaliza o arraste colocando o item real no lugar do placeholder
        placeholder.after(dragItem);
        
        // Reseta estilos
        dragItem.style.position = '';
        dragItem.style.top = '';
        dragItem.style.left = '';
        dragItem.style.width = '';
        dragItem.style.zIndex = '';
        dragItem.style.pointerEvents = '';
        dragItem.classList.remove('dragging-active');
        
        placeholder.remove();
        dragItem = null;

        window.removeEventListener('mousemove', moveDrag);
        window.removeEventListener('touchmove', moveDrag);
        window.removeEventListener('mouseup', endDrag);
        window.removeEventListener('touchend', endDrag);
    }
}

export async function configs_screen() {
    const userSessao = JSON.parse(localStorage.getItem('sessao_ikeda'));
    if (!userSessao) return;

    const [marcasFirebaseSnap, cfgMarcas, cfgGeral, cfgLojas, marcasConfFirebaseSnap, cfgMarcasConfianca] = await Promise.all([
        getDocs(collection(db, 'produtos')),
        getMarcasConfig(),
        getConfigs(),
        getLojasConfiancaConfig(),
        getDocs(collection(db, 'confianca')),
        getMarcasConfiancaConfig()
    ]);

    const marcasFirebase = marcasFirebaseSnap.docs.map(d => d.id);

    // Marcas excluídas com o ✕ no card do Confiança. A exclusão
    // vale até a marca ser adicionada de novo pelo campo abaixo.
    let excluidasConf = [];

    // Preenche inputs
    const cAviso = el('cfg_dias_aviso');
    const cHoras = el('cfg_horarios');
    if (cAviso) cAviso.value = cfgGeral.diasAviso || 7;
    if (cHoras) cHoras.value = (cfgGeral.horarios || []).join(', ');
    // Preenche e liga os controles de tema (cor, letra, tamanho)
    initTemaControls(cfgGeral.tema);

    const container = el('lista_marcas_sortable');
    if (!container) return;

    // Estilos para o efeito visual
    if (!document.getElementById('manual-drag-style')) {
        const style = document.createElement('style');
        style.id = 'manual-drag-style';
        style.innerHTML = `
            .marca_item { transition: box-shadow 0.2s; }
            .dragging-active { 
                box-shadow: 0 15px 30px rgba(0,0,0,0.2) !important; 
                opacity: 0.95; 
                border-color: #3498db !important;
            }
            .handle { 
                cursor: grab; 
                padding: 10px 15px; 
                font-size: 20px; 
                color: #ccc; 
                user-select: none; 
            }
            .handle:active { cursor: grabbing; }
        `;
        document.head.appendChild(style);
    }

    // Ordena
    const marcasOrdenadas = marcasFirebase.sort((a, b) => {
        const ordemA = cfgMarcas[a]?.ordem ?? 999;
        const ordemB = cfgMarcas[b]?.ordem ?? 999;
        return ordemA - ordemB;
    });

    container.innerHTML = marcasOrdenadas.map(marca => `
        <div class="marca_item" data-marca="${marca}" style="display:flex; align-items:center; justify-content:space-between; padding:5px 15px; background:white; margin-bottom:10px; border-radius:12px; border:1px solid #ddd;">
            <div style="display:flex; align-items:center; flex:1;">
                <div class="handle">☰</div>
                <span style="font-weight:bold; color:#2c3e50;">${marca.toUpperCase()}</span>
            </div>
            <input type="checkbox" class="check_visivel" style="width:22px; height:22px; cursor:pointer;" ${cfgMarcas[marca]?.visivel !== false ? 'checked' : ''}>
        </div>
    `).join('');

    // Inicializa o sistema manual
    initManualDrag(container);

    // Marcas do Estoque Confiança: ordem + visibilidade próprias,
    // separadas do Estoque Tauste. Lista = união das marcas que
    // estão no banco com as que já foram salvas no config (marca
    // adicionada à mão continua na lista mesmo sem produto).
    // Sem config salva, usa a mesma ordem/visibilidade da config
    // do Tauste, para a aba continuar igual a hoje.
    const marcasConfFirebase = marcasConfFirebaseSnap.docs.map(d => d.id);
    const cfgConfRaw = cfgMarcasConfianca || {};
    const temCfgConf = Object.keys(cfgConfRaw).length > 0;
    const cfgConf = temCfgConf ? cfgConfRaw : cfgMarcas;
    excluidasConf = Array.isArray(cfgConfRaw._excluidas) ? [...cfgConfRaw._excluidas] : [];
    const todasMarcasConf = [...new Set([
        ...marcasConfFirebase,
        ...Object.keys(cfgConfRaw).filter(k => !k.startsWith('_'))
    ])].filter(m => !excluidasConf.includes(m));
    const marcasConfOrdenadas = todasMarcasConf.sort((a, b) => {
        const ordemA = cfgConf[a]?.ordem ?? 999;
        const ordemB = cfgConf[b]?.ordem ?? 999;
        return ordemA - ordemB;
    });

    const containerConf = el('lista_marcas_confianca_sortable');
    if (containerConf) {
        const linhaMarcaConf = (marca) => `
        <div class="marca_item" data-marca="${marca}" style="display:flex; align-items:center; justify-content:space-between; padding:5px 15px; background:white; margin-bottom:10px; border-radius:12px; border:1px solid #ddd;">
            <div style="display:flex; align-items:center; flex:1;">
                <div class="handle">☰</div>
                <span style="font-weight:bold; color:#2c3e50;">${marca.toUpperCase()}</span>
            </div>
            <button type="button" class="btn_excluir_marca" title="Excluir marca" style="background:none; border:none; font-size:18px; color:#e74c3c; cursor:pointer; padding:0 8px;">✕</button>
            <input type="checkbox" class="check_visivel" style="width:22px; height:22px; cursor:pointer;" ${cfgConf[marca]?.visivel !== false ? 'checked' : ''}>
        </div>`;
        containerConf.innerHTML = marcasConfOrdenadas.map(linhaMarcaConf).join('');
        initManualDrag(containerConf);

        // ✕ exclui a linha da lista (e da aba). Se a marca tiver
        // produtos no banco ela só volta à lista se for adicionada
        // de novo pelo campo abaixo; para só esconder da aba,
        // desmarque o checkbox.
        containerConf.addEventListener('click', (e) => {
            const btn = e.target.closest('.btn_excluir_marca');
            if (!btn) return;
            const item = btn.closest('.marca_item');
            if (!item) return;
            excluidasConf.push(item.dataset.marca);
            // Se a marca ainda estava aguardando raspagem, cancela o pedido.
            deleteDoc(doc(db, 'fila_marcas', item.dataset.marca)).catch(() => {});
            item.remove();
        });

        // Adicionar marca por nome (vale também para trazer de
        // volta uma marca excluída com o ✕).
        const inputNovaMarcaConf = el('nova_marca_confianca');
        const btnAddMarcaConf = el('add_marca_confianca');
        if (inputNovaMarcaConf && btnAddMarcaConf) {
            btnAddMarcaConf.onclick = () => {
                const nome = inputNovaMarcaConf.value.trim().toLowerCase();
                if (!nome) return;
                if (containerConf.querySelector(`[data-marca="${nome}"]`)) {
                    inputNovaMarcaConf.value = '';
                    return;
                }
                const idx = excluidasConf.indexOf(nome);
                if (idx !== -1) excluidasConf.splice(idx, 1);
                const div = document.createElement('div');
                div.innerHTML = linhaMarcaConf(nome).trim();
                containerConf.appendChild(div.firstElementChild);
                inputNovaMarcaConf.value = '';
                // Avisa o robô: ele busca a marca no site da Confiança e
                // cria os produtos (com estoque) — em até ~30 min, ou na
                // atualização diária das 08:00. Se não achar nada, o robô
                // tira a marca da lista sozinho. Marca que já tem produtos
                // no banco não precisa de raspagem.
                if (!marcasConfFirebase.includes(nome)) {
                    setDoc(doc(db, 'fila_marcas', nome), {
                        marca: nome,
                        usuario: userSessao.nome,
                        status: 'pendente',
                        criado_em: new Date().toISOString()
                    }).catch(() => {});
                }
            };
        }
    }

    // Lojas Confiança: marca/desmarca quais lojas aparecem na
    // aba Estoque Confiança (sem arrastar — só liga/desliga).
    const containerLojas = el('lista_lojas_sortable');
    if (containerLojas) {
        const visiveis = lojasVisiveis(cfgLojas);
        containerLojas.innerHTML = LOJAS_CONFIANCA.map(loja => `
            <div class="marca_item" data-loja="${loja.numero}" style="display:flex; align-items:center; justify-content:space-between; padding:5px 15px; background:white; margin-bottom:10px; border-radius:12px; border:1px solid #ddd;">
                <div style="display:flex; align-items:center; flex:1;">
                    <span style="font-weight:bold; color:#2c3e50;">${nomeLoja(loja).toUpperCase()}</span>
                </div>
                <input type="checkbox" class="check_visivel" style="width:22px; height:22px; cursor:pointer;" ${visiveis[loja.numero] ? 'checked' : ''}>
            </div>
        `).join('');
    }

    // Botão Salvar
    const btn = el('salvar_configs');
    if (btn) {
        btn.onclick = async () => {
            btn.innerText = "SALVANDO...";
            btn.disabled = true;

            try {
                const marcasObj = {};
                container.querySelectorAll('.marca_item').forEach((item, index) => {
                    const nomeMarca = item.dataset.marca;
                    const estaVisivel = item.querySelector('.check_visivel').checked;
                    marcasObj[nomeMarca] = { ordem: index + 1, visivel: estaVisivel };
                });

                const geralObj = {
                    diasAviso: parseInt(el('cfg_dias_aviso').value) || 7,
                    horarios: el('cfg_horarios').value.split(',').map(h => h.trim()).filter(h => h !== ""),
                    tema: lerTemaAtual()
                };

                const marcasConfObj = {};
                const containerConf = el('lista_marcas_confianca_sortable');
                if (containerConf) {
                    containerConf.querySelectorAll('.marca_item').forEach((item, index) => {
                        const nomeMarca = item.dataset.marca;
                        const estaVisivel = item.querySelector('.check_visivel').checked;
                        marcasConfObj[nomeMarca] = { ordem: index + 1, visivel: estaVisivel };
                    });
                    if (excluidasConf.length) marcasConfObj._excluidas = [...excluidasConf];
                }

                const lojasObj = {};
                const containerLojas = el('lista_lojas_sortable');
                if (containerLojas) {
                    containerLojas.querySelectorAll('.marca_item').forEach(item => {
                        lojasObj[item.dataset.loja] = item.querySelector('.check_visivel').checked;
                    });
                }

                await setDoc(doc(db, "usuarios", userSessao.nome, "configs", "geral"), geralObj);
                await setDoc(doc(db, "usuarios", userSessao.nome, "configs", "marcas"), marcasObj);
                await setDoc(doc(db, "usuarios", userSessao.nome, "configs", "marcas_confianca"), marcasConfObj);
                await setDoc(doc(db, "usuarios", userSessao.nome, "configs", "lojas"), lojasObj);

                const { rodarEstoqueCompleto } = await import('./estoque.js');
                const { validadesfunc } = await import('./validade.js?v=2');
                const { rodarEstoqueConfianca } = await import('./estoque-confianca.js?v=1');
                await rodarEstoqueCompleto();
                validadesfunc();
                await rodarEstoqueConfianca();
                if (typeof toque === 'function') toque('mario_coin_s');
                btn.innerText = "SALVO ✓";
                setTimeout(() => { btn.innerText = "SALVAR TUDO"; }, 2500);
            } catch (e) {
                btn.innerText = "ERRO AO SALVAR";
                setTimeout(() => { btn.innerText = "SALVAR TUDO"; }, 2500);
            } finally {
                btn.disabled = false;
            }
        };
    }
}
