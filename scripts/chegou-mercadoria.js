import { db } from './firebase.js';
import { getLojasConfiancaConfig, lojasVisiveis, LOJAS_CONFIANCA, nomeLoja } from './configs.js?v=6';


/**
 * Aba "Chegou Mercadoria": chegadas registradas pelo robô de
 * atualização quando a quantidade de um produto aumenta numa loja
 * (coleção 'chegadas' no Firestore). Mostra só as lojas marcadas em
 * Configurações e só os últimos 5 dias, separado por marca.
 * Visual próprio e compacto (linhas, não a grade do estoque):
 * foto pequena à esquerda; à direita nome, preço/PLU e, embaixo,
 * a quantidade que chegou, a data, a loja e a comparação.
 * O estilo fica em scss/style.css (#chegou_mercadoria).
 */

const DIAS_VISIVEIS = 5;

export async function rodarChegouMercadoria() {

  const container = document.getElementById('chegou_mercadoria');

  if (!container) return;

  container.innerHTML = '<p class="chegou_aviso">Carregando chegadas...</p>';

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
      container.innerHTML = '<p class="chegou_aviso">Nenhuma mercadoria chegou nos últimos 5 dias.</p>';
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

    let primeiraMarca = true;

    for (const [marca, itens] of porMarca) {

      const idCategoria = 'chegou-' + marca.toLowerCase().replace(/\s+/g, '_');

      const titulo = document.createElement('div');
      titulo.className = 'chegou_marca';
      titulo.dataset.target = idCategoria;
      titulo.innerHTML = `
        <span class="chegou_marca_nome">${marca.toUpperCase()}</span>
        <span class="chegou_marca_qtd">${itens.length} ${itens.length === 1 ? 'chegada' : 'chegadas'}</span>
        <span class="chegou_seta">${primeiraMarca ? '▾' : '▸'}</span>
      `;

      const listaDiv = document.createElement('div');
      // A marca com a chegada mais nova já abre; as outras, fechadas.
      listaDiv.className = 'chegou_lista ' + (primeiraMarca ? 'chegou_aberta' : 'chegou_fechada');
      listaDiv.id = idCategoria;
      primeiraMarca = false;

      container.append(titulo, listaDiv);

      for (const item of itens) {

        const linha = document.createElement('div');
        linha.className = 'chegou_item';

        let preco = item.preco;
        if (typeof preco === 'string') preco = preco.replace(',', '.');
        preco = Number(preco);

        const loja = LOJAS_CONFIANCA.find(l => l.numero === String(item.loja));
        const nomeDaLoja = loja ? nomeLoja(loja) : `Loja ${item.loja}`;
        const data = new Date(item.quando).toLocaleDateString('pt-BR');
        const fmt = n => (typeof n === 'number' ? n.toLocaleString('pt-BR') : '—');

        linha.innerHTML = `
          <img class="chegou_foto" src="${item.imagem ?? ''}" alt="" loading="lazy">
          <div class="chegou_info">
            <p class="chegou_nome">${item.nome ?? 'Sem nome'}</p>
            <p class="chegou_detalhe">${!isNaN(preco)
              ? preco.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
              : '—'} • PLU ${item.sku ?? '—'}</p>
            <p class="chegou_qtd">📦 Chegou ${fmt(item.chegou)} un. • ${data} • ${nomeDaLoja}</p>
            <p class="chegou_comparacao">tinha ${fmt(item.quantidade_anterior)} → ficou ${fmt(item.quantidade_nova)}</p>
          </div>
        `;

        listaDiv.appendChild(linha);

      }

    }

    ativarAccordionChegou(container);

  } catch (err) {
    console.error('❌ Erro ao carregar chegadas:', err);
    container.innerHTML = '<p class="chegou_aviso">Erro ao carregar dados.</p>';
  }

}


function ativarAccordionChegou(container) {

  container.querySelectorAll('.chegou_marca').forEach(titulo => {

    titulo.onclick = () => {

      const alvo = document.getElementById(titulo.dataset.target);

      if (!alvo) return;

      const aberta = alvo.classList.toggle('chegou_aberta');
      alvo.classList.toggle('chegou_fechada', !aberta);

      const seta = titulo.querySelector('.chegou_seta');
      if (seta) seta.textContent = aberta ? '▾' : '▸';

    };

  });

}
