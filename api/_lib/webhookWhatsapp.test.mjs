import test from "node:test";
import assert from "node:assert/strict";
import { lerMensagemRecebida } from "./webhookWhatsapp.js";

test("Z-API: mensagem de texto do cliente", () => {
  assert.deepEqual(
    lerMensagemRecebida({ type: "ReceivedCallback", phone: "557999991234", fromMe: false, isGroup: false, text: { message: "Sim" } }),
    { numero: "557999991234", texto: "Sim" });
});

test("Z-API: ignora o que a distribuidora mandou, grupo e status", () => {
  assert.equal(lerMensagemRecebida({ type: "ReceivedCallback", phone: "5579", fromMe: true, text: { message: "x" } }), null);
  assert.equal(lerMensagemRecebida({ type: "ReceivedCallback", phone: "120363-group", isGroup: true, text: { message: "x" } }), null);
  assert.equal(lerMensagemRecebida({ type: "MessageStatusCallback", phone: "5579", status: "READ" }), null);
  assert.equal(lerMensagemRecebida({ type: "ReceivedCallback", phone: "5579", image: {} }), null);
});

test("Evolution: messages.upsert, texto simples e estendido, LID", () => {
  assert.deepEqual(lerMensagemRecebida({
    event: "messages.upsert", data: { key: { remoteJid: "5579999991234@s.whatsapp.net", fromMe: false }, message: { conversation: "SIM" } },
  }), { numero: "5579999991234", texto: "SIM" });
  assert.deepEqual(lerMensagemRecebida({
    event: "MESSAGES_UPSERT", data: { key: { remoteJid: "557999991234@s.whatsapp.net" }, message: { extendedTextMessage: { text: "não" } } },
  }), { numero: "557999991234", texto: "não" });
  assert.deepEqual(lerMensagemRecebida({
    event: "messages.upsert", data: { key: { remoteJid: "123456789@lid", remoteJidAlt: "5579999991234@s.whatsapp.net" }, message: { conversation: "sair" } },
  }), { numero: "5579999991234", texto: "sair" });
  assert.equal(lerMensagemRecebida({
    event: "messages.upsert", data: { key: { remoteJid: "5579@s.whatsapp.net", fromMe: true }, message: { conversation: "x" } },
  }), null);
  assert.equal(lerMensagemRecebida({
    event: "messages.upsert", data: { key: { remoteJid: "1203@g.us" }, message: { conversation: "x" } },
  }), null);
  assert.equal(lerMensagemRecebida({ event: "connection.update", data: { state: "open" } }), null);
});

test("Omni (API oficial): texto e resposta de botão do cliente; ignora o que a empresa mandou", () => {
  const recebida = (contents, fromMe = false) => ({
    messageEventType: "NEW_MESSAGE",
    message: {
      _id: "X", metadata: { from_me: fromMe, middleware: "META_WHATSAPP" },
      sender: { identifier: fromMe ? "BARLING_SYSTEM" : "557999991111", name: "Gerente" },
      recipient: { identifier: "557932110000" }, contents, attachments: [],
    },
  });
  assert.deepEqual(lerMensagemRecebida(recebida([{ "@class": ".TextContent", type: "TEXT", message: "SIM" }])),
    { numero: "557999991111", texto: "SIM" });
  assert.deepEqual(lerMensagemRecebida(recebida([{ type: "BUTTON", payload: { text: "Sim, quero receber" } }])),
    { numero: "557999991111", texto: "Sim, quero receber" });
  assert.equal(lerMensagemRecebida(recebida([{ type: "TEXT", message: "x" }], true)), null);
  assert.equal(lerMensagemRecebida(recebida([])), null);
});
