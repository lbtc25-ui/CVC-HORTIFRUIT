import test from "node:test";
import assert from "node:assert/strict";
import { pesoDaEtiqueta, saldoDosInsumos } from "./insumos.js";

const perto = (a, b) => assert.ok(Math.abs(a - b) < 1e-4, `${a} ≠ ${b}`);

const produtos = [
  { id: "p25", nome: "Saco 2,5 kg", unidadeVenda: "saco", kgPorUnidade: 2.5, empresa: "carvalho_cruz" },
  { id: "p5", nome: "Saco 5 kg", unidadeVenda: "saco", kgPorUnidade: 5, empresa: "carvalho_cruz" },
  { id: "ag", nome: "Laranja Agranel", unidadeVenda: "kg", kgPorUnidade: 1, empresa: "carvalho_cruz" },
  { id: "cvc", nome: "Saco revenda", unidadeVenda: "saco", kgPorUnidade: 2.5, empresa: "cvc" },
];

const insumos_itens = [
  { id: "1", nome: "Redinha", unidade: "rolo (1.000 m)", ordem: 1, estoqueMinimo: 0 },
  { id: "2", nome: "Grampo", unidade: "milheiro", ordem: 2, estoqueMinimo: 0 },
  { id: "3", nome: "Etiqueta 2,5 kg", unidade: "milheiro", ordem: 3, estoqueMinimo: 2 },
  { id: "5", nome: "Etiqueta 5 kg", unidade: "milheiro", ordem: 5, estoqueMinimo: 0 },
  { id: "6", nome: "Etiqueta 10 kg", unidade: "milheiro", ordem: 6, estoqueMinimo: 0 },
];

const contagem = (item, quantidade, data = "2026-11-02") => ({ id: item + data, item, quantidade, data, criadoEm: `${data}T19:00:00Z` });

const venda = (data, itens, status = "confirmado") => ({ id: data + Math.random(), data, status, itens });

const dados = {
  produtos,
  insumos_itens,
  contagens_insumos: [
    contagem("Redinha", 2),
    contagem("Grampo", 10),
    contagem("Etiqueta 2,5 kg", 3),
    contagem("Etiqueta 5 kg", 1),
  ],
  vendas: [
    // No dia da contagem: já estava embalado, não conta.
    venda("2026-11-02", [{ produtoId: "p25", qty: 500, kgPorUnidade: 2.5 }]),
    venda("2026-11-03", [
      { produtoId: "p25", qty: 600, kgPorUnidade: 2.5 },
      { produtoId: "p5", qty: 100, kgPorUnidade: 5, natureza: "bonificacao" },
      { produtoId: "ag", qty: 300, kgPorUnidade: 1 },
    ]),
    venda("2026-11-04", [{ produtoId: "p25", qty: 900, kgPorUnidade: 2.5 }]),
    venda("2026-11-04", [{ produtoId: "p25", qty: 1000, kgPorUnidade: 2.5 }], "cancelado"),
    venda("2026-11-04", [{ produtoId: "cvc", qty: 1000, kgPorUnidade: 2.5 }]),
  ],
};

const porNome = (saldos) => Object.fromEntries(saldos.map((s) => [s.nome, s]));

test("peso da etiqueta sai do nome", () => {
  assert.equal(pesoDaEtiqueta("Etiqueta 2,5 kg"), 2.5);
  assert.equal(pesoDaEtiqueta("Etiqueta 10 kg"), 10);
  assert.equal(pesoDaEtiqueta("Grampo"), null);
});

test("etiqueta de cada peso desconta os sacos vendidos depois da contagem", () => {
  const s = porNome(saldoDosInsumos(dados));
  // 3 milheiros − 1.500 sacos de 2,5 kg
  perto(s["Etiqueta 2,5 kg"].quantidade, 1.5);
  assert.equal(s["Etiqueta 2,5 kg"].sacosVendidos, 1500);
  assert.equal(s["Etiqueta 2,5 kg"].abaixoDoMinimo, true);
  // bonificação também sai
  perto(s["Etiqueta 5 kg"].quantidade, 0.9);
  // nunca contada: sem saldo
  assert.equal(s["Etiqueta 10 kg"].quantidade, null);
});

test("grampo: dois por saco, de qualquer peso", () => {
  const s = porNome(saldoDosInsumos(dados));
  // 1.600 sacos × 2 = 3.200 grampos = 3,2 milheiros
  perto(s.Grampo.quantidade, 10 - 3.2);
});

test("redinha: proporcional ao peso, 1 m faz 3 sacos de 2,5 kg", () => {
  const s = porNome(saldoDosInsumos(dados));
  // 1.500 sacos de 2,5 kg = 500 m; 100 sacos de 5 kg = 66,67 m
  perto(s.Redinha.quantidade, 2 - (500 + 100 * 5 / 7.5) / 1000);
});

test("contagem nova zera o consumo e o saldo não fica negativo", () => {
  const s = porNome(saldoDosInsumos({
    ...dados,
    contagens_insumos: [...dados.contagens_insumos, contagem("Etiqueta 2,5 kg", 4, "2026-11-04")],
  }));
  perto(s["Etiqueta 2,5 kg"].quantidade, 4);
  assert.equal(s["Etiqueta 2,5 kg"].sacosVendidos, 0);
});

test("vendas passando da contagem deixam o saldo em zero", () => {
  const s = porNome(saldoDosInsumos({ ...dados, contagens_insumos: [contagem("Etiqueta 2,5 kg", 1)] }));
  assert.equal(s["Etiqueta 2,5 kg"].quantidade, 0);
});

test("uso médio por mês: últimos 3 meses fechados, a partir da primeira venda", () => {
  const vendas = [
    venda("2026-08-10", [{ produtoId: "p25", qty: 1000, kgPorUnidade: 2.5 }]),
    venda("2026-09-10", [{ produtoId: "p25", qty: 2000, kgPorUnidade: 2.5 }]),
    venda("2026-10-10", [{ produtoId: "p25", qty: 3000, kgPorUnidade: 2.5 }]),
    // mês corrente, pela metade: fica fora
    venda("2026-11-05", [{ produtoId: "p25", qty: 9000, kgPorUnidade: 2.5 }]),
  ];
  const s = porNome(saldoDosInsumos({ ...dados, vendas, contagens_insumos: [contagem("Etiqueta 2,5 kg", 8, "2026-11-05")] }, new Date(2026, 10, 9)));
  perto(s["Etiqueta 2,5 kg"].mediaMensal.quantidade, 2);
  perto(s["Etiqueta 2,5 kg"].mediaMensal.sacos, 2000);
  perto(s["Etiqueta 2,5 kg"].mesesDeEstoque, 4);
  perto(s.Grampo.mediaMensal.quantidade, 4);
  // nunca contada, mas a média aparece igual
  assert.equal(s["Etiqueta 10 kg"].quantidade, null);
  perto(s["Etiqueta 10 kg"].mediaMensal.quantidade, 0);

  // só 1 mês fechado de histórico: a média é dele, não dividida por 3
  const s2 = porNome(saldoDosInsumos({ ...dados, vendas: vendas.slice(2) }, new Date(2026, 10, 9)));
  assert.equal(s2["Etiqueta 2,5 kg"].mediaMensal.meses, 1);
  perto(s2["Etiqueta 2,5 kg"].mediaMensal.quantidade, 3);

  // sem mês fechado ainda: sem média
  const s3 = porNome(saldoDosInsumos({ ...dados, vendas: vendas.slice(3) }, new Date(2026, 10, 9)));
  assert.equal(s3["Etiqueta 2,5 kg"].mediaMensal, null);
});
