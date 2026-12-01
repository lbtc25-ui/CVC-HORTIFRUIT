// Vercel Function — Agente de WhatsApp: lembrete de pedido e, na API
// oficial da Meta (Z-API Omni), os modelos e o webhook.
//
// Os avisos de pedido confirmado, saída, entrega e promotor em loja saem do
// próprio banco, na hora (supabase/migracao-76-agente-whatsapp.sql). Só o
// lembrete fica aqui, porque depende da conta de ritmo da Previsão de Pedidos,
// que é JavaScript (src/lib/previsaoPedidos.js) — assim o agente lembra
// exatamente quem a tela mostra.
//
// Roda uma vez por dia pelo cron da Vercel (vercel.json, 18h UTC = 15h em
// Aracaju): lê vendas, lojas, redes e sinalizações, acha quem está na
// véspera ou passou do dia (api/_lib/lembretesPedido.js) e passa cada um ao
// banco (agente_whatsapp_lembrete). Lá as REGRAS da aba decidem se manda,
// para quem e com que texto; e o envio confere telefone, convite, "não
// enviar", modo teste e não repete.
//
// Variáveis (Vercel → Settings → Environment Variables, SEM prefixo VITE_):
//   SUPABASE_SERVICE_ROLE_KEY   e a URL do projeto (SUPABASE_URL ou VITE_SUPABASE_URL)
//   CRON_SECRET                 a Vercel manda no cron; sem ela o cron é recusado
//
// GET  (cron, Authorization: Bearer <CRON_SECRET>)   atualiza os modelos da Meta
//                                                    (se for o caso) e manda os lembretes
// POST { simular: true }   (login do sócio/assistente) mostra quem receberia, sem mandar
// POST { simular: false }  (login do sócio master)     manda agora
// POST { acao: "modelos" } (sócio master)  cria na Meta os modelos que faltam e
//                                          atualiza o status de todos (api/_lib/omni.js)
// POST { acao: "webhook" } (sócio master)  cadastra no canal do Omni o webhook das
//                                          respostas (WHATSAPP_WEBHOOK_TOKEN)

import crypto from "node:crypto";

import { createClient } from "@supabase/supabase-js";

import { lembretesDoDia } from "./_lib/lembretesPedido.js";
import { clienteOmni, configurarWebhook, escolherWaba, sincronizarModelos } from "./_lib/omni.js";
import { somarDias } from "../src/lib/previsaoPedidos.js";

const JANELA_DIAS = 400; // a previsão olha 120 dias; as sinalizações, o último pedido

class ErroHttp extends Error {
  constructor(status, mensagem) {
    super(mensagem);
    this.status = status;
  }
}

function supabaseAdmin() {
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const chave = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !chave) throw new ErroHttp(500, "SUPABASE_SERVICE_ROLE_KEY (e a URL do Supabase) não configurados no servidor.");
  return createClient(url, chave, { auth: { persistSession: false, autoRefreshToken: false } });
}

async function autorizar(req, admin) {
  const token = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  if (!token) return null;
  const segredo = process.env.CRON_SECRET;
  if (segredo && token.length === segredo.length && crypto.timingSafeEqual(Buffer.from(token), Buffer.from(segredo))) {
    return { cron: true, papel: "cron" };
  }
  const { data, error } = await admin.auth.getUser(token);
  if (error || !data?.user) return null;
  const { data: perfil } = await admin.from("perfis").select("papel, ativo").eq("id", data.user.id).maybeSingle();
  if (!perfil?.ativo || !["socio_master", "assistente_administrativo"].includes(perfil.papel)) return null;
  return { papel: perfil.papel };
}

/** Hoje em Aracaju (a Vercel roda em UTC). */
const hojeEmAracaju = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "America/Maceio", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());

