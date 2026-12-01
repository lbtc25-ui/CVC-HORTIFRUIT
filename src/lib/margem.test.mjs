import test from "node:test";
import assert from "node:assert/strict";
import { margemDoPreco, precoParaMargem } from "./margem.js";

const perto = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≠ ${b}`);

test("20% de margem sobre R$ 3,00 + R$ 1,00 de custo pede R$ 5,00 o quilo", () => {
  const r = precoParaMargem({ custoMercadoriaKg: 3, custoOperacionalKg: 1, margemPct: 20 });
  perto(r.precoKg, 5);
  perto(r.lucroKg, 1);
  perto(r.markupPct, 25);
});

test("taxa sobre a venda entra no divisor, não no custo", () => {
  const r = precoParaMargem({ custoMercadoriaKg: "2,5", custoOperacionalKg: "0,5", margemPct: 15, taxasPct: 10 });
  perto(r.precoKg, 4);
  perto(r.taxasKg, 0.4);
  perto(r.lucroKg, 0.6);
});

test("margem + taxas de 100% ou mais não tem preço", () => {
  assert.equal(precoParaMargem({ custoMercadoriaKg: 3, margemPct: 90, taxasPct: 10 }), null);
});

test("margemDoPreco desfaz precoParaMargem", () => {
  const custos = { custoMercadoriaKg: 2.37, custoOperacionalKg: 0.81, taxasPct: 4 };
  const { precoKg } = precoParaMargem({ ...custos, margemPct: 18 });
  perto(margemDoPreco({ ...custos, precoKg }), 18);
  assert.equal(margemDoPreco({ ...custos, precoKg: 0 }), null);
});
