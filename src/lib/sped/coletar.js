/**
 * Reúne as NF-e de um mês para a escrituração: as emitidas pelo app (XML da
 * Spedy), as notas de entrada que o app emitiu (devolução de venda), as
 * remessas de caixas IFCO (CFOP 5.920) e as
 * recebidas de terceiros (XML guardado em nfe_recebidas, vindo da SEFAZ).
 * Devolve os documentos prontos para os geradores, e os avisos do que ficou
 * de fora (nota sem XML, nota que não deu para ler).
 */

import { ajustesDaEntrada } from "../conferenciaEntrada.js";
import { vencimentoDe } from "../datas.js";
import { numeroDaChave, soDigitos } from "../notas.js";
import { listarNotasRecebidas, obterXmlRecebida } from "../sefaz.js";
import { xmlUrlSpedy } from "../spedy.js";
import { empresaDosXmls, montarDocumentos } from "./escrituracao.js";
import { periodoDoMes } from "./formato.js";

const SEM_NOTAS = [];

/**
 * Toda venda que chegou a ter nota (ou tentativa de nota) — menos as só
 * "consolidadas" na nota de outro pedido —, mais as notas de pedidos
 * apagados (nfe_arquivadas). A mesma nota recuperada por dois aparelhos
 * conta uma vez. Mais recentes primeiro. É a relação da aba Emitidas.
 */
export function notasEmitidasDoApp(dados) {
  const vendasComNota = dados.vendas
    .filter((v) => v.nfeStatus && v.nfeStatus !== "nao_emitida" && v.nfeStatus !== "consolidada");
  // Só a venda que aparece aqui esconde a nota arquivada com o mesmo id: um
  // pedido que voltou a ficar sem nota (ou entrou na nota semanal de outro)
  // guarda o id da Spedy da nota cancelada antiga, e ela sumia daqui.
  const idsVendas = new Set(vendasComNota.map((v) => v.id));
  const spedyDasVendas = new Set(vendasComNota.map((v) => v.spedyId).filter(Boolean));
  const vistas = new Set();
  const arquivadas = (dados.nfe_arquivadas ?? SEM_NOTAS)
    .filter((n) => !idsVendas.has(n.id) && !(n.spedyId && spedyDasVendas.has(n.spedyId)))
    .filter((n) => !n.spedyId || (!vistas.has(n.spedyId) && vistas.add(n.spedyId)))
    .map((n) => ({ ...n, pedidoApagado: true }));
  return [...vendasComNota, ...arquivadas.filter((n) => n.nfeStatus)]
    .sort((a, b) => String(b.nfeEmitidaEm || b.data).localeCompare(String(a.nfeEmitidaEm || a.data))
      || (b.nfeNumero ?? 0) - (a.nfeNumero ?? 0));
}

/** O dia de Aracaju (UTC−3, sem horário de verão) de um instante ISO; data pura passa direto. */
export const diaLocal = (iso) => {
  const s = String(iso ?? "");
  if (s.length <= 10) return s;
  const t = Date.parse(s);
  return Number.isFinite(t) ? new Date(t - 3 * 3600_000).toISOString().slice(0, 10) : s.slice(0, 10);
};

/** Roda `fn` sobre a lista, `lote` por vez. */
async function emLotes(lista, lote, fn) {
  for (let i = 0; i < lista.length; i += lote) {
    await Promise.all(lista.slice(i, i + lote).map(fn));
  }
}

const esperar = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// XMLs já baixados nesta sessão: gerar os três arquivos, ou tentar de novo
// depois de uma falha, só baixa o que ainda falta.
const xmlsBaixados = new Map();

/**
 * O XML da nota na Spedy. Ela limita as requisições (HTTP 429): nesse caso
 * espera — o tempo do Retry-After, ou 2, 4, 8... segundos — e tenta de novo.
 */
export async function xmlDaSpedy(spedyId) {
  if (xmlsBaixados.has(spedyId)) return xmlsBaixados.get(spedyId);
  for (let tentativa = 1; ; tentativa++) {
    const resp = await fetch(xmlUrlSpedy(spedyId));
    if (resp.ok) {
      const xml = await resp.text();
      xmlsBaixados.set(spedyId, xml);
      return xml;
    }
    if (resp.status !== 429 || tentativa >= 6) throw new Error(`HTTP ${resp.status}`);
    const aviso = Number(resp.headers.get("retry-after"));
    await esperar((Number.isFinite(aviso) && aviso > 0 ? Math.min(aviso, 30) : 2 ** tentativa) * 1000);
  }
}

const STATUS_SPEDY = { autorizada: "autorizada", cancelada: "cancelada" };

/**
 * @param {{ dados: object, mes: string, aoProgredir?: (p: {feito:number,total:number}) => void }} p
 * @returns {Promise<{ documentos: Array, empresa: object, avisos: string[], periodo: object }>}
 */
