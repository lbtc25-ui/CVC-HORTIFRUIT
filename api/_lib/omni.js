// Z-API Omni (API oficial da Meta): o que o agente precisa fora do banco.
//
//   - modelos (templates): cada regra vira um modelo; aqui eles são criados
//     na Meta e o status (em análise, aprovado, reprovado) é acompanhado;
//   - webhook do canal: as respostas dos clientes (SIM / NÃO / SAIR).
//
// O envio das mensagens é do banco (pg_net, migracao-77). Documentação:
// https://developer.omni.z-api.io — autenticação com a Secret Key em
// "Authorization: Bearer".

import { CAMPOS_GATILHO, modeloMeta } from "../../src/lib/agenteWhatsappTexto.js";

export const OMNI_URL = "https://api.omni.z-api.io";

/** Botões do convite: a resposta chega no webhook com o texto do botão. */
export const BOTOES_CONVITE = ["Sim, quero receber", "Não quero"];

export class ErroOmni extends Error {
  constructor(status, mensagem) {
    super(mensagem);
    this.status = status;
  }
}

export function clienteOmni({ secretKey, base = OMNI_URL, fetch: f = fetch }) {
  if (!secretKey) throw new ErroOmni(400, "Falta a Secret Key do Omni (aba Agente WhatsApp → Conexão).");
  const raiz = String(base || OMNI_URL).replace(/\/+$/, "");
  async function chamar(metodo, caminho, corpo) {
    const resposta = await f(`${raiz}${caminho}`, {
      method: metodo,
      headers: { Authorization: `Bearer ${secretKey}`, "Content-Type": "application/json" },
      body: corpo === undefined ? undefined : JSON.stringify(corpo),
    });
    const texto = await resposta.text().catch(() => "");
    let json = null;
    try { json = texto ? JSON.parse(texto) : null; } catch { /* não-JSON */ }
    if (!resposta.ok) {
      const motivo = json?.message || json?.error?.message || json?.error || texto.slice(0, 300) || `HTTP ${resposta.status}`;
      throw new ErroOmni(resposta.status, typeof motivo === "string" ? motivo : JSON.stringify(motivo));
    }
    return json;
  }
  return {
    listarWabas: () => chamar("GET", "/whatsapp/businesses"),
    async listarModelos(waba) {
      const todos = [];
      let depois = null;
      for (let i = 0; i < 50; i++) {
        const q = new URLSearchParams({ limit: "100", ...(depois ? { after: depois } : {}) });
        const r = await chamar("GET", `/whatsapp/businesses/${encodeURIComponent(waba)}/templates?${q}`);
        todos.push(...(r?.data ?? []));
        depois = r?.paging?.cursors?.after;
        if (!depois || !r?.paging?.next) break;
      }
      return todos;
    },
    criarModelo: (waba, modelo) => chamar("POST", `/whatsapp/businesses/${encodeURIComponent(waba)}/templates`, modelo),
    sincronizarStatus: (waba) => chamar("POST", `/whatsapp/businesses/${encodeURIComponent(waba)}/templates/sync`),
    listarWebhooks: (canal) => chamar("GET", `/v1/channels/${encodeURIComponent(canal)}/webhooks`),
    criarWebhook: (canal, webhook) => chamar("POST", `/v1/channels/${encodeURIComponent(canal)}/webhooks`, webhook),
  };
}

/** O corpo da criação de um modelo, no formato do Omni. */
export function corpoDoModelo(m, { botoes = [] } = {}) {
  const corpo = { type: "BODY", text: m.corpo };
  if (m.parametros.length) corpo.example = { body_text: [m.exemplos] };
  const components = [corpo];
  if (botoes.length) components.push({ type: "BUTTONS", buttons: botoes.map((text) => ({ type: "QUICK_REPLY", text })) });
  return {
    name: m.nome,
    category: "UTILITY",
    language: "pt_BR",
    allow_category_change: true,
    parameter_format: "POSITIONAL",
    components,
  };
}

