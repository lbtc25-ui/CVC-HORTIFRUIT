/**
 * Agente de WhatsApp — o que a aba "Agente WhatsApp" lê e grava.
 *
 * As mensagens saem do banco (supabase/migracao-76-agente-whatsapp.sql) e o
 * lembrete de pedido do api/agente-whatsapp.js. Aqui só ficam as chamadas:
 * nada disso funciona no modo demonstração, nem offline — é configuração e
 * histórico do servidor.
 */

import { CAMPOS_GATILHO } from "./agenteWhatsappTexto";
import { supabase } from "./supabase";

/**
 * Os gatilhos das regras: quando a regra é avaliada, as condições que fazem
 * sentido para ele e os campos que o texto pode usar (com um exemplo).
 * Espelha o check de whatsapp_regras.gatilho na migracao-76.
 */
const CONDICOES_PEDIDO = ["origem", "valor_minimo", "kg_minimo", "produtos"];
const CONDICOES_GERAIS = ["dias_semana", "horario"];

export const GATILHOS = {
  pedido_recebido: {
    rotulo: "Pedido recebido pelo link",
    quando: "Assim que o cliente envia o pedido pelo link, antes da conferência.",
    condicoes: [...CONDICOES_GERAIS, "valor_minimo", "kg_minimo", "produtos"],
    campos: CAMPOS_GATILHO.pedido_recebido,
  },
  pedido_confirmado: {
    rotulo: "Pedido confirmado",
    quando: "Pedido lançado pela equipe, ou o do link conferido — só para entrega de hoje em diante.",
    condicoes: [...CONDICOES_GERAIS, ...CONDICOES_PEDIDO],
    campos: CAMPOS_GATILHO.pedido_confirmado,
  },
  pedido_cancelado: {
    rotulo: "Pedido cancelado",
    quando: "O pedido (de hoje em diante) passa para cancelado.",
    condicoes: [...CONDICOES_GERAIS, ...CONDICOES_PEDIDO],
    campos: CAMPOS_GATILHO.pedido_cancelado,
  },
  saiu_entrega: {
    rotulo: "Saiu para entrega",
    quando: "O romaneio dá “Iniciar rota”.",
    condicoes: [...CONDICOES_GERAIS, ...CONDICOES_PEDIDO, "janela_horas"],
    campos: CAMPOS_GATILHO.saiu_entrega,
  },
  entregue: {
    rotulo: "Pedido entregue",
    quando: "O motorista lê o QR da nota na loja.",
    condicoes: [...CONDICOES_GERAIS, ...CONDICOES_PEDIDO, "janela_horas"],
    campos: CAMPOS_GATILHO.entregue,
  },
  promotor_em_loja: {
    rotulo: "Promotor em loja",
    quando: "O promotor marca a chegada na loja (Minha Rota).",
    condicoes: [...CONDICOES_GERAIS, "janela_horas"],
    campos: CAMPOS_GATILHO.promotor_em_loja,
  },
  lembrete_vespera: {
    rotulo: "Lembrete na véspera",
    quando: "Às 15h, para quem costuma pedir amanhã e ainda não pediu (conta da Previsão de Pedidos).",
    condicoes: ["dias_semana", "incluir_irregular"],
    campos: CAMPOS_GATILHO.lembrete_vespera,
  },
  lembrete_atraso: {
    rotulo: "Pedido que não veio",
    quando: "Às 15h, uma vez, para quem passou do dia de sempre sem pedir.",
    condicoes: ["dias_semana", "incluir_irregular"],
    campos: CAMPOS_GATILHO.lembrete_atraso,
  },
};

export const TIPOS_MENSAGEM = {
  ...Object.fromEntries(Object.entries(GATILHOS).map(([k, g]) => [k, g.rotulo])),
  lembrete_pedido: "Lembrete de pedido",
  convite: "Convite",
  confirmacao: "Resposta ao convite",
  resposta: "Cliente respondeu",
  teste: "Teste",
};

/** O que o cliente respondeu ao convite (whatsapp_contatos). */
export const CONSENTIMENTO = {
  aceito: { rotulo: "Aceitou", cor: "#2D6A4F", fundo: "#D8F3DC" },
  perguntado: { rotulo: "Convite sem resposta", cor: "#856404", fundo: "#FFF3CD" },
  recusado: { rotulo: "Não quer receber", cor: "#C62828", fundo: "#FFEBEE" },
  nenhum: { rotulo: "Ainda não convidado", cor: "#4A4A40", fundo: "#F0F0EB" },
};

