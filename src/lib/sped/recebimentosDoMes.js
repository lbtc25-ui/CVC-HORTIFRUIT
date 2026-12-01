/**
 * Onde ficam os recebimentos eletrônicos digitados (registro 1601): por mês
 * na tabela `configuracoes` (chave sped_1601_AAAA-MM), para valer em qualquer
 * aparelho; sem nuvem, só neste aparelho (localStorage). As instituições
 * usadas ficam lembradas (sped_1601_instituicoes): no mês novo elas já vêm na
 * lista, só com os valores em branco.
 */

import { lerConfiguracao, salvarConfiguracao } from "../configuracoes";
import { problemasRecebimento, valorDigitado } from "./pagamentosEletronicos";

const CHAVE_MES = (mes) => `sped_1601_${mes}`;
const CHAVE_INSTITUICOES = "sped_1601_instituicoes";

const CAMPOS_INSTITUICAO = ["cnpj", "nome", "codMunicipio", "cidade", "uf", "logradouro", "numero", "complemento", "bairro"];

export const soInstituicao = (r) => Object.fromEntries(CAMPOS_INSTITUICAO.map((c) => [c, r[c] ?? ""]));
export const linhaVazia = () => ({ cnpj: "", nome: "", codMunicipio: "", vendas: "", outros: "" });

const lerLocal = (chave) => {
  try {
    const t = localStorage.getItem(chave);
    return t ? JSON.parse(t) : null;
  } catch {
    return null;
  }
};
const gravarLocal = (chave, valor) => {
  try { localStorage.setItem(chave, JSON.stringify(valor)); } catch { /* sem armazenamento */ }
};

async function ler(chave) {
  const nuvem = await lerConfiguracao(chave);
  return nuvem === undefined || nuvem === null ? lerLocal(chave) : nuvem;
}
async function gravar(chave, valor) {
  gravarLocal(chave, valor);
  return salvarConfiguracao(chave, valor);
}

/** O que já foi informado no mês (ou a lista com as instituições lembradas). `{ mes, linhas, semRecebimento }` */
export async function carregarRecebimentos(mes) {
  const salvo = await ler(CHAVE_MES(mes));
  if (salvo?.linhas) return { mes, linhas: salvo.linhas, semRecebimento: !!salvo.semRecebimento };
  const lembradas = (await ler(CHAVE_INSTITUICOES)) ?? [];
  return { mes, linhas: lembradas.map((i) => ({ ...soInstituicao(i), vendas: "", outros: "" })), semRecebimento: false };
}

/** Grava o mês e lembra as instituições. `true` se foi para a nuvem. */
export async function salvarRecebimentos({ mes, linhas, semRecebimento }) {
  const ok = await gravar(CHAVE_MES(mes), { linhas, semRecebimento });
  const instituicoes = linhas.filter((r) => r.cnpj && r.nome).map(soInstituicao);
  if (instituicoes.length) await gravar(CHAVE_INSTITUICOES, instituicoes);
  return ok;
}

/**
 * O que impede o SPED Fiscal de sair: nenhum recebimento informado sem a
 * confirmação de que não houve, ou uma linha com valor e dado faltando.
 */
export function pendenciaRecebimentos({ linhas, semRecebimento }) {
  const comValor = linhas.filter((r) => valorDigitado(r.vendas) || valorDigitado(r.outros));
  if (!comValor.length && !semRecebimento) {
    return "Informe os recebimentos por Pix, cartão ou boleto do mês (registro 1601), ou marque que não houve nenhum.";
  }
  const ruim = comValor.find((r) => problemasRecebimento(r).length);
  if (ruim) return `Registro 1601 — ${ruim.nome || ruim.cnpj || "instituição"}: ${problemasRecebimento(ruim).join("; ")}.`;
  return "";
}
