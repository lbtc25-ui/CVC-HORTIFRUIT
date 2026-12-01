/** Chave do item no pedido: o mesmo produto pode entrar vendido, bonificado, por kg e por unidade. */
export const chaveDoItem = (i) => `${i.produtoId}-${i.natureza}-${i.unidade === "un" ? "un" : "kg"}`;

/**
 * "sacos", "unid." ou "kg" — como a quantidade é contada na hora de vender.
 * `unidade` é a do item: um produto de agranel pode sair contado por unidade
 * para alguns clientes (laranja por unidade em vez de por quilo).
 */
export const rotuloUnidade = (produto, qty = 2, unidade) => {
  if (unidade === "un") return "unid.";
  return produto?.unidadeVenda === "saco" ? (qty === 1 ? "saco" : "sacos") : "kg";
};