/** O convite e as respostas a ele: só o texto muda, não se desligam. */
export const MENSAGENS_PERMISSAO = [
  { tipo: "convite", titulo: "Convite (primeira mensagem)",
    quando: "A primeira mensagem para o número de cada cliente. Nenhuma outra sai até ele responder SIM." },
  { tipo: "aceite", titulo: "Resposta ao SIM", quando: "Quando o cliente aceita." },
  { tipo: "recusa", titulo: "Resposta ao NÃO / SAIR", quando: "Quando o cliente recusa, ou manda SAIR depois." },
];

/** Uma regra nova, em branco, para o gatilho. */
export const regraNova = (gatilho = "pedido_confirmado") => ({
  id: null,
  nome: "",
  ativo: true,
  gatilho,
  ordem: null,
  destinatarios: { modo: "todas", redes: [], lojas: [], excluir: [], enviar_para: "loja", copia: [] },
  condicoes: {},
  texto: "",
});

export const STATUS_MENSAGEM = {
  enviando: { rotulo: "Enviando", cor: "#856404", fundo: "#FFF3CD" },
  enviado: { rotulo: "Enviada", cor: "#2D6A4F", fundo: "#D8F3DC" },
  erro: { rotulo: "Erro", cor: "#C62828", fundo: "#FFEBEE" },
  ignorado: { rotulo: "Não enviada", cor: "#4A4A40", fundo: "#F0F0EB" },
  recebido: { rotulo: "Recebida", cor: "#457B9D", fundo: "#E3F0F7" },
};

function banco() {
  if (!supabase) throw new Error("O agente de WhatsApp precisa do Supabase configurado (não funciona no modo demonstração).");
  return supabase;
}

const semMigracao = (erro) =>
  /agente_whatsapp|mensagens_whatsapp|whatsapp_avisos|whatsapp_contatos|whatsapp_regras/.test(erro?.message ?? "") &&
  /does not exist|not find|schema cache/i.test(erro?.message ?? "");

function falha(erro) {
  if (semMigracao(erro)) return new Error("Falta rodar a supabase/migracao-76-agente-whatsapp.sql no Supabase.");
  return new Error(erro?.message || String(erro));
}

async function rpc(nome, args) {
  const { data, error } = await banco().rpc(nome, args);
  if (error) throw falha(error);
  return data;
}

/** Avisa o cabeçalho e a aba quando o agente é ligado/desligado ou configurado. */
export const EVENTO_CONFIG_AGENTE = "agente-whatsapp:config";
export const avisarConfigAgente = (cfg) => window.dispatchEvent(new CustomEvent(EVENTO_CONFIG_AGENTE, { detail: cfg }));

export const lerConfig = () => rpc("agente_whatsapp_config");
export const salvarConfig = (cfg) => rpc("agente_whatsapp_salvar", { cfg });
export const enviarTeste = (numero) => rpc("agente_whatsapp_testar", { numero });
export const conferirStatus = () => rpc("agente_whatsapp_conferir");
export const definirAvisosDaLoja = (loja, recebe) => rpc("agente_whatsapp_loja", { loja, recebe });
export const convidarLoja = (loja) => rpc("agente_whatsapp_convidar", { loja });
export const previaRegra = (regra, loja, campos = {}) => rpc("agente_whatsapp_previa", { regra, loja, campos });

// ─── Regras ─────────────────────────────────────────────────────────────────
// Leitura para sócio e assistente; gravar é só do sócio master (RLS).

const regraDoDB = (r) => ({
  id: r.id, nome: r.nome, ativo: r.ativo, gatilho: r.gatilho, ordem: r.ordem,
  destinatarios: { modo: "todas", redes: [], lojas: [], excluir: [], enviar_para: "loja", copia: [], ...(r.destinatarios ?? {}) },
  condicoes: r.condicoes ?? {},
  texto: r.texto ?? "",
  metaModelo: r.meta_modelo ?? {},
});

export async function listarRegras() {
  const { data, error } = await banco().from("whatsapp_regras").select("*").order("ordem").order("criado_em");
  if (error) throw falha(error);
  return (data ?? []).map(regraDoDB);
}

