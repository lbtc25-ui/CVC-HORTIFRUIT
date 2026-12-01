/**
 * Insumos de produção (redinha, grampo, etiquetas): o saldo é a ÚLTIMA
 * CONTAGEM física de cada item MENOS o que as vendas gastaram depois dela.
 *
 * Cada saco vendido leva uma etiqueta do seu peso, dois grampos e um pedaço
 * de redinha. Assim o saldo anda sozinho entre uma contagem e outra, e a
 * contagem da semana só corrige a diferença (quebra, etiqueta perdida…).
 *
 * Unidades de compra (migracao-45): redinha em rolo de 1.000 m — 1 m faz 3
 * sacos de 2,5 kg; grampo e etiqueta em milheiro. A redinha dos sacos
 * maiores vai na proporção do peso: o saco de 5 kg gasta o dobro do de
 * 2,5 kg. Item ainda gravado como "unidade" (antes da migracao-45) cai na
 * unidade certa pelo nome.
 *
 * Que vendas contam: as não canceladas (bonificação também — o saco sai do
 * depósito igual), de produto vendido em SACO da Carvalho Cruz (a revenda da
 * CVC não é embalada aqui), com data DEPOIS da data da contagem. A venda do
 * próprio dia da contagem já estava embalada quando se contou.
 *
 * Uso médio por mês: o mesmo consumo, somado mês a mês pelas vendas, na
 * média dos últimos meses fechados (MESES_NA_MEDIA) — e, com o saldo, para
 * quantos meses o estoque ainda dá.
 */

export const METROS_POR_ROLO = 1000;
export const SACOS_2_5KG_POR_METRO = 3;
export const GRAMPOS_POR_SACO = 2;
const KG_POR_METRO = 2.5 * SACOS_2_5KG_POR_METRO;

export function unidadeDoInsumo(item) {
  if (item.unidade && item.unidade !== "unidade") return item.unidade;
  if (item.nome === "Redinha") return "rolo (1.000 m)";
  if (item.nome === "Grampo" || item.nome.startsWith("Etiqueta")) return "milheiro";
  return item.unidade || "unidade";
}

/** Peso da etiqueta pelo nome: "Etiqueta 2,5 kg" → 2.5. Null se não for etiqueta de peso. */
export function pesoDaEtiqueta(nome) {
  const m = /^Etiqueta\s+(\d+(?:[.,]\d+)?)\s*kg/i.exec(String(nome ?? "").trim());
  return m ? Number(m[1].replace(",", ".")) : null;
}

const mesmoPeso = (a, b) => Math.abs(a - b) < 1e-6;

/**
 * Cada saco vendido (venda não cancelada, produto em saco da Carvalho Cruz),
 * com a data da venda: chama `porSaco(data, kgPorSaco, sacos)` por item.
 */
function percorrerSacosVendidos(dados, porSaco) {
  const produtoPorId = new Map((dados.produtos ?? []).map((p) => [p.id, p]));
  for (const v of dados.vendas ?? []) {
    if (v.status === "cancelado" || !v.data) continue;
    for (const item of v.itens ?? []) {
      if (item.unidade === "un") continue;
      const produto = produtoPorId.get(item.produtoId);
      if (!produto || produto.unidadeVenda !== "saco") continue;
      if (produto.empresa === "cvc") continue;
      const sacos = Number(item.qty) || 0;
      if (sacos <= 0) continue;
      const kg = Number(item.kgPorUnidade) || Number(produto.kgPorUnidade) || 0;
      if (kg <= 0) continue;
      porSaco(v.data, kg, sacos);
    }
  }
}

/** Soma sacos num Map por peso: chave → { kgPorSaco, sacos }. */
function somarPorPeso(porPeso, kg, sacos) {
  const chave = String(Math.round(kg * 1000));
  const linha = porPeso.get(chave) ?? { kgPorSaco: kg, sacos: 0 };
  linha.sacos += sacos;
  porPeso.set(chave, linha);
}

