// Vercel Function — respostas dos clientes ao Agente de WhatsApp.
//
// A Z-API (ou a Evolution) chama este endereço a cada mensagem que chega no
// WhatsApp da distribuidora. Aqui só interessa a resposta ao convite
// ("Deseja receber atualizações…? SIM ou NÃO") e o SAIR de quem já aceitou:
// quem decide é o banco (agente_whatsapp_resposta, migracao-76). O resto das
// conversas continua no celular, como sempre — nada é respondido daqui.
//
// Endereço para cadastrar no provedor:
//   https://seu-app.vercel.app/api/whatsapp-webhook?token=<WHATSAPP_WEBHOOK_TOKEN>
//   Z-API: Instância → Webhooks → "Ao receber"
//   Evolution: Webhook da instância, evento MESSAGES_UPSERT
//
// Variáveis (Vercel, SEM prefixo VITE_): WHATSAPP_WEBHOOK_TOKEN (uma senha
// longa e aleatória, a mesma do endereço acima), SUPABASE_SERVICE_ROLE_KEY e
// a URL do Supabase.

import crypto from "node:crypto";

import { createClient } from "@supabase/supabase-js";

import { lerMensagemRecebida } from "./_lib/webhookWhatsapp.js";

const iguais = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.status(405).json({ erro: "Método não permitido" });
    return;
  }
  const segredo = process.env.WHATSAPP_WEBHOOK_TOKEN;
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const chave = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!segredo || !url || !chave) {
    res.status(500).json({ erro: "WHATSAPP_WEBHOOK_TOKEN, SUPABASE_SERVICE_ROLE_KEY e a URL do Supabase precisam estar configurados" });
    return;
  }
  const enviado = req.query?.token ?? String(req.headers.authorization ?? "").replace(/^Bearer\s+/i, "");
  if (!enviado || !iguais(enviado, segredo)) {
    res.status(401).json({ erro: "Token do webhook incorreto" });
    return;
  }

  let corpo = req.body;
  if (typeof corpo === "string") {
    try { corpo = JSON.parse(corpo); } catch { corpo = null; }
  }
  const msg = lerMensagemRecebida(corpo);
  // Sempre 200 para o que não interessa: senão o provedor fica reenviando.
  if (!msg) {
    res.status(200).json({ ok: true, ignorado: true });
    return;
  }

  const admin = createClient(url, chave, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await admin.rpc("agente_whatsapp_resposta", { numero: msg.numero, texto: msg.texto });
  if (error) {
    res.status(500).json({ erro: error.message });
    return;
  }
  res.status(200).json({ ok: true, resultado: data });
}
