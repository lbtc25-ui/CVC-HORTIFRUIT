/**
 * Abre o arquivo do extrato (no navegador) e devolve os movimentos.
 * OFX e CSV são texto; Excel vai pela biblioteca xlsx; PDF, pelo pdf.js —
 * as palavras de cada página são remontadas em linhas pela altura na folha.
 * A interpretação fica em conciliacao.js.
 */

import { lerExtratoTexto, lerTabela, lerTextoExtrato } from "./conciliacao";

/** Banco brasileiro ainda manda OFX/CSV em Windows-1252: tenta UTF-8 e cai nele. */
async function textoDoArquivo(arquivo) {
  const bytes = await arquivo.arrayBuffer();
  const utf8 = new TextDecoder("utf-8").decode(bytes);
  return utf8.includes("�") ? new TextDecoder("windows-1252").decode(bytes) : utf8;
}

let pdfjsPronto = null;
function carregarPdfjs() {
  pdfjsPronto ??= Promise.all([
    import("pdfjs-dist/legacy/build/pdf.mjs"),
    import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url"),
  ]).then(([pdfjs, { default: workerUrl }]) => {
    pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
    return pdfjs;
  });
  return pdfjsPronto;
}

/** Texto do PDF linha a linha (palavras na mesma altura viram uma linha). */
async function textoDoPdf(arquivo) {
  const pdfjs = await carregarPdfjs();
  const doc = await pdfjs.getDocument({ data: new Uint8Array(await arquivo.arrayBuffer()) }).promise;
  const linhas = [];
  for (let p = 1; p <= Math.min(doc.numPages, 60); p++) {
    const pagina = await doc.getPage(p);
    const { items } = await pagina.getTextContent();
    const porAltura = [];
    for (const it of items) {
      if (!it.str?.trim()) continue;
      const y = it.transform[5];
      const x = it.transform[4];
      let grupo = porAltura.find((g) => Math.abs(g.y - y) <= 2.5);
      if (!grupo) { grupo = { y, partes: [] }; porAltura.push(grupo); }
      grupo.partes.push({ x, t: it.str });
    }
    porAltura
      .sort((a, b) => b.y - a.y)
      .forEach((g) => linhas.push(g.partes.sort((a, b) => a.x - b.x).map((q) => q.t).join(" ")));
  }
  return linhas.join("\n");
}

/**
 * @param {File} arquivo
 * @param {number} anoPadrao ano para datas sem ano ("05/10"), comum em PDF
 * @returns {Promise<{ movimentos: object[], formato: string }>}
 */
export async function lerArquivoExtrato(arquivo, anoPadrao = new Date().getFullYear()) {
  const nome = arquivo.name.toLowerCase();
  if (nome.endsWith(".pdf") || arquivo.type === "application/pdf") {
    return { movimentos: lerTextoExtrato(await textoDoPdf(arquivo), anoPadrao), formato: "PDF" };
  }
  if (/\.(xlsx|xls|ods)$/.test(nome)) {
    const XLSX = await import("xlsx");
    const livro = XLSX.read(new Uint8Array(await arquivo.arrayBuffer()), { type: "array", cellDates: true });
    let melhor = [];
    for (const aba of livro.SheetNames) {
      const linhas = XLSX.utils.sheet_to_json(livro.Sheets[aba], { header: 1, raw: true, defval: "" });
      const movs = lerTabela(linhas, anoPadrao);
      if (movs.length > melhor.length) melhor = movs;
    }
    return { movimentos: melhor, formato: "Excel" };
  }
  const texto = await textoDoArquivo(arquivo);
  const formato = /<OFX>|<STMTTRN>/i.test(texto) ? "OFX" : nome.endsWith(".csv") ? "CSV" : "Texto";
  return { movimentos: lerExtratoTexto(texto, anoPadrao), formato };
}
