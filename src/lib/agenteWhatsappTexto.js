/**
 * Textos do Agente WhatsApp: os {campos} de cada mensagem.
 *
 * O banco preenche as mensagens que ele mesmo manda
 * (privado.whatsapp_preencher, migracao-76); esta é a mesma regra em
 * JavaScript, para o lembrete (api/agente-whatsapp.js) e para a prévia da
 * aba. Se mudar uma, mude a outra.
 */

/**
 * Campos que o texto de cada gatilho pode usar (o banco preenche os mesmos,
 * em privado.whatsapp_avisar_venda / _promotor e no lembrete).
 */
const CAMPOS_PEDIDO = ["loja", "rede", "nome_loja", "pedido", "entrega", "itens", "valor", "kg"];
export const CAMPOS_GATILHO = {
  pedido_recebido: CAMPOS_PEDIDO,
  pedido_confirmado: CAMPOS_PEDIDO,
  pedido_cancelado: CAMPOS_PEDIDO.filter((c) => c !== "itens"),
  saiu_entrega: [...CAMPOS_PEDIDO.filter((c) => c !== "itens"), "hora", "motorista"],
  entregue: [...CAMPOS_PEDIDO.filter((c) => c !== "itens"), "hora", "motorista"],
  promotor_em_loja: ["loja", "rede", "nome_loja", "promotor", "hora"],
  lembrete_vespera: ["loja", "rede", "nome_loja", "dia", "link"],
  lembrete_atraso: ["loja", "rede", "nome_loja", "dia", "link"],
};

/** Exemplo de cada campo, para a prévia na aba. */
export const EXEMPLO_CAMPOS = {
  loja: "PETROX — BARRA",
  rede: "PETROX",
  nome_loja: "BARRA",
  pedido: "nº 1234",
  entrega: "no sábado, 07/11",
  itens: "• 60 sc Laranja Pera 2,5kg\n• 120 kg Laranja Pera agranel",
  valor: "R$ 1.230,00",
  kg: "270 kg",
  hora: "09:15",
  motorista: "Carlos",
  promotor: "Joana",
  dia: "sábado, 07/11",
  link: "https://seu-app.vercel.app/pedido/3f9c1a…",
};

/** O que cada campo é, para a ajuda da aba. */
export const DESCRICAO_CAMPOS = {
  loja: "rede e loja (PETROX — BARRA)",
  rede: "só a rede",
  nome_loja: "só a loja",
  pedido: "número do pedido",
  entrega: "dia da entrega",
  itens: "lista de produtos e quantidades, sem preço",
  valor: "total do pedido",
  kg: "quilos do pedido",
  hora: "hora do acontecimento",
  motorista: "primeiro nome do motorista",
  promotor: "primeiro nome do promotor",
  dia: "dia esperado do pedido",
  link: "link de pedido da loja",
};

/** Troca os {campos} e arruma o que sobrou de campo vazio. */
export function preencherMensagem(texto, campos = {}) {
  let t = String(texto ?? "");
  for (const [k, v] of Object.entries(campos)) t = t.split(`{${k}}`).join(v ?? "");
  return t
    .replace(/\*\s*\*/g, "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/ +([.,!?])/g, "$1")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/^[ \n]+|[ \n]+$/g, "");
}

/** "5579999991234" → "(79) 99999-1234". */
export function telefoneBonito(n) {
  const d = String(n ?? "").replace(/\D/g, "").replace(/^55(?=\d{10,11}$)/, "");
  if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
  if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return n || "—";
}

const DIAS_CURTOS = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];
const brl = (v) => Number(v).toLocaleString("pt-BR", { style: "currency", currency: "BRL" }).replace(/\s/g, " ");

/**
 * Resumo de uma regra em português, para a lista da aba:
 *   { para: "Só PETROX, MIX · telefone da loja · cópia: 1 número",
 *     se: "seg a sex · 08:00–18:00 · pedido ≥ R$ 500,00" }
 * nomes: { redes: Map(id → nome), lojas: Map(id → nome), produtos: Map(id → nome) }
 */
