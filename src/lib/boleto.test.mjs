import assert from "node:assert/strict";
import test from "node:test";

import { boletoJaLancado, boletosUrgentes, formatarLinha, lerCodigoBoleto, situacaoDoBoleto } from "./boleto.js";

const LINHA = "00190500954014481606906809350314337370000000100";

test("lê boleto de banco pela linha digitável", () => {
  const lido = lerCodigoBoleto(LINHA);
  assert.equal(lido.erro, undefined);
  assert.equal(lido.tipo, "bancario");
  assert.equal(lido.valor, 1);
  assert.equal(lido.banco, "001 – Banco do Brasil");
  assert.equal(lido.barras.length, 44);
  assert.match(lido.vencimento, /^\d{4}-\d{2}-\d{2}$/);
});

test("código de barras e linha digitável dão o mesmo boleto", () => {
  const lido = lerCodigoBoleto(LINHA);
  assert.equal(lerCodigoBoleto(lido.barras).linha_digitavel, LINHA);
});

test("recusa número errado e tamanho errado", () => {
  assert.ok(lerCodigoBoleto(LINHA.replace(/^0019/, "0018")).erro);
  assert.ok(lerCodigoBoleto("123").erro);
  assert.ok(lerCodigoBoleto("").erro);
});

test("formata a linha com pontos e espaços", () => {
  assert.equal(formatarLinha(LINHA), "00190.50095 40144.816069 06809.350314 3 37370000000100");
});

test("avisa boleto repetido, menos o próprio registro", () => {
  const boletos = [{ id: "a", linhaDigitavel: formatarLinha(LINHA), empresa: "Fornecedor", valor: 1, vencimento: "2026-11-20", pago: false }];
  assert.match(boletoJaLancado(boletos, LINHA), /ainda a pagar/);
  assert.equal(boletoJaLancado(boletos, LINHA, "a"), null);
  assert.equal(boletoJaLancado(boletos, ""), null);
});

test("situação e urgentes", () => {
  const b = (vencimento, pago = false) => ({ vencimento, pago });
  assert.deepEqual(situacaoDoBoleto(b("2026-11-01"), "2026-11-13", "2026-11-20"), ["ruim", "Vencido"]);
  assert.deepEqual(situacaoDoBoleto(b("2026-11-13"), "2026-11-13", "2026-11-20"), ["atencao", "Vence hoje"]);
  assert.deepEqual(situacaoDoBoleto(b("2026-11-18"), "2026-11-13", "2026-11-20"), ["atencao", "Esta semana"]);
  assert.deepEqual(situacaoDoBoleto(b("2026-12-18"), "2026-11-13", "2026-11-20"), ["neutro", "A pagar"]);
  assert.deepEqual(situacaoDoBoleto(b("2026-11-01", true), "2026-11-13", "2026-11-20"), ["ok", "Pago"]);
  assert.equal(boletosUrgentes([b("2026-11-01"), b("2026-11-13"), b("2026-11-14"), b("2026-11-01", true)], "2026-11-13").length, 2);
});