/** Lê todas as linhas, de mil em mil (o limite por consulta do Supabase). */
async function lerTudo(consulta) {
  const linhas = [];
  for (let de = 0; ; de += 1000) {
    const { data, error } = await consulta().range(de, de + 999);
    if (error) throw new ErroHttp(502, `Supabase: ${error.message}`);
    linhas.push(...data);
    if (data.length < 1000) return linhas;
  }
}

async function carregarDados(admin, hoje) {
  const desde = somarDias(hoje, -JANELA_DIAS);
  const [vendas, lojas, redes, sinais] = await Promise.all([
    lerTudo(() => admin.from("vendas").select("id, loja_id, data, status, total, kg_total").gte("data", desde).order("id")),
    lerTudo(() => admin.from("lojas").select("id, rede_id, nome, status, token_pedido").order("id")),
    lerTudo(() => admin.from("redes").select("id, nome, status").order("id")),
    // A tabela só existe com a migracao-56; sem ela, nenhuma sinalização.
    lerTudo(() => admin.from("sinalizacoes_clientes").select("*").order("id")).catch(() => []),
  ]);
  return {
    vendas: vendas.map((v) => ({ id: v.id, lojaId: v.loja_id, data: v.data, status: v.status, total: Number(v.total) || 0, kgTotal: Number(v.kg_total) || 0 })),
    lojas: lojas.map((l) => ({ id: l.id, redeId: l.rede_id, nome: l.nome, status: l.status, tokenPedido: l.token_pedido ?? "" })),
    redes: redes.map((r) => ({ id: r.id, nome: r.nome, status: r.status })),
    sinalizacoes_clientes: sinais.map((s) => ({
      id: s.id, lojaId: s.loja_id, tipo: s.tipo, data: s.data ?? "", motivo: s.motivo ?? "",
      ultimoPedido: s.ultimo_pedido ?? "", encerradaEm: s.encerrada_em ?? null, criadoEm: s.criado_em,
    })),
  };
}

/** Credenciais do Omni, guardadas no banco (schema privado). */
async function dadosMeta(admin) {
  const { data, error } = await admin.rpc("agente_whatsapp_meta");
  if (error) throw new ErroHttp(500, `Rode a supabase/migracao-77-agente-whatsapp-meta.sql (${error.message})`);
  if (data?.provedor !== "omni") throw new ErroHttp(400, "O provedor não é a API oficial (Z-API Omni). Escolha-o em Conexão e salve.");
  if (!data.canal || !data.secretKey) throw new ErroHttp(400, "Preencha o ID do canal e a Secret Key do Omni em Conexão e salve.");
  return data;
}

async function acaoModelos(admin) {
  const meta = await dadosMeta(admin);
  const omni = clienteOmni({ secretKey: meta.secretKey, base: meta.urlBase });
  const waba = await escolherWaba(omni, meta.waba);
  const { data: regras, error } = await admin.from("whatsapp_regras").select("id, gatilho, texto, meta_modelo");
  if (error) throw new ErroHttp(502, `Supabase: ${error.message}`);
  const r = await sincronizarModelos(omni, {
    waba, regras: regras ?? [], conviteTexto: meta.conviteTexto, conviteAnterior: meta.convite,
  });
  const { error: erroGravar } = await admin.rpc("agente_whatsapp_gravar_modelos", { waba, regras: r.regras, convite: r.convite });
  if (erroGravar) throw new ErroHttp(502, `Supabase: ${erroGravar.message}`);
  const contar = (st) => [...r.regras.map((x) => x.meta_modelo.atual), r.convite.atual].filter((a) => a.status === st).length;
  return {
    waba, criados: r.criados.length,
    aprovados: contar("APPROVED"), pendentes: contar("PENDING"), reprovados: contar("REJECTED"),
    invalidos: contar("INVALIDO"), erros: contar("ERRO"),
  };
}