export function resumoRegra(regra, nomes = {}) {
  const d = regra.destinatarios ?? {};
  const c = regra.condicoes ?? {};
  const lista = (ids, mapa, max = 3) => {
    const n = (ids ?? []).map((id) => mapa?.get(id) ?? "?");
    return n.length > max ? `${n.slice(0, max).join(", ")} e mais ${n.length - max}` : n.join(", ");
  };
  const para = [];
  if (d.modo === "redes") para.push(`Só ${lista(d.redes, nomes.redes) || "(nenhuma rede)"}`);
  else if (d.modo === "lojas") para.push(`Só ${lista(d.lojas, nomes.lojas) || "(nenhuma loja)"}`);
  else para.push("Todas as lojas");
  if (d.excluir?.length) para.push(`menos ${lista(d.excluir, nomes.lojas)}`);
  para.push({
    loja: "telefone da loja", rede: "telefone da rede", ambos: "loja e rede", ninguem: "nenhum cliente",
  }[d.enviar_para ?? "loja"]);
  if (d.copia?.length) para.push(`cópia: ${d.copia.length === 1 ? telefoneBonito(d.copia[0]) : `${d.copia.length} números`}`);

  const se = [];
  if (Array.isArray(c.dias_semana) && c.dias_semana.length < 7) {
    const dias = [...c.dias_semana].map(Number).sort();
    const seguidos = dias.length > 2 && dias.every((x, i) => i === 0 || x === dias[i - 1] + 1);
    se.push(dias.length === 0 ? "nenhum dia" : seguidos
      ? `${DIAS_CURTOS[dias[0]]} a ${DIAS_CURTOS[dias.at(-1)]}` : dias.map((x) => DIAS_CURTOS[x]).join(", "));
  }
  if (c.hora_inicio || c.hora_fim) se.push(`${c.hora_inicio || "00:00"}–${c.hora_fim || "23:59"}`);
  if (c.origem === "link") se.push("só pedidos do link");
  if (c.origem === "equipe") se.push("só pedidos lançados pela equipe");
  if (Number(c.valor_minimo) > 0) se.push(`pedido ≥ ${brl(c.valor_minimo)}`);
  if (Number(c.kg_minimo) > 0) se.push(`pedido ≥ ${c.kg_minimo} kg`);
  if (c.produtos?.length) se.push(`com ${lista(c.produtos, nomes.produtos, 2)}`);
  if (Number(c.janela_horas) > 0) se.push(`até ${c.janela_horas} h depois`);
  if (c.incluir_irregular) se.push("inclui ritmo irregular");

  return { para: para.join(" · "), se: se.join(" · ") };
}

// ─── Modelos da Meta (API oficial, provedor "omni") ─────────────────────────
//
// Fora da janela de 24h a Meta só aceita modelo (template) aprovado. O texto
// de cada regra vira um modelo: os {campos} viram {{1}}, {{2}}… na ordem em
// que aparecem, e no envio os valores vão na mesma ordem. O nome do modelo
// sai do texto (um resumo dele): mudou o texto, é outro modelo, que precisa
// de nova aprovação — e até lá continua valendo o último aprovado.
// Validações em https://developer.omni.z-api.io/templates/validation.md

/** Resumo curto e estável de um texto (FNV-1a, 32 bits, em hexa). */
function resumo(texto) {
  let h = 0x811c9dc5;
  for (const ch of String(texto)) {
    h ^= ch.codePointAt(0);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

/**
 * Converte o texto de uma regra em modelo da Meta.
 * campos: os nomes de campo que o gatilho conhece.
 * Devolve { nome, corpo, parametros, exemplos, problemas }.
 */
export function modeloMeta(texto, campos, prefixo = "cc") {
  const conhecidos = new Set(campos);
  const parametros = [];
  const t = String(texto ?? "").replace(/\r/g, "").trim();
  const corpo = t.replace(/\{([a-z_]+)\}/g, (inteiro, nome) => {
    if (!conhecidos.has(nome)) return inteiro;
    let i = parametros.indexOf(nome);
    if (i < 0) { parametros.push(nome); i = parametros.length - 1; }
    return `{{${i + 1}}}`;
  });

  const problemas = [];
  if (!corpo) problemas.push("O texto está vazio.");
  if (corpo.length > 1024) problemas.push(`O texto tem ${corpo.length} caracteres; a Meta aceita até 1024.`);
  // Sem os sinais de formatação (*negrito* _itálico_ ~riscado~) nas pontas.
  const nu = corpo.replace(/^[\s*_~]+|[\s*_~.!?,;:]+$/g, "");
  if (/^\{\{\d+\}\}/.test(nu)) problemas.push("A Meta recusa texto que começa com um campo: ponha alguma palavra antes (ex.: “Olá! …”).");
  if (/\{\{\d+\}\}$/.test(nu)) problemas.push("A Meta recusa texto que termina com um campo: ponha alguma palavra depois.");
  if (/\{\{\d+\}\}[\s*_~]*\{\{\d+\}\}/.test(corpo)) problemas.push("Dois campos colados, sem palavra entre eles, costumam ser recusados pela Meta.");
  const palavras = corpo.replace(/\{\{\d+\}\}/g, " ").split(/\s+/).filter((p) => /[\p{L}\p{N}]/u.test(p)).length;
  if (parametros.length >= 2 && palavras < parametros.length * 3 + 1) {
    problemas.push(`Muitos campos para pouco texto: com ${parametros.length} campos, a Meta pede umas ${parametros.length * 3 + 1} palavras.`);
  }
  if (/\n{3,}/.test(corpo)) problemas.push("Mais de duas quebras de linha seguidas: a Meta recusa.");

  const nome = `${prefixo}_${resumo(`${corpo}|${parametros.join(",")}`)}`;
  return {
    nome,
    corpo,
    parametros,
    exemplos: parametros.map((p) => valorParametroMeta(EXEMPLO_CAMPOS[p] ?? p)),
    problemas,
  };
}

/** O valor de um campo como a Meta aceita: uma linha só, sem vazio. */
export function valorParametroMeta(valor) {
  const v = String(valor ?? "")
    .replace(/\s*\n\s*(?:[•·-]\s*)?/g, "; ")
    .replace(/^[•·-]\s*/, "")
    .replace(/\t/g, " ")
    .replace(/ {2,}/g, " ")
    .trim();
  return v || "-";
}
