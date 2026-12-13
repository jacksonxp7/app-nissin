import { db } from './firebase.js';
import { getLojasConfiancaConfig, lojasVisiveis, LOJAS_CONFIANCA, nomeLoja } from './configs.js?v=6';


/**
 * Aba "Chegou Mercadoria": chegadas registradas pelo robô de
 * atualização quando a quantidade de um produto aumenta numa loja
 * (coleção 'chegadas' no Firestore). Mostra só as lojas marcadas em
 * Configurações e só os últimos 5 dias, separado por marca, no
 * mesmo visual do Estoque Confiança. Embaixo de cada produto: a
 * quantidade que chegou, a data e a loja, com a comparação
 * (tinha X, ficou Y).
 */

const DIAS_VISIVEIS = 5;

export async function rodarChegouMercadoria() {

  const container = document.getElementById('chegou_mercadoria');

  if (!container) return;

  container.innerHTML = '<p style="padding:20px; color:#aaa; text-align:center;">Carregando chegadas...</p>';

  try {

    const { collection, getDocs } = await import("https://www.gstatic.com/firebasejs/9.6.1/firebase-firestore.js");

    // Só as lojas marcadas em Configurações (sem config, 175 e 183).
    const cfgLojas = await getLojasConfiancaConfig();
    const visiveis = lojasVisiveis(cfgLojas);

    const snap = await getDocs(collection(db, 'chegadas'));

    const limite = Date.now() - DIAS_VISIVEIS * 24 * 60 * 60 * 1000;

    const chegadas = [];
    snap.forEach(docChegada => {
      const c = docChegada.data();
      const quando = Date.parse(c.criado_em || '');
      if (Number.isNaN(quando) || quando < limite) return;
      if (!visiveis[String(c.loja)]) return;
      chegadas.push({ ...c, quando });
    });

    if (!chegadas.length) {
      container.innerHTML = '<p class="vazio">Nenhuma mercadoria chegou nos últimos 5 dias.</p>';
      return;
    }

    // Mais recentes primeiro; marcas na ordem da chegada mais nova.
    chegadas.sort((a, b) => b.quando - a.quando);

    const porMarca = new Map();
    for (const c of chegadas) {
      const marca = c.marca || 'sem marca';
      if (!porMarca.has(marca)) porMarca.set(marca, []);
      porMarca.get(marca).push(c);
    }

    container.innerHTML = '';

    for (const [marca, itens] of porMarca) {

      const idCategoria = 'chegou-' + marca.toLowerCase().replace(/\s+/g, '_');

      const titulo = document.createElement('div');
      titulo.className = 'class_categoria';
      titulo.textContent = marca.toUpperCase();
      titulo.dataset.target = idCategoria;

      const listaDiv = document.createElement('div');
      listaDiv.className = 'class_produto diminuir';
      listaDiv.id = idCategoria;

      container.append(titulo, listaDiv);

      for (const item of itens) {

        const divProd = document.createElement('div');
        divProd.className = 'produto';

        let preco = item.preco;
        if (typeof preco === 'string') preco = preco.replace(',', '.');
        preco = Number(preco);

        const loja = LOJAS_CONFIANCA.find(l => l.numero === String(item.loja));
        const nomeDaLoja = loja ? nomeLoja(loja) : `Loja ${item.loja}`;
        const data = new Date(item.quando).toLocaleDateString('pt-BR');
        const fmt = n => (typeof n === 'number' ? n.toLocaleString('pt-BR') : '—');

        divProd.innerHTML = `
          <p class="texto_descritivo">${item.nome ?? 'Sem nome'}</p>
          <div class="container_img_estoque">
             <img src="${item.imagem ?? ''}" alt="${item.nome ?? ''}" loading="lazy">
          </div>
          <p class="preco_estoque">${!isNaN(preco)
            ? preco.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
            : '—'
          }</p>
          <p class="plu_estoque">PLU ${item.sku ?? '—'}</p>
          <p class="plu_estoque" style="font-weight:bold; color:#166534;">📦 Chegou ${fmt(item.chegou)} un. • ${data} • ${nomeDaLoja}</p>
          <p class="plu_estoque">tinha ${fmt(item.quantidade_anterior)} → ficou ${fmt(item.quantidade_nova)}</p>
        `;

        listaDiv.appendChild(divProd);

      }

    }

    ativarEfeitoAccordionChegou(container);

  } catch (err) {
    console.error('❌ Erro ao carregar chegadas:', err);
    container.innerHTML = '<p class="erro">Erro ao carregar dados.</p>';
  }

}


function ativarEfeitoAccordionChegou(container) {

  container.querySelectorAll('.class_categoria').forEach(botao => {

    botao.onclick = () => {

      const alvo = document.getElementById(botao.dataset.target);

      if (!alvo) return;

      const aberto = alvo.classList.contains('crescer');

      alvo.classList.toggle('crescer', !aberto);

      alvo.classList.toggle('diminuir', aberto);

      botao.classList.toggle('pulsar', !aberto);

    };

  });

}
