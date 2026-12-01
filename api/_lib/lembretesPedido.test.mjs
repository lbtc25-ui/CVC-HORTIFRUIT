import test from "node:test";
import assert from "node:assert/strict";
import { lembretesDoDia, linkDePedido } from "./lembretesPedido.js";
import { preencherMensagem } from "../../src/lib/agenteWhatsappTexto.js";
import { somarDias } from "../../src/lib/previsaoPedidos.js";

const rede = { id: "r1", nome: "PETROX", status: "ativo" };
const loja = (id, nome) => ({ id, redeId: "r1", nome, status: "ativo", tokenPedido: `tok-${id}` });

/** Pedidos semanais, por `semanas` semanas até `ultimo`. */
function semanais(lojaId, ultimo, semanas = 6) {
  return Array.from({ length: semanas }, (_, i) => ({
    lojaId, data: somarDias(ultimo, -7 * i), status: "pendente", total: 500, kgTotal: 100,
  }));
}

// 2026-11-06 é sexta-feira.
const HOJE = "2026-11-06";

test("véspera: pede todo sábado e o último foi no sábado passado → lembra hoje, com o link", () => {
  const dados = { redes: [rede], lojas: [loja("l1", "BARRA")], vendas: semanais("l1", "2026-10-31"), sinalizacoes_clientes: [] };
  const r = lembretesDoDia(dados, HOJE, { urlApp: "https://app.test/" });
  assert.equal(r.length, 1);
  assert.equal(r[0].tipo, "vespera");
  assert.equal(r[0].esperado, "2026-11-07");
  assert.equal(r[0].nome, "PETROX — BARRA");
  assert.equal(r[0].regularidade, "alta");
  assert.deepEqual(r[0].campos, { dia: "sábado, 07/11", link: "https://app.test/pedido/tok-l1" });
});

test("atraso: pedia toda quinta e ontem não pediu → lembra uma vez", () => {
  const dados = { redes: [rede], lojas: [loja("l2", "ARUANA")], vendas: semanais("l2", "2026-10-29"), sinalizacoes_clientes: [] };
  const r = lembretesDoDia(dados, HOJE);
  assert.equal(r.length, 1);
  assert.equal(r[0].tipo, "atraso");
  assert.deepEqual(r[0].campos, { dia: "quinta, 05/11", link: "" });
});

test("sinalizada na Previsão (ciente) não recebe", () => {
  const dados = {
    redes: [rede], lojas: [loja("l2", "ARUANA")], vendas: semanais("l2", "2026-10-29"),
    sinalizacoes_clientes: [{ lojaId: "l2", tipo: "ciente", ultimoPedido: "2026-10-29", criadoEm: "2026-11-06T10:00:00Z" }],
  };
  assert.equal(lembretesDoDia(dados, HOJE).length, 0);
});

test("já pediu para amanhã, ou loja inativa → nada", () => {
  const vendas = [...semanais("l1", "2026-10-31"), { lojaId: "l1", data: "2026-11-07", status: "pendente", total: 1, kgTotal: 1 }];
  assert.equal(lembretesDoDia({ redes: [rede], lojas: [loja("l1", "BARRA")], vendas }, HOJE).length, 0);
  const inativa = { ...loja("l1", "BARRA"), status: "inativo" };
  assert.equal(lembretesDoDia({ redes: [rede], lojas: [inativa], vendas: semanais("l1", "2026-10-31") }, HOJE).length, 0);
});

test("preencherMensagem: campo vazio não deixa ** nem espaço nem linha sobrando", () => {
  assert.equal(preencherMensagem("Nosso promotor *{promotor}* chegou às {hora}.", { promotor: "", hora: "10:05" }),
    "Nosso promotor chegou às 10:05.");
  assert.equal(preencherMensagem("Pedido {pedido} ok.\n\n{itens}\n\nFim", { pedido: "nº 1", itens: "" }), "Pedido nº 1 ok.\n\nFim");
});

test("linkDePedido", () => {
  assert.equal(linkDePedido("https://a.b//", "x"), "https://a.b/pedido/x");
  assert.equal(linkDePedido("", "x"), "");
});

test("resumoRegra: para quem e condições em português", async () => {
  const { resumoRegra } = await import("../../src/lib/agenteWhatsappTexto.js");
  const nomes = { redes: new Map([["r1", "PETROX"]]), lojas: new Map([["l9", "MIX — CENTRO"]]), produtos: new Map() };
  const r = resumoRegra({
    destinatarios: { modo: "redes", redes: ["r1"], excluir: ["l9"], enviar_para: "ambos", copia: ["79988887777"] },
    condicoes: { dias_semana: [1, 2, 3, 4, 5], hora_inicio: "08:00", hora_fim: "18:00", valor_minimo: 500, origem: "link" },
  }, nomes);
  assert.equal(r.para, "Só PETROX · menos MIX — CENTRO · loja e rede · cópia: (79) 98888-7777");
  assert.equal(r.se, "seg a sex · 08:00–18:00 · só pedidos do link · pedido ≥ R$ 500,00");
  assert.deepEqual(resumoRegra({ destinatarios: {}, condicoes: {} }), { para: "Todas as lojas · telefone da loja", se: "" });
});
