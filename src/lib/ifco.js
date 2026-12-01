/**
 * Caixas IFCO: o cliente (rede ou loja) diz no cadastro se usa IFCO e quanto
 * custa cada caixa; o pedido diz se foi em IFCO e quantas caixas. O custo
 * (caixas × custo por caixa) abate do que se espera receber do pedido — e
 * entra no Fechamento CDs de segunda (lib/fechamentoCds.js).
 *
 * O custo fica guardado no cadastro como uma taxa { tipo: "ifco", modo:
 * "por_caixa" } (ver taxas.js) — a mesma que o Painel e o Financeiro já tiram
 * do resultado.
 */
import { taxasDaLoja } from "./taxas.js";

/** A entrada de IFCO de uma lista de taxas do cadastro (rede ou loja), ou null. */
export const taxaIfcoDoCadastro = (taxas) => (Array.isArray(taxas) ? taxas : []).find((t) => t?.tipo === "ifco") ?? null;

/**
 * A lista de taxas com o IFCO trocado: `usa` true grava o custo por caixa,
 * false grava 0 (desliga o da rede numa loja), null tira a entrada (a loja
 * segue a rede).
 */
export function comIfco(taxas, usa, custo) {
  const outras = (Array.isArray(taxas) ? taxas : []).filter((t) => t?.tipo !== "ifco");
  if (usa === null) return outras;
  return [...outras, { tipo: "ifco", modo: "por_caixa", valor: usa ? custo : 0 }];
}

/** Custo de uma caixa IFCO para a loja — rede com a loja por cima. 0 = não usa IFCO. */
export function custoIfcoPorCaixa(rede, loja) {
  return taxasDaLoja(rede, loja)
    .filter((t) => t.modo === "por_caixa")
    .reduce((s, t) => s + t.valor, 0);
}

/** Custo por caixa do cliente de um pedido. */
export function custoIfcoDaLojaId(dados, lojaId) {
  const loja = dados.lojas.find((l) => l.id === lojaId);
  return custoIfcoPorCaixa(dados.redes.find((r) => r.id === loja?.redeId), loja);
}