/**
 * Sacos que saíram nas vendas com data depois de `desde` (YYYY-MM-DD,
 * exclusivo). Lista de { kgPorSaco, sacos } — um por peso.
 */
export function sacosVendidosDesde(dados, desde) {
  const porPeso = new Map();
  percorrerSacosVendidos(dados, (data, kg, sacos) => {
    if (desde && data <= desde) return;
    somarPorPeso(porPeso, kg, sacos);
  });
  return [...porPeso.values()];
}

/** Sacos vendidos por mês: Map "YYYY-MM" → lista de { kgPorSaco, sacos }. */
export function sacosVendidosPorMes(dados) {
  const porMes = new Map();
  percorrerSacosVendidos(dados, (data, kg, sacos) => {
    const mes = data.slice(0, 7);
    if (!porMes.has(mes)) porMes.set(mes, new Map());
    somarPorPeso(porMes.get(mes), kg, sacos);
  });
  return new Map([...porMes].map(([mes, porPeso]) => [mes, [...porPeso.values()]]));
}

/**
 * Quanto do insumo as vendas desde a contagem gastaram, na unidade dele, e
 * quantos sacos isso foi. Item que não se gasta por saco (cadastrado à mão,
 * com outro nome) não tem consumo: o saldo fica sendo a contagem.
 */
export function consumoDoInsumo(item, unidade, sacosPorPeso) {
  const milheiro = unidade === "milheiro";
  const rolo = unidade.startsWith("rolo");
  let sacos = 0;
  let quantidade;

  const peso = pesoDaEtiqueta(item.nome);
  if (peso !== null) {
    for (const s of sacosPorPeso) if (mesmoPeso(s.kgPorSaco, peso)) sacos += s.sacos;
    quantidade = milheiro ? sacos / 1000 : sacos;
  } else if (item.nome === "Grampo") {
    for (const s of sacosPorPeso) sacos += s.sacos;
    const grampos = sacos * GRAMPOS_POR_SACO;
    quantidade = milheiro ? grampos / 1000 : grampos;
  } else if (item.nome === "Redinha") {
    let metros = 0;
    for (const s of sacosPorPeso) {
      sacos += s.sacos;
      metros += (s.sacos * s.kgPorSaco) / KG_POR_METRO;
    }
    quantidade = rolo ? metros / METROS_POR_ROLO : metros;
  } else {
    return { sacos: 0, quantidade: 0 };
  }
  return { sacos, quantidade };
}

/** Quanto a quantidade rende: rolos → sacos de 2,5 kg, milheiros → unidades. */
export function rendimentoDoInsumo(unidade, quantidade, nome) {
  if (quantidade === null || quantidade === undefined || quantidade === "" || !Number.isFinite(Number(quantidade))) return null;
  const q = Number(quantidade);
  if (nome === "Grampo" && unidade === "milheiro") {
    const grampos = Math.round(q * 1000);
    return `= ${grampos.toLocaleString("pt-BR")} grampos ≈ ${Math.floor(grampos / GRAMPOS_POR_SACO).toLocaleString("pt-BR")} sacos`;
  }
  if (unidade.startsWith("rolo")) {
    return `≈ ${Math.round(q * METROS_POR_ROLO * SACOS_2_5KG_POR_METRO).toLocaleString("pt-BR")} sacos de 2,5 kg`;
  }
  if (unidade === "milheiro") return `= ${Math.round(q * 1000).toLocaleString("pt-BR")} unidades`;
  return null;
}

/** Quantos meses fechados entram na média de uso. */
export const MESES_NA_MEDIA = 3;

const mesISO = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;

/**
 * Os meses fechados que entram na média: os MESES_NA_MEDIA anteriores ao mês
 * de `hoje`, sem os que vêm antes da primeira venda de saco — o mês em que o
 * app ainda não era usado não pode puxar a média para baixo.
 */
