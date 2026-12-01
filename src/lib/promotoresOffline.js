/**
 * Modo offline do app do promotor (tela "Minha Rota").
 *
 * O promotor passa o dia na rua, e o sinal cai dentro de mercado, em
 * estacionamento coberto, entre uma antena e outra. Sem isto, cada foto ou
 * "Concluir parada" sem internet virava um erro na tela e o trabalho parava.
 *
 * Como funciona:
 *   - A última leitura das rotas e ações do promotor fica guardada no
 *     aparelho (store «cache»). Sem internet, a tela abre a partir dela.
 *   - Cada ação do promotor (iniciar rota, foto, concluir parada, continuar
 *     rota hoje, concluir ação) entra numa fila (store «fila») — a foto vai
 *     junto, em bytes — e é aplicada na hora sobre a cópia, para a tela andar
 *     como se tivesse internet.
 *   - Com conexão, a fila sobe em ordem (FIFO): a foto de chegada antes da
 *     de antes, as três antes de concluir a parada. A hora gravada é a de
 *     quando o promotor agiu, não a do envio; o caminho da foto também é
 *     decidido na hora, para um reenvio não duplicar o arquivo.
 *
 * Banco IndexedDB próprio («cvc-hortifruit-promotor»), separado do banco do
 * resto do app: o promotor não usa aquelas coleções, e assim um aparelho
 * compartilhado com o gestor não mistura as duas coisas.
 */

import {
  MSG_JA_CONTINUADA,
  caminhoFotoAcao,
  caminhoFotoParada,
  concluirAcao,
  concluirParada,
  continuarRotaHoje,
  ehErroDeRede,
  enviarFotoParada,
  iniciarRota,
  localizacaoAtual,
  minhasAcoes,
  minhasRotas,
} from "./promotores";
import { alvoDaOp, aplicarFila } from "./promotoresFila";

const DB_NOME = "cvc-hortifruit-promotor";
const DB_VERSAO = 1;

/** Depois de tantas recusas do servidor (não de rede), a operação para de bloquear a fila. */
export const MAX_TENTATIVAS = 5;

const INTERVALO_ENVIO = 30_000;

// Prazos de rede. Com sinal fraco (barrinhas na tela, mas nada passa) o
// celular se diz online e a requisição simplesmente não volta — sem prazo,
// a tela ficava em "Enviando…" para sempre e a fila travava atrás dela.
const PRAZO_LEITURA = 12_000;
const PRAZO_FOTO = 90_000;
const PRAZO_ENVIO = 25_000;
const PRAZO_GPS = 8_000;

/**
 * Rejeita com erro "de rede" se `promessa` não terminar em `ms`. A requisição
 * abandonada pode ainda chegar ao servidor — e tudo que a fila envia é
 * idempotente (foto com caminho fixo, updates com os mesmos valores).
 */
function comPrazo(promessa, ms) {
  let timer;
  const prazo = new Promise((_, reject) => {
    timer = setTimeout(
      () => reject(Object.assign(new Error("A internet está muito lenta — tentando de novo depois."), { rede: true })),
      ms
    );
  });
  return Promise.race([promessa, prazo]).finally(() => clearTimeout(timer));
}

// ─── IndexedDB ──────────────────────────────────────────────────────────────

let promessaDB = null;

function abrirDB() {
  if (promessaDB) return promessaDB;
  promessaDB = new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("Este navegador não guarda dados offline (IndexedDB indisponível)."));
      return;
    }
    const req = indexedDB.open(DB_NOME, DB_VERSAO);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("cache")) db.createObjectStore("cache");
      if (!db.objectStoreNames.contains("fila")) {
        db.createObjectStore("fila", { keyPath: "id", autoIncrement: true });
      }
    };
    req.onsuccess = () => {
      req.result.onversionchange = () => req.result.close();
      resolve(req.result);
    };
    req.onerror = () => reject(req.error);
    req.onblocked = () =>
      reject(new Error("O app está aberto em outra aba com uma versão antiga. Feche as demais abas e recarregue."));
  }).catch((err) => {
    promessaDB = null;
    throw err;
  });
  return promessaDB;
}