/** Grava a regra (nova ou existente). Condição vazia não é guardada. */
export async function salvarRegra(regra) {
  const condicoes = Object.fromEntries(Object.entries(regra.condicoes ?? {}).filter(([, v]) =>
    v !== "" && v !== null && v !== undefined && !(Array.isArray(v) && v.length === 0) && v !== "todos"));
  const d = regra.destinatarios ?? {};
  const linha = {
    nome: regra.nome.trim(),
    ativo: regra.ativo !== false,
    gatilho: regra.gatilho,
    ordem: regra.ordem ?? 1000,
    destinatarios: {
      modo: d.modo ?? "todas",
      redes: d.modo === "redes" ? d.redes ?? [] : [],
      lojas: d.modo === "lojas" ? d.lojas ?? [] : [],
      excluir: d.excluir ?? [],
      enviar_para: d.enviar_para ?? "loja",
      copia: (d.copia ?? []).map((n) => String(n).trim()).filter(Boolean),
    },
    condicoes,
    texto: regra.texto,
  };
  const consulta = regra.id
    ? banco().from("whatsapp_regras").update(linha).eq("id", regra.id)
    : banco().from("whatsapp_regras").insert(linha);
  const { data, error } = await consulta.select().single();
  if (error) throw falha(error);
  return regraDoDB(data);
}

export async function excluirRegra(id) {
  const { error } = await banco().from("whatsapp_regras").delete().eq("id", id);
  if (error) throw falha(error);
}

/** Grava a ordem da lista (10, 20, 30…). */
export async function ordenarRegras(ids) {
  for (const [i, id] of ids.entries()) {
    const { error } = await banco().from("whatsapp_regras").update({ ordem: (i + 1) * 10 }).eq("id", id);
    if (error) throw falha(error);
  }
}

export async function listarMensagens(limite = 300) {
  const { data, error } = await banco()
    .from("mensagens_whatsapp")
    .select("id, tipo, regra_id, loja_id, venda_id, destino, texto, status, detalhe, criado_em")
    .order("criado_em", { ascending: false })
    .limit(limite);
  if (error) throw falha(error);
  return data ?? [];
}

/** Lojas com telefone, Enviar/Não enviar e a resposta ao convite. Com `loja`, só ela. */
export async function listarLojasAvisos(loja = null) {
  const linhas = await rpc("agente_whatsapp_lojas", loja ? { so_loja: loja } : {});
  return (linhas ?? []).map((l) => ({
    id: l.id,
    nome: l.nome,
    telefone: l.telefone ?? "",
    doRede: Boolean(l.do_rede),
    ativa: Boolean(l.ativa),
    recebe: l.recebe !== false,
    consentimento: l.consentimento ?? "nenhum",
    perguntadoEm: l.perguntado_em,
    respondidoEm: l.respondido_em,
  })).sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"));
}

/** Chama api/agente-whatsapp.js com o login de quem está usando o app. */
async function chamarAgente(corpo) {
  const { data } = await banco().auth.getSession();
  const token = data?.session?.access_token;
  if (!token) throw new Error("Sessão expirada — entre no app de novo.");
  const resposta = await fetch("/api/agente-whatsapp", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(corpo),
  });
  const texto = await resposta.text().catch(() => "");
  let json = null;
  try { json = texto ? JSON.parse(texto) : null; } catch { /* resposta não-JSON */ }
  if (!resposta.ok) throw new Error(json?.erro || `O servidor respondeu HTTP ${resposta.status}.`);
  return json;
}

/** Lembretes de hoje: simular mostra sem mandar. */
export const lembretesDeHoje = ({ simular = true } = {}) => chamarAgente({ simular });

/** API oficial: cria na Meta os modelos que faltam e atualiza o status. */
export const sincronizarModelosMeta = () => chamarAgente({ acao: "modelos" });

/** API oficial: cadastra o webhook das respostas no canal do Omni. */
export const configurarWebhookOmni = () => chamarAgente({ acao: "webhook" });

/** Situação do modelo da Meta de uma regra, para a lista e o editor. */
export const STATUS_MODELO = {
  APPROVED: { rotulo: "Aprovado pela Meta", cor: "#2D6A4F", fundo: "#D8F3DC" },
  PENDING: { rotulo: "Em análise na Meta", cor: "#856404", fundo: "#FFF3CD" },
  REJECTED: { rotulo: "Reprovado pela Meta", cor: "#C62828", fundo: "#FFEBEE" },
  PAUSED: { rotulo: "Pausado pela Meta", cor: "#C62828", fundo: "#FFEBEE" },
  DISABLED: { rotulo: "Desativado pela Meta", cor: "#C62828", fundo: "#FFEBEE" },
  INVALIDO: { rotulo: "Ajuste o texto", cor: "#C62828", fundo: "#FFEBEE" },
  ERRO: { rotulo: "Erro ao enviar à Meta", cor: "#C62828", fundo: "#FFEBEE" },
  NOVO: { rotulo: "Texto novo: enviar para a Meta", cor: "#457B9D", fundo: "#E3F0F7" },
};
