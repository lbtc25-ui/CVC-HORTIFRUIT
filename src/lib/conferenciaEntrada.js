/**
 * Conferência dos itens de uma nota de entrada (NF-e de terceiro recebida
 * pela SEFAZ): para cada item do XML do fornecedor, o que ele é para a
 * distribuidora na escrituração —
 *
 *   produtoProprioId  o produto do nosso cadastro (código, descrição e NCM
 *                     que vão no 0200 do SPED / 75 do Sintegra). Vazio = fica
 *                     o código do fornecedor (prefixado com o CNPJ dele);
 *   cfopEntrada       o CFOP de entrada (1xxx/2xxx/3xxx);
 *   cstEntrada        origem + CST do ICMS, 3 dígitos (ex.: 040);
 *   quantidadeEntrada a quantidade na unidade do NOSSO produto (o fornecedor
 *   unidadeEntrada    fatura em caixa, nós vendemos em quilo: 10 CX → 200 KG).
 *                     Sem isso o mesmo código sai em CX na entrada e em KG na
 *                     venda, e o SPED acusa unidade diferente da do 0200.
 *                     `quantidade` e `unidade` do XML ficam como vieram.
 *
 * Os campos ficam no próprio item, dentro de `notas_entrada.itens` (jsonb),
 * junto com o que veio do XML; `conferidoEm` marca a conferência confirmada. O nome não é `produtoId` de propósito: lá, em
 * itens de origem "app", `produtoId` vem com `qty` na unidade de venda
 * (lib/notas.js) — misturar quebraria a conta das devoluções.
 */

