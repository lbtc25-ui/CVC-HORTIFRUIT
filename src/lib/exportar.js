/**
 * Exportação de relatórios — .xlsx e PDF, montados no navegador a partir dos
 * dados já carregados no app. Nada sai para um servidor: o arquivo nasce e
 * baixa no próprio aparelho.
 *
 * As bibliotecas entram por import dinâmico — só quem clica em "Exportar"
 * paga o peso delas no download; o resto do app nem carrega.
 *
 * Sobre o pacote `xlsx` (SheetJS): o npm mostra um aviso de segurança alto
 * (ReDoS e "prototype pollution") sem correção publicada. Os dois problemas
 * vivem no caminho de LEITURA de um arquivo (`XLSX.read`/`readFile`), que
 * este módulo nunca chama — aqui só se GERA planilha a partir de dados que
 * já são do próprio app (`json_to_sheet` + `writeFile`), nunca se abre um
 * .xlsx de fora. Decisão registrada, revisitar se o pacote publicar correção.
 */
import { EMPRESA } from "./empresa";

import { FORMATO_XLSX, montarCsv, nomesDeAba, textoDaCelula, tipoDaCelula } from "./exportarFormato.js";

/**
 * @typedef {{ chave: string, rotulo: string, tipo?: string|((linha: object) => string) }} Coluna
 * @typedef {{ nome?: string, titulo?: string, colunas: Coluna[], linhas: object[] }} Tabela
 *   `nome` é o nome da aba no Excel; `titulo`, o subtítulo no PDF e no CSV.
 *   Coluna com `tipo` e valor numérico: o exportador formata (ver exportarFormato.js).
 */

/**
 * @param {string} nomeArquivo sem extensão
 * @param {Tabela[]} planilhas uma aba por entrada
 */
export async function exportarXlsx(nomeArquivo, planilhas) {
  const XLSX = await import("xlsx");
  const livro = XLSX.utils.book_new();
  const nomes = nomesDeAba(planilhas.map((p) => p.nome ?? p.titulo));
  planilhas.forEach(({ colunas, linhas }, i) => {
    const matriz = [
      colunas.map((c) => c.rotulo),
      ...linhas.map((linha) => colunas.map((c) => linha[c.chave] ?? "")),
    ];
    const aba = XLSX.utils.aoa_to_sheet(matriz);
    // Número fica número (dá para somar no Excel), só com a máscara do tipo.
    linhas.forEach((linha, l) => colunas.forEach((c, k) => {
      const formato = FORMATO_XLSX[tipoDaCelula(c, linha)];
      const celula = aba[XLSX.utils.encode_cell({ r: l + 1, c: k })];
      if (formato && celula && celula.t === "n") celula.z = formato;
    }));
    aba["!cols"] = colunas.map((c, k) => ({
      wch: Math.min(48, Math.max(String(c.rotulo).length, ...matriz.slice(1, 200).map((r) => String(r[k] ?? "").length)) + 2),
    }));
    XLSX.utils.book_append_sheet(livro, aba, nomes[i]);
  });
  XLSX.writeFile(livro, `${nomeArquivo}.xlsx`);
}

/**
 * @param {string} nomeArquivo sem extensão
 * @param {string} titulo cabeçalho do PDF
 * @param {Tabela[]} tabelas uma tabela por entrada, cada uma com seu subtítulo opcional
 */
export async function exportarPdf(nomeArquivo, titulo, tabelas) {
  const [{ default: jsPDF }, { default: autoTable }] = await Promise.all([
    import("jspdf"),
    import("jspdf-autotable"),
  ]);

  // Tabela larga (muitas colunas) cabe melhor com a folha deitada.
  const maisColunas = Math.max(0, ...tabelas.map((t) => t.colunas.length));
  const doc = new jsPDF({ orientation: maisColunas > 7 ? "landscape" : "portrait" });
  doc.setFontSize(14);
  doc.text(titulo, 14, 16);
  doc.setFontSize(9.5);
  doc.setTextColor(130);
  doc.text(`${EMPRESA.razaoSocial} · CNPJ ${EMPRESA.cnpj} · gerado em ${new Date().toLocaleDateString("pt-BR")}`, 14, 22);

  let y = 30;
  for (const { titulo: subtitulo, colunas, linhas } of tabelas) {
    // Título e cabeçalho não ficam sozinhos no pé da página.
    if (y > doc.internal.pageSize.getHeight() - 45) {
      doc.addPage();
      y = 16;
    }
    if (subtitulo) {
      doc.setFontSize(11);
      doc.setTextColor(40);
      doc.text(subtitulo, 14, y);
      y += 5;
    }
    const alinhar = Object.fromEntries(colunas.map((c, k) => [k, c.tipo ? { halign: "right" } : {}]));
    autoTable(doc, {
      startY: y,
      head: [colunas.map((c) => c.rotulo)],
      body: linhas.length
        ? linhas.map((linha) => colunas.map((c) => textoDaCelula(linha[c.chave], tipoDaCelula(c, linha))))
        : [[{ content: "Nada no período.", colSpan: colunas.length, styles: { textColor: 140, halign: "center" } }]],
      styles: { fontSize: 8.5 },
      headStyles: { fillColor: [45, 106, 79] },
      columnStyles: alinhar,
      // O cabeçalho de coluna numérica acompanha os valores, à direita.
      didParseCell: (celula) => {
        if (celula.section === "head" && colunas[celula.column.index]?.tipo) celula.cell.styles.halign = "right";
      },
      margin: { left: 14, right: 14 },
    });
    y = doc.lastAutoTable.finalY + 10;
  }

  doc.save(`${nomeArquivo}.pdf`);
}

