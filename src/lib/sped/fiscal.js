/**
 * SPED Fiscal (EFD ICMS/IPI) — arquivo auxiliar.
 *
 * Leva o bloco 0 (abertura, participantes, unidades e produtos), o bloco C
 * (C100 nota, C110/C113 nota referenciada — a venda devolvida —, C170 itens,
 * C190 resumo por CST/CFOP/alíquota), o bloco 1 (1010
 * e 1601, os recebimentos por pagamento eletrônico) e o bloco 9; os demais
 * blocos vão vazios (sem movimento). O programa do contador importa e
 * completa com a apuração do ICMS (bloco E), inventário (H) e os dados dele (0100).
 */

import { inscricaoMunicipalDe } from "../empresa.js";
import { cadastros } from "./escrituracao.js";
import { dataSped } from "./formato.js";
import { montarRecebimentos, reg1010 } from "./pagamentosEletronicos.js";
import { bloco, bloco9, blocosVazios, c100, c110c113, c170, c190s, linha, reg0150, reg0190, reg0200, reg0450, textoDoArquivo } from "./sped.js";

/**
 * Leiaute do arquivo (COD_VER do 0000) pelo ano do período: 018 em 2024,
 * 019 em 2025, 020 em 2026... A conferir a cada virada de ano no Guia Prático.
 */
export const versaoLeiauteFiscal = (ano) => String(Math.max(Number(ano) - 2006, 1)).padStart(3, "0");

/**
 * @param {object} p
 * @param {object} p.empresa    emitente do XML (cnpj, nome, ie, uf, codMunicipio, cep, logradouro...)
 * @param {{inicio:string, fim:string}} p.periodo
 * @param {Array} p.documentos  de montarDocumentos
 * @param {Array} [p.recebimentosEletronicos]  por instituição de pagamento (ver pagamentosEletronicos.js)
 * @returns {{ linhas: string[], registros: number, avisos: string[], totalEletronico: number }}
 */
export function gerarSpedFiscal({ empresa, periodo, documentos, recebimentosEletronicos = [] }) {
  const { itens, unidades, participantes } = cadastros(documentos);
  const recebimentos = montarRecebimentos(recebimentosEletronicos);
  // A instituição de pagamento do 1601 precisa estar no 0150.
  for (const [cod, p] of recebimentos.participantes) if (!participantes.has(cod)) participantes.set(cod, p);

  const zero = [
    linha("0000", versaoLeiauteFiscal(periodo.inicio.slice(0, 4)), "0", dataSped(periodo.inicio), dataSped(periodo.fim),
      empresa.nome, empresa.cnpj, "", empresa.uf, empresa.ie, empresa.codMunicipio,
      empresa.im || inscricaoMunicipalDe(empresa.cnpj), "", "A", "1"),
  ];
  const cadastro0 = [
    linha("0005", empresa.fantasia || empresa.nome, empresa.cep, empresa.logradouro, empresa.numero, empresa.complemento,
      empresa.bairro, empresa.fone, "", ""),
    ...[...participantes.values()].map(reg0150),
    ...[...unidades].map(reg0190),
    ...[...itens.values()].map((i) => reg0200(i, { cest: true })),
    // O texto do C110 (nota referenciada) precisa estar cadastrado no 0450.
    ...(documentos.some((d) => d.situacao === "00" && d.referenciadas?.length) ? [reg0450()] : []),
  ];

  const docs = [];
  for (const d of documentos) {
    docs.push(c100(d, periodo));
    if (d.situacao !== "00") continue;
    docs.push(...c110c113(d));
    for (const i of d.itens) {
      docs.push(c170(i, {
        pis: { cst: i.pis.cst, base: i.pis.base, aliquota: i.pis.aliquota, valor: i.pis.valor, quantidadeBase: i.pis.quantidadeBase, aliquotaQuantidade: i.pis.aliquotaQuantidade },
        cofins: { cst: i.cofins.cst, base: i.cofins.base, aliquota: i.cofins.aliquota, valor: i.cofins.valor, quantidadeBase: i.cofins.quantidadeBase, aliquotaQuantidade: i.cofins.aliquotaQuantidade },
        abatimento: true,
      }));
    }
    docs.push(...c190s(d));
  }

  // Bloco 1: o 1010 é obrigatório sempre; o 1601 vai quando houve recebimento
  // por Pix, cartão, boleto etc. (IND_CART = S no 1010).
  const um = [
    reg1010({ ano: periodo.inicio.slice(0, 4), pagamentoEletronico: recebimentos.registros.length > 0 }),
    ...recebimentos.registros,
  ];

  // Ordem do leiaute: 0, B, C, D, E, G, H, K, 1, 9 — os sem movimento vão vazios.
  const linhas = [
    ...bloco("0", cadastro0, zero),
    ...blocosVazios(["B"]),
    ...bloco("C", docs),
    ...blocosVazios(["D", "E", "G", "H", "K"]),
    ...bloco("1", um),
  ];
  const todas = [...linhas, ...bloco9(linhas)];
  return { linhas: textoDoArquivo(todas), registros: todas.length, avisos: recebimentos.avisos, totalEletronico: recebimentos.total };
}