export async function coletarDocumentosDoMes({ dados, mes, aoProgredir }) {
  const periodo = periodoDoMes(mes);
  const de = vencimentoDe(periodo.inicio, -1);
  const ate = vencimentoDe(periodo.fim, 1);
  const naJanela = (dia) => dia >= de && dia <= ate;
  const avisos = [];

  // Fila de tudo que precisa de XML: { rotulo, situacao, baixar, stub }.
  const fila = [];
  const adicionar = (item) => fila.push(item);

  for (const v of notasEmitidasDoApp(dados)) {
    const situacao = STATUS_SPEDY[v.nfeStatus];
    const dia = diaLocal(v.nfeEmitidaEm || v.data);
    if (!situacao || !naJanela(dia)) continue;
    adicionar({
      rotulo: `NF ${v.nfeNumero ?? "?"}`, situacao, origem: "emitida",
      baixar: v.spedyId ? () => xmlDaSpedy(v.spedyId) : null,
      stub: { situacao, chave: v.nfeChave, numero: v.nfeNumero, serie: v.nfeSerie, emissao: dia, emitidaPorNos: true },
    });
  }

  for (const n of dados.notas_entrada ?? SEM_NOTAS) {
    const situacao = STATUS_SPEDY[n.nfeStatus];
    const dia = diaLocal(n.emitidaEm);
    if (n.origem !== "app" || !situacao || !naJanela(dia)) continue;
    adicionar({
      rotulo: `NF de entrada ${n.numero ?? "?"}`, situacao, origem: "entrada",
      baixar: n.spedyId ? () => xmlDaSpedy(n.spedyId) : null,
      stub: { situacao, chave: n.chave, numero: n.numero, serie: n.serie, emissao: dia, emitidaPorNos: true },
    });
  }

  for (const r of dados.remessas ?? SEM_NOTAS) {
    const situacao = STATUS_SPEDY[r.nfeStatus];
    const dia = diaLocal(r.emitidaEm);
    if (!situacao || !naJanela(dia)) continue;
    adicionar({
      rotulo: `NF de remessa ${r.numero ?? "?"}`, situacao, origem: "remessa",
      baixar: r.spedyId ? () => xmlDaSpedy(r.spedyId) : null,
      stub: { situacao, chave: r.chave, numero: r.numero, serie: r.serie, emissao: dia, emitidaPorNos: true },
    });
  }

  // A conferência confirmada de cada nota recebida (código, CFOP e CST de entrada).
  const entradaPorChave = new Map((dados.notas_entrada ?? SEM_NOTAS)
    .filter((n) => n.origem === "sefaz" && n.chave)
    .map((n) => [soDigitos(n.chave), n]));
  const recebidas = await listarNotasRecebidas({ initialDate: periodo.inicio, endDate: periodo.fim });
  for (const n of recebidas) {
    const m = n.manifestation?.status;
    if (m === "unknown" || m === "notPerformed") continue; // não reconhecida: não se escritura
    const { numero, serie } = numeroDaChave(n.accessKey);
    const situacao = n.status === "canceled" ? "cancelada" : n.status === "denied" ? "denegada" : "autorizada";
    adicionar({
      rotulo: `NF recebida ${numero ?? n.accessKey}`, situacao, origem: "recebida",
      baixar: n.isComplete && situacao === "autorizada" ? () => obterXmlRecebida(n.accessKey) : null,
      stub: {
        situacao, chave: n.accessKey, numero, serie, emissao: diaLocal(n.issuedOn), emitidaPorNos: false,
        ajustes: ajustesDaEntrada(entradaPorChave.get(soDigitos(n.accessKey)), dados.produtos),
      },
    });
  }

  const notas = [];
  let feito = 0;
  aoProgredir?.({ feito, total: fila.length });
  // Um por vez: a Spedy recusa (429) quando se pede vários ao mesmo tempo.
  await emLotes(fila, 1, async (item) => {
    let xml = null;
    if (item.baixar) {
      try {
        xml = await item.baixar();
        if (!xml) throw new Error("vazio");
      } catch (e) {
        avisos.push(`${item.rotulo}: não consegui baixar o XML (${e.message}).`);
      }
    } else if (item.situacao === "autorizada") {
      avisos.push(`${item.rotulo}: sem XML completo${item.origem === "recebida" ? " — manifeste a nota na aba Recebidas e busque o XML" : ""}; ficou de fora.`);
    }
    // Cancelada sem XML entra só como cancelada; autorizada sem XML não entra.
    if (xml || item.situacao !== "autorizada") notas.push({ ...item.stub, xml });
    aoProgredir?.({ feito: ++feito, total: fila.length });
  });

  const xmls = notas.map((n) => n.xml).filter(Boolean);
  const empresa =
    empresaDosXmls(notas.filter((n) => n.emitidaPorNos && n.xml).map((n) => n.xml), "emitente")
    ?? empresaDosXmls(xmls, "destinatario");
  if (!empresa) throw new Error("Não achei nenhuma nota com XML neste mês para identificar a empresa.");

  // O dia das notas que o app emitiu, de qualquer mês: data a nota referenciada (C113).
  const emissaoPorChave = new Map();
  for (const v of notasEmitidasDoApp(dados)) {
    if (v.nfeChave) emissaoPorChave.set(soDigitos(v.nfeChave), diaLocal(v.nfeEmitidaEm || v.data));
  }
  for (const n of [...(dados.notas_entrada ?? SEM_NOTAS), ...(dados.remessas ?? SEM_NOTAS)]) {
    if (n.chave && n.emitidaEm) emissaoPorChave.set(soDigitos(n.chave), diaLocal(n.emitidaEm));
  }

  const { documentos, avisos: avisosLeitura } = montarDocumentos({ cnpjEmpresa: empresa.cnpj, notas, emissaoPorChave });
  const doMes = documentos.filter((d) => d.emissao >= periodo.inicio && d.emissao <= periodo.fim);
  return { documentos: doMes, empresa, avisos: [...avisos, ...avisosLeitura], periodo };
}