async function operar(store, modo, fn) {
  const db = await abrirDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([store], modo);
    let resultado;
    const req = fn(tx.objectStore(store));
    if (req) req.onsuccess = () => { resultado = req.result; };
    tx.oncomplete = () => resolve(resultado);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

const chaveCache = (promotorId) => `rotas:${promotorId}`;

async function lerCache(promotorId) {
  return (await operar("cache", "readonly", (os) => os.get(chaveCache(promotorId)))) ?? null;
}

async function gravarCache(promotorId, valor) {
  await operar("cache", "readwrite", (os) => os.put(valor, chaveCache(promotorId)));
}

async function lerFila(promotorId) {
  const itens = (await operar("fila", "readonly", (os) => os.getAll())) ?? [];
  return itens
    .filter((op) => !promotorId || op.promotorId === promotorId)
    .sort((a, b) => a.id - b.id);
}

async function adicionarOp(op) {
  await operar("fila", "readwrite", (os) => os.add({ ...op, tentativas: 0, erro: null, criadoEm: new Date().toISOString() }));
}

async function gravarOp(op) {
  await operar("fila", "readwrite", (os) => os.put(op));
}

async function apagarOp(id) {
  await operar("fila", "readwrite", (os) => os.delete(id));
}

// ─── Estado observável (contador de pendências na tela) ────────────────────

let estado = { pendentes: 0, falhas: 0, enviando: false, erro: null, ultimoEnvio: null };
const ouvintes = new Set();

function definirEstado(patch) {
  estado = { ...estado, ...patch };
  for (const fn of ouvintes) fn(estado);
}

export function observarFilaPromotor(fn) {
  ouvintes.add(fn);
  fn(estado);
  return () => ouvintes.delete(fn);
}

async function atualizarContadores(promotorId) {
  const fila = await lerFila(promotorId);
  definirEstado({
    pendentes: fila.filter((op) => op.tentativas < MAX_TENTATIVAS).length,
    falhas: fila.filter((op) => op.tentativas >= MAX_TENTATIVAS).length,
  });
  return fila;
}

// ─── Leitura ────────────────────────────────────────────────────────────────

const semConexao = () => typeof navigator !== "undefined" && navigator.onLine === false;

/**
 * Rotas e ações do promotor, com o que ainda está na fila já aplicado.
 *
 * Com internet, lê do servidor e atualiza a cópia do aparelho; sem internet
 * (ou se a leitura cair por rede), usa a cópia. `offline: true` avisa a tela
 * de que o que aparece é a cópia, de `atualizadoEm`.
 *
 * A fila é lida ANTES do servidor: uma operação enviada no meio do caminho
 * pode aparecer nos dois lados — e aplicá-la de novo não muda nada — mas
 * nunca fica de fora dos dois.
 */
export async function carregarMinhaRota(promotorId) {
  const fila = await lerFila(promotorId);

  let base = null;
  let offline = false;
  let erroRede = null;

  if (!semConexao()) {
    try {
      const rotas = await comPrazo(minhasRotas(promotorId), PRAZO_LEITURA);
      const acoes = await comPrazo(minhasAcoes(promotorId), PRAZO_LEITURA).catch((err) => {
        if (err?.rede || ehErroDeRede(err)) throw err;
        return [];
      });
      base = { rotas, acoes, atualizadoEm: new Date().toISOString() };
      await gravarCache(promotorId, base).catch(() => {});
    } catch (err) {
      if (!(err?.rede || ehErroDeRede(err))) throw err;
      erroRede = err;
    }
  }

  if (!base) {
    base = await lerCache(promotorId);
    offline = true;
    if (!base) {
      throw Object.assign(
        new Error(
          erroRede
            ? "Sem conexão com o servidor e nenhuma cópia da rota guardada neste aparelho. Abra o app com internet uma vez para ele guardar sua rota."
            : "Sem internet e nenhuma cópia da rota guardada neste aparelho. Abra o app com internet uma vez para ele guardar sua rota."
        ),
        { rede: true }
      );
    }
  }

  // Lida de novo: uma operação registrada enquanto a leitura acima esperava a
  // rede também tem de aparecer (senão a tela "desfaz" a foto recém-tirada).
  // Uma enviada nesse meio-tempo segue valendo pela leitura de antes.
  const depois = await lerFila(promotorId);
  const ids = new Set(fila.map((op) => op.id));
  const todas = [...fila, ...depois.filter((op) => !ids.has(op.id))].sort((a, b) => a.id - b.id);

  await atualizarContadores(promotorId);
  return { ...aplicarFila(base, todas), offline, atualizadoEm: base.atualizadoEm };
}

/**
 * Só o que está no aparelho (cópia + fila), sem tocar na rede — é o que a
 * tela mostra logo depois de cada ação do promotor, para nunca esperar a
 * internet. `null` se ainda não há cópia guardada.
 */
export async function carregarLocal(promotorId) {
  const [base, fila] = await Promise.all([lerCache(promotorId), lerFila(promotorId)]);
  await atualizarContadores(promotorId);
  if (!base) return null;
  return { ...aplicarFila(base, fila), atualizadoEm: base.atualizadoEm };
}

// ─── Registro das ações do promotor ─────────────────────────────────────────

async function registrar(op) {
  await adicionarOp(op);
  await atualizarContadores(op.promotorId);
  // Tenta subir já; sem internet, fica para quando ela voltar.
  enviarFilaPromotor(op.promotorId).catch(() => {});
}

export async function registrarInicioRota(promotorId, rotaId) {
  await registrar({ tipo: "iniciarRota", promotorId, rotaId, em: new Date().toISOString() });
}

export async function registrarContinuarHoje(promotorId, rotaId, hoje) {
  await registrar({ tipo: "continuarHoje", promotorId, rotaId, hoje, em: new Date().toISOString() });
}

export async function registrarConclusaoParada(promotorId, paradaId) {
  await registrar({ tipo: "concluirParada", promotorId, paradaId, em: new Date().toISOString() });
}

/** Foto da parada: guarda os bytes no aparelho até conseguir subir. */
export async function registrarFotoParada(promotorId, paradaId, arquivo, tipoFoto) {
  const em = new Date().toISOString();
  // A localização vem do GPS, que funciona sem internet. Só a da chegada conta.
  // Prazo próprio: no iPhone, o pedido de permissão pode ficar pendurado.
  const geo = tipoFoto === "chegada"
    ? await Promise.race([localizacaoAtual(), new Promise((r) => setTimeout(() => r(null), PRAZO_GPS))])
    : undefined;
  await registrar({
    tipo: "foto",
    promotorId,
    paradaId,
    tipoFoto,
    em,
    geo: geo ?? null,
    caminho: caminhoFotoParada(promotorId, paradaId, tipoFoto, arquivo),
    // ArrayBuffer em vez de Blob: Safari antigo do iPhone falha ao guardar Blob no IndexedDB.
    bytes: await arquivo.arrayBuffer(),
    mime: arquivo.type || "image/jpeg",
  });
}

export async function registrarConclusaoAcao(promotorId, acaoId, arquivo, observacao) {
  await registrar({
    tipo: "concluirAcao",
    promotorId,
    acaoId,
    observacao: observacao?.trim() || "",
    em: new Date().toISOString(),
    caminho: caminhoFotoAcao(promotorId, acaoId, arquivo),
    bytes: await arquivo.arrayBuffer(),
    mime: arquivo.type || "image/jpeg",
  });
}

// ─── Envio ──────────────────────────────────────────────────────────────────

const arquivoDaOp = (op) => new Blob([op.bytes], { type: op.mime || "image/jpeg" });

async function executarOp(op) {
  switch (op.tipo) {
    case "iniciarRota":
      return iniciarRota(op.rotaId, { em: op.em });
    case "continuarHoje":
      try {
        return await continuarRotaHoje(op.rotaId, op.hoje);
      } catch (err) {
        // Já passou para hoje (ou o gestor fez isso antes): nada a enviar.
        if (String(err?.message) === MSG_JA_CONTINUADA) return undefined;
        throw err;
      }
    case "foto":
      return enviarFotoParada(op.paradaId, arquivoDaOp(op), op.tipoFoto, { caminho: op.caminho, em: op.em, geo: op.geo });
    case "concluirParada":
      return concluirParada(op.paradaId, { em: op.em });
    case "concluirAcao":
      return concluirAcao(op.acaoId, arquivoDaOp(op), op.observacao, { caminho: op.caminho, em: op.em });
    default:
      throw new Error(`Operação desconhecida: ${op.tipo}`);
  }
}

let emAndamento = null;

/**
 * Sobe a fila, em ordem. Queda de rede interrompe a rodada (tenta de novo
 * depois, sem gastar tentativa). Recusa do servidor conta tentativa; depois
 * de MAX_TENTATIVAS a operação fica guardada com o erro e para de bloquear —
 * mas as seguintes do mesmo alvo (a parada daquela foto, por exemplo)
 * esperam, para não concluir uma parada sem a foto.
 *
 * @returns {Promise<number>} quantas operações subiram
 */
export function enviarFilaPromotor(promotorId) {
  if (emAndamento) return emAndamento;
  if (semConexao()) return Promise.resolve(0);

  emAndamento = (async () => {
    definirEstado({ enviando: true });
    let enviadas = 0;
    const travados = new Set();
    try {
      for (const op of await lerFila(promotorId)) {
        const alvo = alvoDaOp(op);
        if (op.tentativas >= MAX_TENTATIVAS || travados.has(alvo)) {
          travados.add(alvo);
          continue;
        }
        try {
          await comPrazo(executarOp(op), op.bytes ? PRAZO_FOTO : PRAZO_ENVIO);
          await apagarOp(op.id);
          enviadas++;
        } catch (err) {
          if (err?.rede || ehErroDeRede(err)) {
            definirEstado({ erro: null });
            break; // sem conexão: o resto espera a próxima rodada
          }
          await gravarOp({ ...op, tentativas: op.tentativas + 1, erro: String(err?.message ?? err) });
          definirEstado({ erro: String(err?.message ?? err) });
          travados.add(alvo);
        }
      }
      if (enviadas) definirEstado({ ultimoEnvio: new Date().toISOString() });
      const fila = await atualizarContadores(promotorId);
      if (!fila.some((op) => op.erro)) definirEstado({ erro: null });
      if (enviadas) for (const fn of aoEnviar) fn(enviadas);
      return enviadas;
    } finally {
      definirEstado({ enviando: false });
      emAndamento = null;
    }
  })();

  return emAndamento;
}

/** Devolve as operações recusadas à fila para tentar de novo. */
export async function reativarFalhasPromotor(promotorId) {
  for (const op of await lerFila(promotorId)) {
    if (op.tentativas >= MAX_TENTATIVAS) await gravarOp({ ...op, tentativas: 0, erro: null });
  }
  await atualizarContadores(promotorId);
  return enviarFilaPromotor(promotorId);
}

const aoEnviar = new Set();

/**
 * Liga o envio automático: quando a internet volta, quando o app volta do
 * segundo plano e a cada 30 s. `aoSubir` é chamado depois de cada rodada que
 * enviou algo (a tela recarrega do servidor).
 */
export function iniciarEnvioAutomatico(promotorId, aoSubir) {
  if (typeof window === "undefined") return () => {};
  if (aoSubir) aoEnviar.add(aoSubir);

  const rodar = () => enviarFilaPromotor(promotorId).catch(() => {});
  const aoVoltar = () => {
    if (document.visibilityState === "visible") rodar();
  };

  window.addEventListener("online", rodar);
  document.addEventListener("visibilitychange", aoVoltar);
  const timer = setInterval(rodar, INTERVALO_ENVIO);
  atualizarContadores(promotorId).catch(() => {});
  rodar();

  return () => {
    if (aoSubir) aoEnviar.delete(aoSubir);
    window.removeEventListener("online", rodar);
    document.removeEventListener("visibilitychange", aoVoltar);
    clearInterval(timer);
  };
}