/** Escolhe a WABA: a já gravada, ou a primeira com canal conectado. */
export async function escolherWaba(omni, atual) {
  const wabas = await omni.listarWabas();
  const lista = Array.isArray(wabas) ? wabas : wabas?.data ?? [];
  if (atual && lista.some((w) => String(w.businessId) === String(atual))) return String(atual);
  const escolhida = lista.find((w) => Number(w.connectedCount) > 0) ?? lista[0];
  if (!escolhida) throw new ErroOmni(404, "Nenhuma conta do WhatsApp (WABA) no Omni: conecte o número na Meta Cloud API primeiro.");
  return String(escolhida.businessId);
}

/**
 * Cria na Meta o modelo de cada regra (e do convite) que ainda não existe e
 * lê o status de todos. Devolve o que gravar no banco:
 *   regras:  [{ id, meta_modelo: { atual, aprovado } }]
 *   convite: { atual, aprovado }
 * atual    = o modelo do texto de agora: { nome, parametros, status, motivo, problemas }
 * aprovado = o que o envio usa: o atual, se aprovado; senão o último aprovado.
 */
export async function sincronizarModelos(omni, { waba, regras, conviteTexto, conviteAnterior }) {
  await omni.sincronizarStatus(waba).catch(() => null); // só acelera; se falhar, a lista ainda serve
  const existentes = new Map((await omni.listarModelos(waba)).map((t) => [t.name, t]));
  const criados = [];

  async function garantir(m, extras) {
    if (m.problemas.length) return { nome: m.nome, parametros: m.parametros, status: "INVALIDO", motivo: m.problemas.join(" ") };
    let t = existentes.get(m.nome);
    if (!t) {
      try {
        const r = await omni.criarModelo(waba, corpoDoModelo(m, extras));
        t = { name: m.nome, status: r?.status ?? "PENDING" };
        existentes.set(m.nome, t);
        criados.push(m.nome);
      } catch (e) {
        return { nome: m.nome, parametros: m.parametros, status: "ERRO", motivo: e.message };
      }
    }
    return {
      nome: m.nome, parametros: m.parametros, status: t.status ?? "PENDING",
      motivo: t.rejected_reason && t.rejected_reason !== "NONE" ? t.rejected_reason : null,
      categoria: t.category ?? null,
    };
  }

  const aprovadoAinda = (a) => a?.nome && existentes.get(a.nome)?.status === "APPROVED";
  // `texto` é o da regra quando o modelo foi feito: é o que o histórico mostra.
  const juntar = (atual, anterior, texto) => ({
    atual,
    aprovado: atual.status === "APPROVED"
      ? { nome: atual.nome, parametros: atual.parametros, texto }
      : aprovadoAinda(anterior?.aprovado) ? anterior.aprovado : null,
  });

  const saida = [];
  for (const r of regras) {
    const campos = CAMPOS_GATILHO[r.gatilho] ?? [];
    const m = modeloMeta(r.texto, campos, `cc_${r.gatilho}`);
    saida.push({ id: r.id, meta_modelo: juntar(await garantir(m), r.meta_modelo, r.texto) });
  }
  const mc = modeloMeta(conviteTexto, [], "cc_convite");
  const convite = juntar(await garantir(mc, { botoes: BOTOES_CONVITE }), conviteAnterior, conviteTexto);

  return { regras: saida, convite, criados };
}

/** Cadastra o webhook das respostas no canal, se ainda não houver um para a URL. */
export async function configurarWebhook(omni, { canal, url, token }) {
  const atuais = await omni.listarWebhooks(canal).catch(() => []);
  const lista = Array.isArray(atuais) ? atuais : atuais?.data ?? [];
  const igual = lista.find((w) => String(w.url).split("?")[0] === url.split("?")[0]);
  if (igual) return { criado: false, webhook: igual };
  const webhook = await omni.criarWebhook(canal, {
    url,
    description: "Agente WhatsApp — CVC Hortifruit (respostas ao convite)",
    events: ["MESSAGE_RECEIVED"],
    payloadFormat: "DEFAULT",
    auth: { type: "BEARER", token },
  });
  return { criado: true, webhook };
}
