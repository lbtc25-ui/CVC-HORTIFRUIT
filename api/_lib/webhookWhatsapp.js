// Lê a mensagem recebida que o Z-API Omni (API oficial), a Z-API ou a
// Evolution mandam ao webhook.
// Devolve { numero, texto } de uma mensagem de texto de um cliente, ou null
// para o que não interessa: o que a própria distribuidora mandou, grupo,
// canal, status de entrega, ligação, figurinha…

const soDigitos = (s) => String(s ?? "").replace(/\D/g, "");

/** "5579999991234@s.whatsapp.net" → "5579999991234"; grupo, canal e @lid → null. */
function numeroDoJid(jid) {
  const j = String(jid ?? "");
  if (!j || /@(g\.us|broadcast|newsletter|lid)$/.test(j)) return null;
  return soDigitos(j.split("@")[0].split(":")[0]) || null;
}

function daZapi(c) {
  if (c.type && c.type !== "ReceivedCallback") return null;
  if (c.fromMe || c.isGroup || c.isNewsletter || c.broadcast) return null;
  const texto = c.text?.message ?? c.buttonsResponseMessage?.message ?? c.listResponseMessage?.title ?? null;
  const telefone = String(c.phone ?? "");
  if (!texto || /-group$|@/.test(telefone)) return null;
  const numero = soDigitos(telefone);
  return numero ? { numero, texto: String(texto) } : null;
}

function daEvolution(c) {
  const evento = String(c.event ?? "").toLowerCase().replace(/_/g, ".");
  if (evento !== "messages.upsert") return null;
  const d = Array.isArray(c.data) ? c.data[0] : c.data;
  if (!d || d.key?.fromMe) return null;
  const m = d.message ?? {};
  const texto = m.conversation ?? m.extendedTextMessage?.text ?? m.buttonsResponseMessage?.selectedDisplayText
    ?? m.listResponseMessage?.title ?? null;
  if (!texto) return null;
  // Com endereçamento LID o número de verdade vem num campo à parte.
  const numero = numeroDoJid(d.key?.remoteJid) ?? numeroDoJid(d.key?.remoteJidAlt) ?? numeroDoJid(d.key?.senderPn)
    ?? numeroDoJid(d.senderPn);
  return numero ? { numero, texto: String(texto) } : null;
}

/** O texto de um item de `contents` do Omni (texto, resposta de botão…). */
function textoDoConteudo(c) {
  if (!c || typeof c !== "object") return null;
  for (const k of ["message", "text", "title", "payload", "body"]) {
    if (typeof c[k] === "string" && c[k].trim()) return c[k];
    if (c[k] && typeof c[k] === "object") {
      const dentro = textoDoConteudo(c[k]);
      if (dentro) return dentro;
    }
  }
  return null;
}

// Omni, formato DEFAULT: { messageEventType, message: { metadata.from_me,
// sender.identifier, contents: [{ type: "TEXT", message }] } }. A resposta a
// um botão de modelo chega com o texto do botão.
function doOmni(c) {
  const m = c.message;
  if (!m || typeof m !== "object" || m.metadata?.from_me) return null;
  const numero = soDigitos(m.sender?.identifier);
  if (!numero || numero.length < 10) return null;
  const texto = (m.contents ?? []).map(textoDoConteudo).find(Boolean);
  return texto ? { numero, texto: String(texto) } : null;
}

export function lerMensagemRecebida(corpo) {
  if (!corpo || typeof corpo !== "object") return null;
  if ("messageEventType" in corpo || (corpo.message && typeof corpo.message === "object" && "metadata" in corpo.message)) {
    return doOmni(corpo);
  }
  if ("event" in corpo && "data" in corpo) return daEvolution(corpo);
  return daZapi(corpo);
}
