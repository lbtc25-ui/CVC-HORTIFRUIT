/**
 * Bloco 1 do SPED Fiscal: registro 1010 (indicadores) e registro 1601
 * (operações com instrumentos de pagamento eletrônico — Pix, cartão, boleto,
 * transferência recebidos por banco, maquininha ou carteira digital).
 *
 * O 1601 é obrigatório quando a empresa recebeu por esses meios no mês: a
 * SEFAZ cruza o valor com o que os bancos e as instituições de pagamento
 * declaram a ela (DIMP). Uma linha por instituição de pagamento (e
 * intermediador, quando houver: marketplace, por exemplo), com:
 *
 *   TOT_VS      vendas de mercadoria (campo do ICMS, isentas e imunes incluídas);
 *   TOT_ISS     serviços do campo do ISS;
 *   TOT_OUTROS  o resto que entrou pela instituição (não é venda nem serviço).
 *
 * A instituição (e o intermediador) precisa estar no 0150 — o gerador junta
 * os participantes daqui aos das notas.
 *
 * O app não sabe por onde o cliente pagou: os valores vêm do extrato ou do
 * relatório de recebimentos de cada banco/instituição e são digitados na tela
 * de Arquivos Fiscais.
 */

import { cnpjValido } from "../cadastro.js";
import { arred, dec } from "./formato.js";
import { linha } from "./sped.js";

const soDigitos = (v) => String(v ?? "").replace(/\D/g, "");

/** Valor digitado: "1.200,50", "1200,50", "1200.50", "1.200" ou número. Vazio/negativo = 0. */
export const valorDigitado = (v) => {
  if (typeof v === "number") return Number.isFinite(v) && v > 0 ? arred(v) : 0;
  const s = String(v ?? "").trim().replace(/^R\$\s*/i, "").replace(/\s/g, "");
  const normal = s.includes(",") ? s.replace(/\./g, "").replace(",", ".")
    : /^\d{1,3}(\.\d{3})+$/.test(s) ? s.replace(/\./g, "") : s;
  const n = Number(normal);
  return Number.isFinite(n) && n > 0 ? arred(n) : 0;
};
const valor = valorDigitado;

/** Linha da tela ainda sem nada digitado (a instituição lembrada do mês anterior conta como vazia). */
const semValor = (r) => !valor(r.vendas) && !valor(r.servicos) && !valor(r.outros);

/**
 * O que impede a linha de entrar no arquivo. Linha sem valor nenhum não é
 * problema: fica de fora (instituição sem recebimento no mês).
 */
export function problemasRecebimento(r) {
  if (semValor(r)) return [];
  const erros = [];
  if (!cnpjValido(r.cnpj)) erros.push("CNPJ da instituição inválido");
  if (!String(r.nome ?? "").trim()) erros.push("falta o nome da instituição");
  if (soDigitos(r.codMunicipio).length !== 7) erros.push("falta o município (código IBGE) — use “Buscar” no CNPJ");
  if (!String(r.logradouro ?? "").trim()) erros.push("falta o endereço — use “Buscar” no CNPJ");
  if (r.intermediadorCnpj && !cnpjValido(r.intermediadorCnpj)) erros.push("CNPJ do intermediador inválido");
  return erros;
}

const participante = (cnpj, dados) => ({
  cnpj,
  nome: String(dados.nome ?? "").trim(),
  ie: "",
  codMunicipio: soDigitos(dados.codMunicipio),
  logradouro: dados.logradouro ?? "",
  numero: dados.numero ?? "",
  complemento: dados.complemento ?? "",
  bairro: dados.bairro ?? "",
});

/**
 * As linhas digitadas viram os 1601 (somados por instituição + intermediador)
 * e os participantes que o 0150 precisa. Linha sem valor fica de fora; linha
 * com problema também, e vira aviso.
 *
 * @param {Array<{cnpj, nome, codMunicipio, logradouro, numero, complemento, bairro,
 *   vendas, servicos, outros, intermediadorCnpj?, intermediadorNome?, intermediador?}>} lista
 */
export function montarRecebimentos(lista = []) {
  const grupos = new Map();
  const participantes = new Map();
  const avisos = [];
  for (const r of lista) {
    if (semValor(r)) continue;
    const problemas = problemasRecebimento(r);
    if (problemas.length) {
      avisos.push(`Registro 1601 — ${r.nome || r.cnpj || "instituição sem nome"}: ${problemas.join("; ")}. Ficou de fora.`);
      continue;
    }
    const ip = soDigitos(r.cnpj);
    const it = soDigitos(r.intermediadorCnpj);
    if (!participantes.has(ip)) participantes.set(ip, participante(ip, r));
    if (it && !participantes.has(it)) {
      participantes.set(it, participante(it, { nome: r.intermediadorNome, ...(r.intermediador ?? {}) }));
    }
    const chave = `${ip}|${it}`;
    const g = grupos.get(chave) ?? { ip, it, vendas: 0, servicos: 0, outros: 0 };
    g.vendas = arred(g.vendas + valor(r.vendas));
    g.servicos = arred(g.servicos + valor(r.servicos));
    g.outros = arred(g.outros + valor(r.outros));
    grupos.set(chave, g);
  }
  const registros = [...grupos.values()].map((g) =>
    linha("1601", g.ip, g.it, dec(g.vendas), dec(g.servicos), dec(g.outros)));
  const total = arred([...grupos.values()].reduce((s, g) => s + g.vendas + g.servicos + g.outros, 0));
  return { registros, participantes, avisos, total };
}

/**
 * 1010 — obrigatório sempre que o bloco 1 existe. Só IND_CART ("houve
 * operação com instrumento de pagamento eletrônico", o 1601) é decidido aqui;
 * os demais (exportação, combustível, energia, GIAF...) não se aplicam a uma
 * distribuidora de hortifrúti e vão "N" — o contador ajusta se for o caso.
 * A partir de 2023 (leiaute 017) o registro ganhou o 14º campo,
 * IND_REST_RESSARC_COMPL_ICMS.
 */
export function reg1010({ ano, pagamentoEletronico }) {
  const campos = ["N", "N", "N", "N", "N", "N", pagamentoEletronico ? "S" : "N", "N", "N", "N", "N", "N"];
  if (Number(ano) >= 2023) campos.push("N");
  return linha("1010", ...campos);
}