export function mesesDaMedia(porMes, hoje = new Date()) {
  const primeiro = [...porMes.keys()].sort()[0];
  if (!primeiro) return [];
  const meses = [];
  for (let i = MESES_NA_MEDIA; i >= 1; i--) {
    const mes = mesISO(new Date(hoje.getFullYear(), hoje.getMonth() - i, 1));
    if (mes >= primeiro) meses.push(mes);
  }
  return meses;
}

/**
 * Uso médio por mês do insumo, na unidade dele, e em sacos — pelas vendas
 * dos últimos meses fechados (o mês corrente, pela metade, fica fora). Null
 * se ainda não há mês fechado com venda.
 */
export function mediaMensalDoInsumo(item, unidade, porMes, meses) {
  if (meses.length === 0) return null;
  let quantidade = 0;
  let sacos = 0;
  for (const mes of meses) {
    const c = consumoDoInsumo(item, unidade, porMes.get(mes) ?? []);
    quantidade += c.quantidade;
    sacos += c.sacos;
  }
  return { quantidade: quantidade / meses.length, sacos: sacos / meses.length, meses: meses.length };
}

/** Arredonda para não mostrar 0,30000000000000004 milheiro. */
const arredondar = (n) => Math.round(n * 10000) / 10000;

/**
 * Saldo de cada insumo ativo: última contagem − consumo das vendas depois
 * dela. Item nunca contado fica sem saldo (null), não em zero: zero é
 * "contou e não tem nenhum", diferente de "ninguém foi lá ver ainda". O
 * saldo não fica negativo — se as vendas passaram da contagem, é zero (e a
 * contagem nova acerta).
 */
export function saldoDosInsumos(dados, hoje = new Date()) {
  const itens = [...(dados.insumos_itens ?? [])]
    .filter((i) => i.ativo !== false)
    .sort((a, b) => (a.ordem ?? 0) - (b.ordem ?? 0) || a.nome.localeCompare(b.nome, "pt-BR"));

  const ultimaPorItem = new Map();
  for (const c of dados.contagens_insumos ?? []) {
    const atual = ultimaPorItem.get(c.item);
    if (!atual || c.data > atual.data || (c.data === atual.data && c.criadoEm > atual.criadoEm)) {
      ultimaPorItem.set(c.item, c);
    }
  }

  const sacosCache = new Map();
  const sacosDesde = (data) => {
    if (!sacosCache.has(data)) sacosCache.set(data, sacosVendidosDesde(dados, data));
    return sacosCache.get(data);
  };

  const porMes = sacosVendidosPorMes(dados);
  const meses = mesesDaMedia(porMes, hoje);

  return itens.map((item) => {
    const unidade = unidadeDoInsumo(item);
    const media = mediaMensalDoInsumo(item, unidade, porMes, meses);
    const ultima = ultimaPorItem.get(item.nome) ?? null;
    if (!ultima) {
      return { ...item, unidade, quantidade: null, contado: null, consumo: 0, sacosVendidos: 0, dataContagem: null, abaixoDoMinimo: false, mediaMensal: media, mesesDeEstoque: null };
    }
    const contado = Number(ultima.quantidade) || 0;
    const { sacos, quantidade: consumo } = consumoDoInsumo(item, unidade, sacosDesde(ultima.data));
    const quantidade = arredondar(Math.max(0, contado - consumo));
    return {
      ...item,
      unidade,
      quantidade,
      contado,
      consumo: arredondar(consumo),
      sacosVendidos: sacos,
      dataContagem: ultima.data,
      abaixoDoMinimo: item.estoqueMinimo > 0 && quantidade < item.estoqueMinimo,
      mediaMensal: media,
      // Para quantos meses o saldo dá, no ritmo da média.
      mesesDeEstoque: media && media.quantidade > 0 ? quantidade / media.quantidade : null,
    };
  });
}