const soDigitos = (v) => String(v ?? "").replace(/\D/g, "");
const semAcento = (t) => String(t || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();

/** "1.234,5" ou 1234.5 → número (0 se não for). */
export const paraNumero = (v) => {
  if (typeof v === "number") return Number.isFinite(v) ? v : 0;
  const t = String(v ?? "").trim();
  const n = Number(t.includes(",") ? t.replace(/\./g, "").replace(",", ".") : t);
  return Number.isFinite(n) ? n : 0;
};

const arred = (n, casas = 4) => Number(n.toFixed(casas));

// ─── Conversão de unidade ───────────────────────────────────────────────────

const GRUPOS_UNIDADE = [
  ["KG", /^(KG|KGS|KILO|KILOS|QUILO|QUILOS|K)$/],
  ["UN", /^(UN|UND|UNID|UNIDADE|UNI|PC|PCA|PECA)$/],
  ["CX", /^(CX|CXA|CXS|CAIXA|CAIXAS)$/],
  ["SC", /^(SC|SCO|SACO|SACOS|SACA|SCA)$/],
  ["T", /^(T|TON|TONELADA)$/],
  ["G", /^(G|GR|GRAMA|GRAMAS)$/],
];

/** A unidade "de verdade" por trás da sigla do fornecedor (CXA, Caixa → CX). */
export function grupoDaUnidade(unidade) {
  const u = semAcento(unidade).toUpperCase().replace(/[^A-Z]/g, "");
  return GRUPOS_UNIDADE.find(([, re]) => re.test(u))?.[0] ?? u;
}

/**
 * A unidade em que o produto do cadastro é escriturado — a mesma que sai na
 * nota de venda (unidadeDaNota, em lib/spedy.js): KG no agranel, a unidade
 * fiscal do cadastro (SC, UN…) no saco.
 */
export function unidadeDoProduto(produto) {
  if (!produto) return "";
  if ((produto.unidadeVenda ?? "kg") === "kg") return "KG";
  return String(produto.unidadeOmie || "UN").trim().toUpperCase();
}

/** Quilos de uma unidade do fornecedor, pelo que está escrito na descrição ("CX 20KG", "SC 2,5 KG"). */
function kgNaDescricao(descricao) {
  const m = String(descricao || "").match(/(\d+(?:[.,]\d+)?)\s*(KG|KILO|QUILO)S?\b/i);
  const kg = m ? Number(m[1].replace(",", ".")) : 0;
  return kg > 0 ? kg : 0;
}

/**
 * Quantas unidades do nosso produto cabem em uma unidade do fornecedor
 * (CX → KG: os quilos da caixa). 0 = não dá para sugerir, o usuário digita.
 *  1. a mesma conversão já feita em outra nota do fornecedor (mesmo código e produto);
 *  2. o peso escrito na descrição do fornecedor;
 *  3. o cadastro: kg por caixa, kg do saco, peso médio da unidade, sacos por caixa.
 */
export function fatorDeConversao(item, produto, { emitenteCnpj = "", notasEntrada = [] } = {}) {
  const destino = unidadeDoProduto(produto);
  if (!destino) return 0;
  const de = grupoDaUnidade(item.unidade);
  const para = grupoDaUnidade(destino);
  if (de === para) return 1;

  const cnpj = soDigitos(emitenteCnpj);
  if (cnpj && item.codigo) {
    const notas = [...notasEntrada].sort((a, b) => String(b.emitidaEm || "").localeCompare(String(a.emitidaEm || "")));
    for (const n of notas) {
      if (soDigitos(n.emitenteCnpj) !== cnpj) continue;
      const igual = (n.itens ?? []).find((i) => i.codigo === item.codigo && i.produtoProprioId === produto.id
        && grupoDaUnidade(i.unidade) === de && grupoDaUnidade(i.unidadeEntrada) === para
        && paraNumero(i.quantidade) > 0 && paraNumero(i.quantidadeEntrada) > 0);
      if (igual) return paraNumero(igual.quantidadeEntrada) / paraNumero(igual.quantidade);
    }
  }

  const kgSaco = Number(produto.kgPorUnidade) || 0;
  if (para === "KG") {
    if (de === "T") return 1000;
    if (de === "G") return 0.001;
    const escrito = kgNaDescricao(item.descricao);
    if (escrito) return escrito;
    if (de === "CX") return Number(produto.kgPorCaixa) || 0;
    if (de === "UN") return Number(produto.pesoMedioUnidade) || 0;
    return 0;
  }
  // Produto vendido em saco (a unidade fiscal é a do saco, qualquer que seja a sigla).
  if (produto.unidadeVenda === "saco") {
    if (de === "KG") return kgSaco > 0 ? 1 / kgSaco : 0;
    if (de === "T") return kgSaco > 0 ? 1000 / kgSaco : 0;
    if (de === "CX") {
      if (Number(produto.sacosPorCaixa) > 0) return Number(produto.sacosPorCaixa);
      const kgCaixa = kgNaDescricao(item.descricao) || Number(produto.kgPorCaixa) || 0;
      return kgSaco > 0 && kgCaixa > 0 ? kgCaixa / kgSaco : 0;
    }
  }
  return 0;
}

/** Sigla de unidade como vai no arquivo: maiúscula, sem espaço, até 6 caracteres (limite do SPED). */
export const unidadeLimpa = (u) => String(u ?? "").toUpperCase().replace(/\s/g, "").slice(0, 6);

/** Entra como o fornecedor mandou: mesma quantidade, mesma unidade. */
export const manterDoFornecedor = (item) => ({ quantidadeEntrada: paraNumero(item.quantidade), unidadeEntrada: unidadeLimpa(item.unidade) });

/** O mesmo item (fornecedor, código, produto e unidade) já convertido em outra nota, a mais recente. */
function escolhaAnterior(item, produto, { emitenteCnpj = "", notasEntrada = [] } = {}) {
  const cnpj = soDigitos(emitenteCnpj);
  if (!cnpj || !item.codigo) return null;
  const notas = [...notasEntrada].sort((a, b) => String(b.emitidaEm || "").localeCompare(String(a.emitidaEm || "")));
  for (const n of notas) {
    if (soDigitos(n.emitenteCnpj) !== cnpj) continue;
    const igual = (n.itens ?? []).find((i) => i.codigo === item.codigo && i.produtoProprioId === produto.id
      && unidadeLimpa(i.unidade) === unidadeLimpa(item.unidade) && i.unidadeEntrada
      && paraNumero(i.quantidade) > 0 && paraNumero(i.quantidadeEntrada) > 0);
    if (igual) return igual;
  }
  return null;
}

/**
 * A quantidade e a unidade com que o item entra na escrituração. Sem produto
 * do cadastro não há o que converter: vale o que veio do fornecedor.
 * `quantidadeEntrada` vazia = precisa ser digitada.
 */
export function sugerirConversao(item, produto, contexto) {
  if (!produto) return manterDoFornecedor(item);
  // O que foi escolhido na última nota do mesmo fornecedor para este item —
  // inclusive ter mantido a unidade dele (o abacaxi que entra em UN mesmo).
  const antes = escolhaAnterior(item, produto, contexto);
  if (antes) {
    return {
      quantidadeEntrada: arred(paraNumero(item.quantidade) * (paraNumero(antes.quantidadeEntrada) / paraNumero(antes.quantidade))),
      unidadeEntrada: unidadeLimpa(antes.unidadeEntrada),
    };
  }
  const fator = fatorDeConversao(item, produto, contexto);
  return {
    quantidadeEntrada: fator > 0 ? arred(paraNumero(item.quantidade) * fator) : "",
    unidadeEntrada: unidadeDoProduto(produto),
  };
}

/** O item precisa de conversão: tem produto do cadastro e a unidade do fornecedor é outra. */
export const precisaConverter = (item, produto) =>
  !!produto && grupoDaUnidade(item.unidade) !== grupoDaUnidade(unidadeDoProduto(produto));

const PREFIXO = { 5: "1", 6: "2", 7: "3" };

/**
 * CFOP de entrada sugerido para o CFOP que o emitente usou.
 *  - compra: a distribuidora revende, então a venda do fornecedor (5101,
 *    5102, produtor rural…) entra como compra para comercialização (1102),
 *    e a venda com ST (5401/5403/5405) como 1403;
 *  - demais (devolução de cliente, outra): troca só o primeiro dígito
 *    (5202 → 1202, 5910 → 1910).
 */
export function sugerirCfopEntrada(cfopEmitente, tipo = "compra") {
  const c = soDigitos(cfopEmitente);
  if (c.length !== 4) return c;
  const p = PREFIXO[c[0]];
  if (!p) return c; // já é de entrada (nota de entrada emitida pelo próprio fornecedor)
  if (tipo === "compra") {
    if (/^.10[1-6]$|^.1(19|20|22)$/.test(c)) return `${p}102`;
    if (/^.40[1-5]$/.test(c)) return `${p}403`;
  }
  return `${p}${c.slice(1)}`;
}

/** CFOP de entrada válido: 4 dígitos começando por 1, 2 ou 3. */
export const cfopEntradaValido = (c) => /^[123]\d{3}$/.test(soDigitos(c));

/** Origem + CST com 3 dígitos; o CSOSN de fornecedor do Simples vira CST (500 → 60, os demais → 90). */
export function cstDoXml(item) {
  const origem = String(item.origem ?? "0") || "0";
  const csosn = soDigitos(item.csosn);
  if (csosn) return `${origem}${csosn === "500" ? "60" : "90"}`;
  const cst = soDigitos(item.cst);
  return cst ? `${origem}${cst.padStart(2, "0")}` : "";
}

export const cstValido = (c) => /^[0-8]\d{2}$/.test(soDigitos(c));

/**
 * O produto do cadastro para um item do fornecedor:
 *  1. o mesmo item (CNPJ + código do fornecedor) já conferido em outra nota;
 *  2. o nome do produto (ou da fruta) dentro da descrição do fornecedor.
 */
export function sugerirProduto(item, { produtos = [], emitenteCnpj = "", notasEntrada = [] }) {
  const cnpj = soDigitos(emitenteCnpj);
  if (cnpj && item.codigo) {
    for (const n of notasEntrada) {
      if (soDigitos(n.emitenteCnpj) !== cnpj) continue;
      const igual = (n.itens ?? []).find((i) => i.produtoProprioId && i.codigo === item.codigo);
      if (igual && produtos.some((p) => p.id === igual.produtoProprioId)) return igual.produtoProprioId;
    }
  }
  const desc = semAcento(item.descricao);
  if (!desc) return "";
  const porNome = [...produtos]
    .filter((p) => p.nome && desc.includes(semAcento(p.nome)))
    .sort((a, b) => b.nome.length - a.nome.length)[0];
  if (porNome) return porNome.id;
  const porFruta = produtos.filter((p) => p.fruta && desc.includes(semAcento(p.fruta)));
  return porFruta.length === 1 ? porFruta[0].id : "";
}

/**
 * Os itens do XML com a conferência sugerida. `anteriores`: a conferência
 * já salva (ao reabrir), que vale sobre a sugestão.
 */
export function montarConferencia(itensXml, { tipo, produtos, emitenteCnpj, notasEntrada, anteriores = [] }) {
  const porId = new Map((produtos ?? []).map((p) => [p.id, p]));
  return itensXml.map((item, k) => {
    const numero = Number(item.numero) || k + 1;
    const antes = anteriores.find((a) => (Number(a.numero) || 0) === numero && a.codigo === item.codigo)
      ?? (anteriores[k]?.codigo === item.codigo ? anteriores[k] : null);
    const produtoProprioId = antes?.produtoProprioId ?? sugerirProduto(item, { produtos, emitenteCnpj, notasEntrada });
    const produto = porId.get(produtoProprioId);
    // A quantidade e a unidade já salvas são escolha de quem conferiu: valem.
    const salva = paraNumero(antes?.quantidadeEntrada) > 0 && !!antes.unidadeEntrada;
    return {
      ...item,
      numero,
      produtoProprioId,
      ...(salva
        ? { quantidadeEntrada: paraNumero(antes.quantidadeEntrada), unidadeEntrada: antes.unidadeEntrada, qtdManual: true }
        : sugerirConversao(item, produto, { emitenteCnpj, notasEntrada })),
      cfopEntrada: antes?.cfopEntrada || sugerirCfopEntrada(item.cfop, tipo),
      cstEntrada: antes?.cstEntrada || cstDoXml(item),
      ...(antes?.avariada ? { avariada: true } : {}),
    };
  });
}

/** Problemas que impedem confirmar a conferência, por item (índice → mensagens). */
export function problemasDaConferencia(itens, produtos = []) {
  const porId = new Map(produtos.map((p) => [p.id, p]));
  return itens.map((i) => {
    const erros = [];
    if (!cfopEntradaValido(i.cfopEntrada)) erros.push("CFOP de entrada precisa ter 4 números e começar com 1, 2 ou 3");
    if (i.cstEntrada && !cstValido(i.cstEntrada)) erros.push("CST precisa de 3 números (origem + CST, ex.: 040)");
    const p = i.produtoProprioId ? porId.get(i.produtoProprioId) : null;
    if (i.produtoProprioId && !p) erros.push("produto não existe mais no cadastro");
    if (p && !unidadeLimpa(i.unidadeEntrada)) erros.push("informe a unidade de entrada (KG, UN, CX…)");
    if (p && !(paraNumero(i.quantidadeEntrada) > 0)) {
      erros.push(`informe a quantidade em ${unidadeLimpa(i.unidadeEntrada) || unidadeDoProduto(p)}: o fornecedor faturou em ${i.unidade || "outra unidade"} e o produto é vendido em ${unidadeDoProduto(p)}`);
    }
    return erros;
  });
}

/** Avisos (não bloqueiam): NCM diferente do cadastro, item sem produto. */
export function avisosDaConferencia(itens, produtos = []) {
  const porId = new Map(produtos.map((p) => [p.id, p]));
  return itens.map((i) => {
    const avisos = [];
    const p = i.produtoProprioId ? porId.get(i.produtoProprioId) : null;
    if (!i.produtoProprioId) avisos.push("sem produto do cadastro: vai com o código do fornecedor");
    if (p && soDigitos(p.ncm) && soDigitos(i.ncm) && soDigitos(p.ncm) !== soDigitos(i.ncm)) {
      avisos.push(`NCM do fornecedor (${i.ncm}) diferente do cadastro (${p.ncm})`);
    }
    if (p && !String(p.codigo || "").trim()) avisos.push("o produto não tem código no cadastro: vai o do fornecedor");
    return avisos;
  });
}

/**
 * A conferência foi confirmada? Fica marcada em cada item (`conferidoEm`),
 * dentro do jsonb `itens` — assim não precisa de coluna nova no banco.
 */
export const entradaConferida = (entrada) =>
  (entrada?.itens?.length ?? 0) > 0 && entrada.itens.every((i) => i.conferidoEm);

/** Quando a conferência foi confirmada (a do item mais recente). */
export const conferidaEm = (entrada) =>
  entradaConferida(entrada) ? entrada.itens.map((i) => i.conferidoEm).sort().at(-1) : null;

/** Os itens prontos para gravar: sem os campos de tela, marcados como conferidos se `confirmar`. */
export function itensParaGravar(itens, { confirmar, quando = new Date().toISOString() }) {
  // eslint-disable-next-line no-unused-vars
  return itens.map(({ cfopManual, qtdManual, conferidoEm, quantidadeEntrada, unidadeEntrada, ...i }) => ({
    ...i,
    ...(paraNumero(quantidadeEntrada) > 0 ? { quantidadeEntrada: paraNumero(quantidadeEntrada), unidadeEntrada: unidadeLimpa(unidadeEntrada || i.unidade) } : {}),
    cfopEntrada: soDigitos(i.cfopEntrada),
    cstEntrada: soDigitos(i.cstEntrada),
    ...(confirmar ? { conferidoEm: quando } : {}),
  }));
}

/**
 * Nota já conferida (antes de existir a conversão) com item em unidade
 * diferente da do produto e sem a quantidade convertida: precisa ser revista.
 */
export function faltaConverter(entrada, produtos = []) {
  if (!entradaConferida(entrada)) return false;
  const porId = new Map(produtos.map((p) => [p.id, p]));
  return entrada.itens.some((i) => {
    const p = i.produtoProprioId ? porId.get(i.produtoProprioId) : null;
    return p && String(p.codigo || "").trim() && precisaConverter(i, p) && !(paraNumero(i.quantidadeEntrada) > 0);
  });
}

/**
 * Ajustes que a escrituração (lib/sped/escrituracao.js) aplica por item da
 * nota: { numero, cfop, cst, codigo?, descricao?, ncm?, quantidade?, unidade? }.
 * A quantidade convertida só vai junto com o código do nosso produto.
 */
export function ajustesDaEntrada(entrada, produtos = []) {
  if (!entradaConferida(entrada)) return null;
  const porId = new Map(produtos.map((p) => [p.id, p]));
  return (entrada.itens ?? []).map((i, k) => {
    const p = i.produtoProprioId ? porId.get(i.produtoProprioId) : null;
    const codigo = String(p?.codigo || "").trim();
    return {
      numero: Number(i.numero) || k + 1,
      cfop: soDigitos(i.cfopEntrada),
      cst: soDigitos(i.cstEntrada),
      ...(codigo ? { codigo, descricao: p.nome, ncm: soDigitos(p.ncm) || soDigitos(i.ncm) } : {}),
      ...(codigo && paraNumero(i.quantidadeEntrada) > 0 && i.unidadeEntrada
        ? { quantidade: paraNumero(i.quantidadeEntrada), unidade: unidadeLimpa(i.unidadeEntrada) } : {}),
    };
  });
}
