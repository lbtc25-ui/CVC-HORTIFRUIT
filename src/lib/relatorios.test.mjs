import test from "node:test";
import assert from "node:assert/strict";

import { campoCsv, montarCsv, nomeComPeriodo, nomesDeAba, textoDaCelula } from "./exportarFormato.js";
import {
  relatorioCobranca, relatorioCombustivel, relatorioDaSecao, relatorioGeral, relatorioVendas, SECOES_RELATORIO,
} from "./relatorios.js";

const novembro = { de: "2026-11-01", ate: "2026-11-30" };
const HOJE = "2026-11-24";

const dados = {
  redes: [{ id: "r1", nome: "PETROX" }],
  lojas: [{ id: "l1", redeId: "r1", nome: "FAROL" }, { id: "l2", redeId: "", nome: "AVULSO" }],
  vendas: [
    { id: "v1", numero: 1, lojaId: "l1", data: "2026-11-02", prazoDias: 30, total: 100, kgTotal: 50, status: "pendente", itens: [{}] },
    { id: "v2", numero: 2, lojaId: "l2", data: "2026-11-10", prazoDias: 0, total: 40, kgTotal: 20, status: "pago", itens: [{}] },
    { id: "v3", numero: 3, lojaId: "l1", data: "2026-11-15", prazoDias: 0, total: 999, kgTotal: 1, status: "cancelado", itens: [] },
    { id: "v4", numero: 4, lojaId: "l1", data: "2026-10-10", prazoDias: 30, total: 70, kgTotal: 10, status: "pendente", cobrancaConferidaEm: "2026-11-10", itens: [] },
    { id: "v5", numero: 5, lojaId: "l1", data: "2026-10-05", prazoDias: 30, total: 30, kgTotal: 10, status: "pago", itens: [] },
    { id: "v6", numero: 6, lojaId: "l1", data: "2026-10-20", prazoDias: 30, total: 25, kgTotal: 5, status: "pendente", itens: [] },
    { id: "v7", numero: 7, lojaId: "l1", data: "2026-11-20", prazoDias: 0, total: 5, kgTotal: 1, status: "pendente", aguardandoConferencia: true, itens: [] },
  ],
  compras: [], despesas: [], pagamentos: [], funcionarios: [], boletos: [], perdas: [], fornecedores: [],
  veiculos: [{ id: "c1", nome: "Caminhão" }],
  abastecimentos: [
    { id: "a1", veiculoId: "c1", data: "2026-10-30", kmAtual: 1000, litros: 50, precoLitro: 6, valor: 300 },
    { id: "a2", veiculoId: "c1", data: "2026-11-05", kmAtual: 1400, litros: 40, precoLitro: 6, valor: 240, pagoEm: "" },
    { id: "a3", veiculoId: "c1", data: "2026-11-06", kmAtual: 1500, litros: 10, precoLitro: 6, valor: 60, confirmacao: "pendente" },
  ],
};

test("vendas do período: canceladas ficam fora dos totais, pedido a conferir fora de tudo", () => {
  const r = relatorioVendas(dados, novembro);
  const valor = (nome) => r.resumo.find((l) => l.indicador === nome).valor;
  assert.equal(valor("Pedidos"), 2);
  assert.equal(valor("Faturado"), 140);
  assert.equal(valor("Recebido"), 40);
  assert.equal(valor("A receber"), 100);
  assert.equal(valor("Cancelados"), 1);
  assert.deepEqual(r.tabelas[0].linhas.map((l) => l.pedido), ["#1", "#2", "#3"]);
  assert.equal(r.tabelas[0].linhas[0].cliente, "PETROX · FAROL");
});

