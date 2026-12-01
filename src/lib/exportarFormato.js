/**
 * Como cada valor de uma tabela de relatório vira texto (PDF), número
 * (Excel) ou campo de CSV. Separado de exportar.js para ser testado no Node
 * sem carregar jsPDF nem SheetJS.
 *
 * Coluna com `tipo` ("moeda", "kg", "litros", "numero", "decimal") e valor
 * numérico: o exportador formata. Valor que já chega como texto (as tabelas
 * antigas mandam "R$ 1.234,56" pronto) passa do jeito que veio. `tipo` pode
 * ser uma função da linha, para uma coluna que mistura moeda e contagem (o
 * resumo do Relatório geral).
 */

const moeda = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const decimal = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 2 });

export const tipoDaCelula = (coluna, linha) => (typeof coluna.tipo === "function" ? coluna.tipo(linha) : coluna.tipo);

const ehNumero = (v) => typeof v === "number" && Number.isFinite(v);

/** O texto que aparece no PDF. */
export function textoDaCelula(valor, tipo) {
  if (valor === null || valor === undefined) return "";
  if (!ehNumero(valor) || !tipo) return String(valor);
  switch (tipo) {
    case "moeda": return moeda.format(valor);
    case "kg": return `${decimal.format(valor)} kg`;
    case "litros": return `${decimal.format(valor)} L`;
    default: return decimal.format(valor);
  }
}

/** Formato de número do Excel por tipo — o valor continua número, dá para somar. */
export const FORMATO_XLSX = {
  moeda: '"R$" #,##0.00;-"R$" #,##0.00',
  kg: '#,##0.00 "kg"',
  litros: '#,##0.00 "L"',
  numero: "#,##0",
  decimal: "#,##0.00",
};

/**
 * Campo de CSV no jeito do Excel brasileiro: separador `;`, vírgula decimal,
 * sem "R$" nem milhar (para o número ser lido como número), aspas quando o
 * texto tem `;`, aspas ou quebra de linha.
 */
export function campoCsv(valor, tipo) {
  if (valor === null || valor === undefined) return "";
  let texto;
  if (ehNumero(valor)) {
    const casas = tipo === "numero" ? 0 : 2;
    texto = (tipo === "numero" && Number.isInteger(valor) ? String(valor) : valor.toFixed(casas)).replace(".", ",");
  } else {
    texto = String(valor);
  }
  return /[;"\r\n]/.test(texto) ? `"${texto.replace(/"/g, '""')}"` : texto;
}

/**
 * O CSV inteiro. Uma tabela só: cabeçalho e linhas. Mais de uma: cada uma
 * com o título numa linha própria e uma linha em branco entre elas — um
 * arquivo só, que abre direto no Excel.
 */
export function montarCsv(tabelas, titulo = "") {
  const linhas = [];
  const varias = tabelas.length > 1;
  if (varias && titulo) linhas.push(campoCsv(titulo), "");
  tabelas.forEach((t, i) => {
    if (i > 0) linhas.push("");
    if (varias) linhas.push(campoCsv(t.titulo ?? t.nome ?? ""));
    linhas.push(t.colunas.map((c) => campoCsv(c.rotulo)).join(";"));
    for (const l of t.linhas) {
      linhas.push(t.colunas.map((c) => campoCsv(l[c.chave], tipoDaCelula(c, l))).join(";"));
    }
  });
  return linhas.join("\r\n") + "\r\n";
}

/** Nome de aba válido e único no Excel: até 31 caracteres, sem []:*?/\ . */
export function nomesDeAba(nomes) {
  const usados = new Set();
  return nomes.map((n, i) => {
    const base = String(n || `Tabela ${i + 1}`).replace(/[[\]:*?/\\]/g, " ").trim().slice(0, 31) || `Tabela ${i + 1}`;
    let nome = base;
    for (let k = 2; usados.has(nome.toLowerCase()); k++) nome = `${base.slice(0, 31 - String(k).length - 1)} ${k}`;
    usados.add(nome.toLowerCase());
    return nome;
  });
}

/** "vendas-2026-11-01-a-2026-11-24" — o período no nome do arquivo. */
export function nomeComPeriodo(base, { de, ate } = {}) {
  if (de && ate) return de === ate ? `${base}-${de}` : `${base}-${de}-a-${ate}`;
  if (de) return `${base}-desde-${de}`;
  if (ate) return `${base}-ate-${ate}`;
  return base;
}