/**
 * CSV separado por ponto e vírgula, com BOM — o Excel em português abre com
 * acento e coluna certos, e qualquer sistema contábil lê.
 *
 * @param {string} nomeArquivo sem extensão
 * @param {string} titulo
 * @param {Tabela[]} tabelas
 */
export async function exportarCsv(nomeArquivo, titulo, tabelas) {
  const blob = new Blob(["\uFEFF", montarCsv(tabelas, titulo)], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${nomeArquivo}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Os formatos que o menu "Exportar" oferece, na ordem dos botões. */
export const FORMATOS_EXPORTACAO = [
  { valor: "xlsx", rotulo: "Excel (.xlsx)" },
  { valor: "pdf", rotulo: "PDF" },
  { valor: "csv", rotulo: "CSV" },
];

/**
 * Um relatório em qualquer formato.
 * @param {"xlsx"|"pdf"|"csv"} formato
 * @param {{ arquivo: string, titulo: string, tabelas: Tabela[] }} relatorio
 */
export function exportarRelatorio(formato, { arquivo, titulo, tabelas }) {
  if (formato === "xlsx") return exportarXlsx(arquivo, tabelas);
  if (formato === "pdf") return exportarPdf(arquivo, titulo, tabelas);
  if (formato === "csv") return exportarCsv(arquivo, titulo, tabelas);
  throw new Error(`Formato desconhecido: ${formato}`);
}

/**
 * Romaneio impresso: uma linha por nota, largura da página inteira, com o QR
 * alternando de lado a cada linha — esquerda, direita, esquerda, direita —
 * em vez de ficar sempre grudado na mesma borda (layout pedido à mão pelo
 * usuário). A altura de cada linha não é fixa: cada página distribui suas
 * linhas pelo espaço vertical inteiro disponível, até um teto razoável —
 * assim um romaneio de poucas paradas usa a folha toda em vez de ficar
 * espremido no topo com o resto da página em branco.
 *
 * Duas notas do mesmo estabelecimento viram UMA parada no papel (mesma
 * loja, mesma parada física) — por isso `paradas` já chega agrupado por
 * `cliente`, com uma ou mais `notas` dentro. Quando há mais de uma, o
 * cabeçalho da parada aparece uma vez só e cada nota entra logo abaixo, com
 * seu próprio QR — o motorista ainda escaneia cada uma separadamente.
 *
 * `viagem` > 1 identifica qual das viagens desse veículo no dia é esta —
 * quando o mesmo caminhão sai duas vezes no mesmo dia (2ª carga), cada
 * viagem tem seu próprio romaneio, marcado no cabeçalho e no nome do arquivo.
 *
 * @param {{ veiculo: string, motorista: string, data: string, viagem?: number,
 *   paradas: { cliente: string, notas: { numero: number|string, itens: string, kg: string, total: string, qr: string }[] }[] }} romaneio
 */
export async function exportarRomaneioPdf({ veiculo, motorista, data, paradas, viagem = 1, atualizado = null, carga = null }) {
  const { default: jsPDF } = await import("jspdf");
  const doc = new jsPDF();

  const margemEsq = 14;
  const margemDir = 196;
  const inicioDaPagina = 40;
  const finalDaPagina = 285;
  const alturaDisponivel = finalDaPagina - inicioDaPagina;

  const alturaMinima = 20;
  const alturaMaxima = 40;
  const larguraQrBase = 16;
  const alturaCabecalhoGrupoBase = 6;

  const desenharCabecalho = () => {
    doc.setFontSize(15);
    doc.setTextColor(30);
    doc.text(EMPRESA.nomeNoApp, margemEsq, 16);
    doc.setFontSize(10);
    doc.setTextColor(90);
    // `atualizado` = hora em que a rota mexida gerou este papel de novo, pra o
    // motorista não confundir com o romaneio anterior.
    doc.text(`Romaneio · ${data}${atualizado ? `  ·  ATUALIZADO às ${atualizado}` : ""}`, margemEsq, 23);
    doc.text(`Veículo: ${veiculo}${viagem > 1 ? `  ·  ${viagem}ª viagem` : ""}${motorista ? `  ·  Motorista: ${motorista}` : ""}${carga ? `  ·  Carga: ${carga}` : ""}`, margemEsq, 29);
    doc.setDrawColor(220);
    doc.line(margemEsq, 34, margemDir, 34);
  };

  // Achata `paradas` (já agrupada por loja) numa lista de linhas pro papel:
  // um cabeçalho (só quando a parada tem mais de uma nota) seguido de uma
  // linha por nota, cada uma com seu próprio QR.
  const linhas = [];
  paradas.forEach((p, indiceParada) => {
    const mescladas = p.notas.length > 1;
    if (mescladas) linhas.push({ tipo: "cabecalho", cliente: p.cliente, indiceParada, totalNotas: p.notas.length });
    p.notas.forEach((nota) => linhas.push({ tipo: "nota", nota, cliente: p.cliente, indiceParada, mescladas }));
  });

  // Divide em páginas usando a altura mínima como referência (o cabeçalho de
  // um grupo mesclado pesa menos que uma linha de nota) — cada página, uma
  // vez fechada, estica suas linhas para ocupar o espaço vertical sobrando.
  const pesoLinha = (l) => (l.tipo === "cabecalho" ? 0.4 : 1);
  const capacidadePorPagina = alturaDisponivel / alturaMinima;
  const paginas = [];
  let paginaAtual = [];
  let pesoAtual = 0;
  linhas.forEach((l) => {
    if (pesoAtual + pesoLinha(l) > capacidadePorPagina && paginaAtual.length > 0) {
      paginas.push(paginaAtual);
      paginaAtual = [];
      pesoAtual = 0;
    }
    paginaAtual.push(l);
    pesoAtual += pesoLinha(l);
  });
  paginas.push(paginaAtual);

  paginas.forEach((itensDaPagina, indicePagina) => {
    if (indicePagina > 0) doc.addPage();
    desenharCabecalho();

    const pesoTotal = itensDaPagina.reduce((s, l) => s + pesoLinha(l), 0) || 1;
    const alturaLinha = Math.min(alturaMaxima, alturaDisponivel / pesoTotal);
    const escala = alturaLinha / alturaMinima;
    const larguraQr = Math.min(28, larguraQrBase * escala);
    const alturaCabecalhoGrupo = alturaCabecalhoGrupoBase * escala;

    let y = inicioDaPagina;
    // Conta só linhas de nota (não o cabeçalho de grupo) pra alternar o QR.
    let numeroLinhaImpressa = 0;
    itensDaPagina.forEach((l) => {
      if (l.tipo === "cabecalho") {
        doc.setFontSize(Math.min(15, 10.5 * escala));
        doc.setTextColor(30);
        doc.text(`${l.indiceParada + 1}. ${l.cliente} — ${l.totalNotas} notas nesta parada`, margemEsq, y + 4 * escala);
        y += alturaCabecalhoGrupo;
        return;
      }

      const { nota, cliente, indiceParada, mescladas } = l;
      const qrNaDireita = numeroLinhaImpressa % 2 === 1;
      numeroLinhaImpressa += 1;
      const xQr = qrNaDireita ? margemDir - larguraQr : margemEsq;
      const textoX = qrNaDireita ? margemEsq : margemEsq + larguraQr + 6;
      const larguraTexto = qrNaDireita ? margemDir - larguraQr - 6 - margemEsq : margemDir - textoX;
      const rotulo = mescladas ? `Pedido #${nota.numero}` : `${indiceParada + 1}. Pedido #${nota.numero} — ${cliente}`;

      doc.addImage(nota.qr, "PNG", xQr, y, larguraQr, larguraQr);

      doc.setFontSize(Math.min(15, 10.5 * escala));
      doc.setTextColor(30);
      doc.text(rotulo, textoX, y + 5 * escala);

      doc.setFontSize(Math.min(12, 8.5 * escala));
      doc.setTextColor(90);
      const itensLinhas = doc.splitTextToSize(nota.itens || "—", larguraTexto).slice(0, 2);
      doc.text(itensLinhas, textoX, y + 10.5 * escala);

      doc.setFontSize(Math.min(11, 8 * escala));
      doc.setTextColor(130);
      doc.text(`${nota.kg} · ${nota.total}`, textoX, y + alturaLinha - 2.5 * escala);

      doc.setDrawColor(235);
      doc.line(margemEsq, y + alturaLinha, margemDir, y + alturaLinha);

      y += alturaLinha;
    });
  });

  doc.save(`romaneio-${data}${viagem > 1 ? `-viagem${viagem}` : ""}${atualizado ? `-atualizado-${atualizado.replace(":", "h")}` : ""}.pdf`);
}

