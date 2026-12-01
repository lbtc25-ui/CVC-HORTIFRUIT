import test from "node:test";
import assert from "node:assert/strict";
import { comIfco, custoIfcoPorCaixa } from "./ifco.js";
import { fechamentoDaSemana, fechamentoSemConferir, segundaDaSemana, semanaParaFechar } from "./fechamentoCds.js";

const dados = {
  redes: [
    { id: "r1", fechamentoSemanal: true, taxas: [{ tipo: "ifco", modo: "por_caixa", valor: 3.5 }] },
    { id: "r2", taxas: [] },
  ],
  lojas: [
    { id: "l1", redeId: "r1", taxas: [] },
    { id: "l2", redeId: "r1", taxas: [{ tipo: "ifco", modo: "por_caixa", valor: 0 }] },
    { id: "l3", redeId: "r2", taxas: [] },
  ],
  vendas: [
    { id: "a", numero: 1, lojaId: "l1", data: "2026-10-06", total: 1000, caixasIfco: 40, veiculoId: "v1", viagemRota: 1, rotaData: "2026-10-06", recebidoFechamento: 820 },
    { id: "b", numero: 2, lojaId: "l1", data: "2026-10-06", total: 500, caixasIfco: 20, veiculoId: "v1", viagemRota: 1, rotaData: "2026-10-06", recebidoFechamento: null },
    // Rede de fechamento semanal sem IFCO: entra, com IFCO zero.
    { id: "c", numero: 3, lojaId: "l1", data: "2026-10-08", total: 300, caixasIfco: 0 },
    { id: "d", numero: 4, lojaId: "l1", data: "2026-10-09", total: 200, caixasIfco: 5, status: "cancelado" },
    // Outra rede, sem IFCO: fica de fora.
    { id: "e", numero: 5, lojaId: "l3", data: "2026-10-08", total: 900, caixasIfco: 0 },
  ],
};

test("semana: segunda da semana e a semana que fecha na segunda", () => {
  assert.equal(segundaDaSemana("2026-10-15"), "2026-10-12");
  assert.equal(segundaDaSemana("2026-10-12"), "2026-10-12");
  assert.equal(segundaDaSemana("2026-10-18"), "2026-10-12");
  assert.equal(semanaParaFechar("2026-10-13"), "2026-10-05");
});

test("custo por caixa IFCO: rede vale para as lojas; loja com 0 desliga", () => {
  assert.equal(custoIfcoPorCaixa(dados.redes[0], dados.lojas[0]), 3.5);
  assert.equal(custoIfcoPorCaixa(dados.redes[0], dados.lojas[1]), 0);
});

test("comIfco troca, desliga ou tira a entrada de IFCO", () => {
  const base = [{ tipo: "cd", modo: "percentual", valor: 2 }, { tipo: "ifco", modo: "por_pedido", valor: 9 }];
  assert.deepEqual(comIfco(base, true, 4).at(-1), { tipo: "ifco", modo: "por_caixa", valor: 4 });
  assert.equal(comIfco(base, false, 4).at(-1).valor, 0);
  assert.deepEqual(comIfco(base, null).map((t) => t.tipo), ["cd"]);
});

test("fechamento: pedidos da rede semanal, em carradas, com esperado e diferença", () => {
  const f = fechamentoDaSemana(dados, "2026-10-05");
  assert.equal(f.carradas.length, 2);
  const [c, avulso] = f.carradas;
  assert.equal(c.pedidos.length, 2);
  assert.equal(c.vendido, 1500);
  assert.equal(c.ifco, 210);
  assert.equal(c.esperado, 1290);
  assert.equal(c.completa, false);
  assert.equal(avulso.esperado, 300);
  assert.equal(f.totais.pedidos, 3);
  assert.equal(f.totais.esperadoConferidos, 860);
  assert.equal(f.totais.diferenca, -40);
});

test("sem conferir: semanas fechadas, sem o valor recebido", () => {
  assert.deepEqual(fechamentoSemConferir(dados, "2026-10-13").map((v) => v.id), ["b", "c"]);
  assert.deepEqual(fechamentoSemConferir(dados, "2026-10-07").map((v) => v.id), []);
});