async function acaoWebhook(admin, req) {
  const meta = await dadosMeta(admin);
  const token = process.env.WHATSAPP_WEBHOOK_TOKEN;
  if (!token) throw new ErroHttp(500, "Cadastre WHATSAPP_WEBHOOK_TOKEN na Vercel e publique de novo.");
  const host = req.headers["x-forwarded-host"] || req.headers.host;
  if (!host) throw new ErroHttp(400, "Não foi possível saber o endereço do app.");
  const omni = clienteOmni({ secretKey: meta.secretKey, base: meta.urlBase });
  const r = await configurarWebhook(omni, { canal: meta.canal, url: `https://${host}/api/whatsapp-webhook`, token });
  return { criado: r.criado, url: `https://${host}/api/whatsapp-webhook` };
}

export default async function handler(req, res) {
  try {
    if (!["GET", "POST"].includes(req.method)) throw new ErroHttp(405, "Método não permitido");
    const admin = supabaseAdmin();
    const quem = await autorizar(req, admin);
    if (!quem) throw new ErroHttp(401, "Não autorizado");

    const acao = req.method === "POST" ? req.body?.acao : null;
    if (acao === "modelos" || acao === "webhook") {
      if (quem.papel !== "socio_master") throw new ErroHttp(403, "Só o sócio master mexe nos modelos e no webhook");
      try {
        res.status(200).json(acao === "modelos" ? await acaoModelos(admin) : await acaoWebhook(admin, req));
      } catch (e) {
        throw e instanceof ErroHttp ? e : new ErroHttp(e.status && e.status < 500 ? e.status : 502, `Omni: ${e.message}`);
      }
      return;
    }

    const simular = req.method === "POST" && req.body?.simular !== false;
    if (req.method === "POST" && !simular && quem.papel !== "socio_master") {
      throw new ErroHttp(403, "Só o sócio master manda os lembretes à mão");
    }

    const { data: cfg, error: erroCfg } = await admin.rpc("agente_whatsapp_lembrete_config");
    if (erroCfg) throw new ErroHttp(500, `Rode a supabase/migracao-76-agente-whatsapp.sql (${erroCfg.message})`);

    // No cron, com a API oficial, atualiza o status dos modelos antes (o que a
    // Meta aprovou desde ontem já vale hoje). Falha aqui não impede o lembrete.
    if (quem.cron) await acaoModelos(admin).catch(() => null);

    const hoje = hojeEmAracaju();
    const ligados = new Set(cfg?.gatilhos ?? []);
    const dados = await carregarDados(admin, hoje);
    // Só quem tem regra de lembrete ligada para o tipo; o resto as regras decidem.
    const candidatos = lembretesDoDia(dados, hoje, { urlApp: cfg?.urlApp ?? "" })
      .filter((l) => ligados.has(`lembrete_${l.tipo}`));

    // Simulação: o banco diz, regra a regra, o que mandaria (sem mandar).
    // Com o agente desligado também só simula.
    const soSimular = simular || !cfg?.ativo;
    const lembretes = [];
    let enviados = 0;
    let barrados = 0;
    for (const l of candidatos) {
      const { data, error } = await admin.rpc("agente_whatsapp_lembrete", {
        loja: l.lojaId, esperado: l.esperado, tipo_lembrete: l.tipo, campos: l.campos,
        regularidade: l.regularidade, simular: soSimular,
      });
      if (error) throw new ErroHttp(502, `Supabase: ${error.message}`);
      const envios = Array.isArray(data) ? data : [];
      if (!envios.length) barrados += 1;
      else enviados += envios.length;
      if (soSimular) for (const e of envios) lembretes.push({ ...e, lojaId: l.lojaId, loja: l.nome, tipo: l.tipo });
    }

    res.status(200).json({
      hoje, ativo: Boolean(cfg?.ativo), simulado: soSimular, candidatos: candidatos.length,
      enviados, barrados, lembretes,
    });
  } catch (erro) {
    res.status(erro.status || 500).json({ erro: erro.message || String(erro) });
  }
}