test("cobrança usa o vencimento, não a data do pedido", () => {
  const r = relatorioCobranca(dados, novembro, HOJE);
  const linhas = r.tabelas[1].linhas;
  // v4 vence 09/11 (não paga, conferida), v5 04/11 (paga), v6 19/11 (sem conferir); v1 vence em dezembro.
  assert.deepEqual(linhas.map((l) => [l.pedido, l.situacao]), [
    ["#5", "Paga"], ["#4", "Não paga · cobrar"], ["#6", "Vencida sem conferir"],
  ]);
  assert.equal(linhas.find((l) => l.pedido === "#6").atraso, 5);
  assert.equal(linhas.find((l) => l.pedido === "#5").atraso, "");
});

test("combustível: km rodado vem do abastecimento anterior, mesmo fora do período; pendente não conta", () => {
  const r = relatorioCombustivel(dados, novembro);
  const [linha] = r.tabelas[1].linhas;
  assert.equal(r.tabelas[1].linhas.length, 1);
  assert.equal(linha.kmRodado, 400);
  assert.equal(linha.kmPorLitro, 10);
  assert.equal(linha.pago, "em aberto");
});

test("relatório geral: resumo primeiro e nomes de aba únicos", () => {
  const ids = SECOES_RELATORIO.map((s) => s.id);
  const tabelas = relatorioGeral(dados, novembro, ids, HOJE);
  assert.equal(tabelas[0].nome, "Resumo");
  assert.ok(tabelas[0].linhas.some((l) => l.secao === "Vendas" && l.indicador === "Faturado"));
  const nomes = tabelas.map((t) => t.nome);
  assert.equal(new Set(nomes).size, nomes.length);
  // Seção vazia também gera as tabelas, sem quebrar.
  assert.equal(relatorioDaSecao("despesas", dados, novembro, HOJE).tabelas[1].linhas.length, 0);
});

test("formatos: PDF formata, CSV deixa o número somável", () => {
  assert.equal(textoDaCelula(1234.5, "moeda").replace(/\s/g, " "), "R$ 1.234,50");
  assert.equal(textoDaCelula(12.5, "kg"), "12,5 kg");
  assert.equal(textoDaCelula("R$ 3,00", "moeda"), "R$ 3,00");
  assert.equal(campoCsv(1234.5, "moeda"), "1234,50");
  assert.equal(campoCsv(3, "numero"), "3");
  assert.equal(campoCsv('a;"b"'), '"a;""b"""');
  const csv = montarCsv([{ titulo: "T", colunas: [{ chave: "x", rotulo: "X", tipo: "moeda" }], linhas: [{ x: 2 }] }]);
  assert.equal(csv, "X\r\n2,00\r\n");
});

test("nomes de aba e de arquivo", () => {
  assert.deepEqual(nomesDeAba(["Vendas", "vendas", "a/b"]), ["Vendas", "vendas 2", "a b"]);
  assert.equal(nomeComPeriodo("vendas", novembro), "vendas-2026-11-01-a-2026-11-30");
  assert.equal(nomeComPeriodo("vendas", { de: null, ate: null }), "vendas");
});

test("vendas e cobrança trazem o número da NF do pedido", () => {
  const comNf = {
    ...dados,
    vendas: [
      { id: "n1", numero: 10, lojaId: "l1", data: "2026-11-02", prazoDias: 7, total: 100, status: "pendente", nfeStatus: "autorizada", nfeNumero: 4501, itens: [] },
      { id: "n2", numero: 11, lojaId: "l1", data: "2026-11-03", prazoDias: 7, total: 50, status: "pendente", nfeStatus: "nao_emitida", nfeNumero: null, itens: [] },
    ],
  };
  const vendas = relatorioVendas(comNf, novembro).tabelas[0];
  assert.ok(vendas.colunas.some((c) => c.chave === "nf" && c.rotulo === "NF"));
  assert.deepEqual(vendas.linhas.map((l) => l.nf), ["4501", ""]);
  const cobranca = relatorioCobranca(comNf, novembro, HOJE).tabelas.find((t) => t.nome === "Cobrança");
  assert.deepEqual(cobranca.linhas.map((l) => l.nf), ["4501", ""]);
});
