/**
 * Calculadora de margem: dado o custo do quilo e a margem de lucro desejada,
 * qual tem que ser o preço do quilo.
 *
 * A margem é sobre o PREÇO DE VENDA — a mesma régua do Painel (resultado ÷
 * receita). Querer 20% de margem é ficar com R$ 0,20 de cada R$ 1,00 vendido,
 * então o preço sai do custo dividido pelo que sobra:
 *
 *   preço = (mercadoria + operação) ÷ (1 − margem − taxas)
 *
 * Taxas (CD, IFCO, impostos sobre a venda…) são percentuais do preço, por
 * isso entram no divisor e não somadas ao custo. Não é markup: 20% de margem
 * pede 25% em cima do custo.
 */

const numero = (v) => {
  const n = typeof v === "string" ? Number(v.replace(",", ".")) : Number(v);
  return Number.isFinite(n) ? n : 0;
};

/**
 * O preço do quilo para chegar na margem. `null` quando não tem conta:
 * margem + taxas de 100% ou mais (nenhum preço chega lá).
 */
export function precoParaMargem({ custoMercadoriaKg = 0, custoOperacionalKg = 0, margemPct = 0, taxasPct = 0 }) {
  const custoKg = Math.max(0, numero(custoMercadoriaKg)) + Math.max(0, numero(custoOperacionalKg));
  const margem = numero(margemPct) / 100;
  const taxas = Math.max(0, numero(taxasPct)) / 100;
  const sobra = 1 - margem - taxas;
  if (sobra <= 0) return null;
  const precoKg = custoKg / sobra;
  return {
    custoKg,
    precoKg,
    taxasKg: precoKg * taxas,
    lucroKg: precoKg * margem,
    // Quanto o preço fica acima do custo, para quem pensa em "pôr X% em cima".
    markupPct: custoKg > 0 ? (precoKg / custoKg - 1) * 100 : null,
  };
}

/** A margem que um preço do quilo dá com estes custos — para comparar com o preço de hoje. */
export function margemDoPreco({ precoKg, custoMercadoriaKg = 0, custoOperacionalKg = 0, taxasPct = 0 }) {
  const preco = numero(precoKg);
  if (preco <= 0) return null;
  const custoKg = Math.max(0, numero(custoMercadoriaKg)) + Math.max(0, numero(custoOperacionalKg));
  const taxasKg = preco * (Math.max(0, numero(taxasPct)) / 100);
  return ((preco - custoKg - taxasKg) / preco) * 100;
}
