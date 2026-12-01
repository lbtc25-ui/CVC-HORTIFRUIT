import test from "node:test";
import assert from "node:assert/strict";
import { BOTOES_CONVITE, configurarWebhook, corpoDoModelo, escolherWaba, sincronizarModelos } from "./omni.js";
import { modeloMeta } from "../../src/lib/agenteWhatsappTexto.js";

function omniFalso(existentes = []) {
  const criados = [];
  const webhooks = [];
  return {
    criados, webhooks,
    listarWabas: async () => [{ businessId: "111", connectedCount: 0 }, { businessId: "222", connectedCount: 1 }],
    listarModelos: async () => existentes,
    criarModelo: async (waba, corpo) => { criados.push({ waba, corpo }); return { id: "9", status: "PENDING" }; },
    sincronizarStatus: async () => ({}),
    listarWebhooks: async () => webhooks,
    criarWebhook: async (canal, w) => { webhooks.push(w); return { id: "W1", ...w }; },
  };
}

const TEXTO = "Olá! Aqui é da Carvalho Cruz. Seu pedido {pedido} para *{loja}* está confirmado, com entrega prevista {entrega}. Obrigado!";

test("escolhe a WABA com canal conectado", async () => {
  assert.equal(await escolherWaba(omniFalso(), null), "222");
  assert.equal(await escolherWaba(omniFalso(), "111"), "111");
});

test("cria o modelo que falta (UTILITY, posicional, com exemplos) e o convite com botões", async () => {
  const omni = omniFalso();
  const r = await sincronizarModelos(omni, {
    waba: "222", regras: [{ id: "a", gatilho: "pedido_confirmado", texto: TEXTO, meta_modelo: {} }],
    conviteTexto: "Olá! Deseja receber atualizações dos seus pedidos? Responda SIM ou NÃO.", conviteAnterior: {},
  });
  assert.equal(omni.criados.length, 2);
  const corpo = omni.criados[0].corpo;
  assert.equal(corpo.category, "UTILITY");
  assert.equal(corpo.parameter_format, "POSITIONAL");
  assert.equal(corpo.components[0].text, "Olá! Aqui é da Carvalho Cruz. Seu pedido {{1}} para *{{2}}* está confirmado, com entrega prevista {{3}}. Obrigado!");
  assert.deepEqual(corpo.components[0].example, { body_text: [["nº 1234", "PETROX — BARRA", "no sábado, 07/11"]] });
  assert.deepEqual(omni.criados[1].corpo.components[1].buttons.map((b) => b.text), BOTOES_CONVITE);
  assert.equal(r.regras[0].meta_modelo.atual.status, "PENDING");
  assert.equal(r.regras[0].meta_modelo.aprovado, null);
});

test("texto novo em análise: continua valendo o aprovado de antes; aprovado vira o atual", async () => {
  const antigo = modeloMeta("Olá! Pedido {pedido} confirmado para hoje, obrigado pela preferência.", ["pedido"], "cc_pedido_confirmado");
  const novo = modeloMeta(TEXTO, ["loja", "pedido", "entrega"], "cc_pedido_confirmado");
  const regra = { id: "a", gatilho: "pedido_confirmado", texto: TEXTO,
    meta_modelo: { aprovado: { nome: antigo.nome, parametros: ["pedido"], texto: "x" } } };

  let r = await sincronizarModelos(omniFalso([{ name: antigo.nome, status: "APPROVED" }]), {
    waba: "222", regras: [regra], conviteTexto: "Olá! Deseja receber? Responda SIM.", conviteAnterior: {} });
  assert.equal(r.regras[0].meta_modelo.atual.nome, novo.nome);
  assert.equal(r.regras[0].meta_modelo.aprovado.nome, antigo.nome);

  r = await sincronizarModelos(omniFalso([{ name: antigo.nome, status: "APPROVED" }, { name: novo.nome, status: "APPROVED" }]), {
    waba: "222", regras: [regra], conviteTexto: "Olá! Deseja receber? Responda SIM.", conviteAnterior: {} });
  assert.equal(r.regras[0].meta_modelo.aprovado.nome, novo.nome);
  assert.deepEqual(r.regras[0].meta_modelo.aprovado.parametros, ["pedido", "loja", "entrega"]);
  assert.equal(r.regras[0].meta_modelo.aprovado.texto, TEXTO);
});

test("texto que a Meta recusaria não é enviado: fica INVALIDO com o motivo", async () => {
  const omni = omniFalso();
  const r = await sincronizarModelos(omni, {
    waba: "222", regras: [{ id: "b", gatilho: "entregue", texto: "{loja} {hora}", meta_modelo: {} }],
    conviteTexto: "Olá! Deseja receber? Responda SIM.", conviteAnterior: {} });
  assert.equal(r.regras[0].meta_modelo.atual.status, "INVALIDO");
  assert.match(r.regras[0].meta_modelo.atual.motivo, /começa com um campo/);
  assert.equal(omni.criados.filter((c) => c.corpo.name.startsWith("cc_entregue")).length, 0);
});

test("webhook: cria com Bearer e não duplica", async () => {
  const omni = omniFalso();
  const a = await configurarWebhook(omni, { canal: "C", url: "https://app.test/api/whatsapp-webhook", token: "T" });
  assert.equal(a.criado, true);
  assert.deepEqual(omni.webhooks[0].auth, { type: "BEARER", token: "T" });
  assert.deepEqual(omni.webhooks[0].events, ["MESSAGE_RECEIVED"]);
  const b = await configurarWebhook(omni, { canal: "C", url: "https://app.test/api/whatsapp-webhook", token: "T" });
  assert.equal(b.criado, false);
});

test("corpoDoModelo sem campos não manda example", () => {
  const m = modeloMeta("Olá! Tudo certo com o seu pedido de hoje.", [], "cc_x");
  assert.equal(corpoDoModelo(m).components[0].example, undefined);
});
