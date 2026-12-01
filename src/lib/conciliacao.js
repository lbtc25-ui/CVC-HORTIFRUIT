/**
 * Conciliação bancária: o extrato do banco contra o que está lançado no app.
 *
 * 1. Ler o extrato — OFX (o melhor: todo banco exporta), CSV/Excel ou o texto
 *    de um PDF — e virar uma lista de movimentos { data, valor, descricao }.
 *    Valor positivo é entrada (crédito); negativo é saída (débito).
 * 2. Tirar do histórico o CNPJ/CPF de quem pagou ou recebeu (o PIX e a TED
 *    trazem) e o nome.
 * 3. Casar cada movimento com o que o app já sabe:
 *      entradas → vendas (o cliente tem CNPJ na ficha da loja ou da rede);
 *      saídas   → programação de pagamentos (boletos), despesas, folha,
 *                 compras de fruta e abastecimentos (o CNPJ do fornecedor
 *                 vem das notas recebidas).
 *
 * Ordem do casamento (cada lançamento é usado uma vez só):
 *   - vínculo feito à mão pelo usuário (vale sempre);
 *   - mesmo valor + mesmo CNPJ/nome          → conciliado;
 *   - vários pedidos do mesmo cliente somando o valor (a rede que paga a
 *     semana de uma vez)                      → conciliado (agrupado);
 *   - mesmo CNPJ/nome, valor diferente        → divergente (mostra a diferença);
 *   - mesmo valor, data perto, sem CNPJ/nome  → provável (confirmar);
 *   - o resto                                 → sem lançamento.
 * E o contrário: o que está no app, no período, sem movimento no extrato.
 *
 * Tudo aqui é conta pura (sem tela, sem rede) — ver conciliacao.test.mjs.
 */

import { cnpjValido, cpfValido } from "./cadastro.js";
import { contaDoPedido } from "./fechamentoCds.js";
import { vencimentoDe } from "./datas.js";

const soDigitos = (v) => String(v ?? "").replace(/\D/g, "");
const centavos = (n) => Math.round((Number(n) || 0) * 100);
const DIA = 86_400_000;

/** Dias entre duas datas ISO (sempre positivo). */
export function diasEntre(a, b) {
  if (!a || !b) return Infinity;
  const ms = (iso) => {
    const [y, m, d] = String(iso).slice(0, 10).split("-").map(Number);
    return Date.UTC(y, m - 1, d);
  };
  return Math.abs(Math.round((ms(a) - ms(b)) / DIA));
}

// ─── Números e datas como os bancos escrevem ────────────────────────────────

/**
 * "1.234,56" · "-1.234,56" · "1.234,56-" · "1.234,56 D" · "R$ 10,00" ·
 * "1234.56" · "(10,00)". Devolve número com sinal ou null.
 */
export function lerValor(bruto) {
  if (typeof bruto === "number") return Number.isFinite(bruto) ? bruto : null;
  let t = String(bruto ?? "").trim().toUpperCase();
  if (!t) return null;
  let negativo = false;
  if (/^\(.*\)$/.test(t)) { negativo = true; t = t.slice(1, -1); }
  if (/(^-|-$|\sD$|^D\s|[0-9]D$)/.test(t)) negativo = true;
  t = t.replace(/R\$|\s|[CD]$|^[CD]|\+/g, "").replace(/^-|-$/g, "");
  if (!/^[\d.,]+$/.test(t) || !/\d/.test(t)) return null;
  const ultVirgula = t.lastIndexOf(",");
  const ultPonto = t.lastIndexOf(".");
  if (ultVirgula >= 0 && ultPonto >= 0) {
    // O separador que vem por último é o decimal.
    t = ultVirgula > ultPonto ? t.replace(/\./g, "").replace(",", ".") : t.replace(/,/g, "");
  } else if (ultVirgula >= 0) {
    t = t.replace(/\./g, "").replace(",", ".");
  } else if (ultPonto >= 0 && /^\d{1,3}(\.\d{3})+$/.test(t)) {
    t = t.replace(/\./g, ""); // "1.234" = mil duzentos e trinta e quatro
  }
  const n = Number(t);
  if (!Number.isFinite(n)) return null;
  return negativo ? -n : n;
}

/**
 * "31/10/2026" · "31/10/26" · "31-10-2026" · "2026-10-31" · "20261031" ·
 * "31/10" (com o ano dado) · Date · número de série do Excel.
 */
export function lerData(bruto, anoPadrao = new Date().getFullYear()) {
  if (bruto instanceof Date && !Number.isNaN(bruto.getTime())) {
    return `${bruto.getFullYear()}-${String(bruto.getMonth() + 1).padStart(2, "0")}-${String(bruto.getDate()).padStart(2, "0")}`;
  }
  if (typeof bruto === "number" && bruto > 20000 && bruto < 80000) {
    // Série do Excel (dias desde 30/12/1899).
    return new Date(Date.UTC(1899, 11, 30) + Math.round(bruto) * DIA).toISOString().slice(0, 10);
  }
  const t = String(bruto ?? "").trim();
  const montar = (a, m, d) => {
    const ano = Number(a) < 100 ? 2000 + Number(a) : Number(a);
    const mes = Number(m);
    const dia = Number(d);
    if (!(mes >= 1 && mes <= 12 && dia >= 1 && dia <= 31 && ano >= 1990 && ano <= 2100)) return null;
    return `${ano}-${String(mes).padStart(2, "0")}-${String(dia).padStart(2, "0")}`;
  };
  let m = t.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return montar(m[1], m[2], m[3]);
  m = t.match(/^(\d{4})(\d{2})(\d{2})/);
  if (m) return montar(m[1], m[2], m[3]);
  m = t.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})\b/);
  if (m) return montar(m[3], m[2], m[1]);
  m = t.match(/^(\d{1,2})[/.-](\d{1,2})(?!\d|[/.-]\d)/);
  if (m) return montar(anoPadrao, m[2], m[1]);
  return null;
}

// ─── CNPJ/CPF e nome no histórico ───────────────────────────────────────────

/**
 * CNPJs e CPFs (só dígitos) escritos no texto. Formatado vale sempre; número
 * corrido só vale se os dígitos verificadores baterem — senão um número de
 * documento qualquer viraria CNPJ.
 */
export function documentosNoTexto(texto) {
  const achados = new Set();
  const t = String(texto ?? "");
  for (const m of t.matchAll(/\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}/g)) achados.add(soDigitos(m[0]));
  for (const m of t.matchAll(/\d{3}\.\d{3}\.\d{3}-\d{2}/g)) achados.add(soDigitos(m[0]));
  for (const m of t.matchAll(/(?<!\d)(\d{14}|\d{11})(?!\d)/g)) {
    const d = m[1];
    if ((d.length === 14 && cnpjValido(d)) || (d.length === 11 && cpfValido(d))) achados.add(d);
  }
  return [...achados];
}

/** Palavras do extrato e de razão social que não identificam ninguém. */
const PALAVRAS_VAZIAS = new Set([
  "PIX", "TED", "DOC", "TEF", "RECEBIDO", "RECEBIDA", "RECEB", "REC", "ENVIADO", "ENVIADA", "ENV", "TRANSF", "TRANSFERENCIA",
  "PAGAMENTO", "PAGTO", "PGTO", "PAG", "BOLETO", "TITULO", "COBRANCA", "CREDITO", "DEBITO", "CRED", "DEB", "AUT", "AUTOMATICO",
  "LTDA", "EIRELI", "EPP", "MEI", "S/A", "SA", "COMERCIO", "COMERCIAL", "IND", "INDUSTRIA", "SERVICOS", "SERV",
  "DE", "DA", "DO", "DAS", "DOS", "E", "EM", "PARA", "CIA", "COM", "ME", "CONTA", "CORRENTE", "BANCO", "AG", "CC",
  "OUTRA", "OUTRO", "TITULARIDADE", "MESMA", "INTERNET", "MOBILE", "APP", "QRCODE", "QR", "CODE", "DINAMICO", "ESTATICO",
  "SUPERMERCADO", "SUPERMERCADOS", "MERCADO", "MERCADINHO", "ATACADO", "ATACAREJO", "DISTRIBUIDORA", "FILIAL", "LOJA",
]);

/** Palavras de um nome, sem acento, maiúsculas, sem as vazias. */
export function palavrasDoNome(texto) {
  return String(texto ?? "")
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9 ]/g, " ")
    .split(/\s+/)
    .filter((p) => p.length >= 3 && !/^\d+$/.test(p) && !PALAVRAS_VAZIAS.has(p));
}

/** Quanto dois nomes se parecem, de 0 a 1 (palavras em comum ÷ palavras do menor). */
export function semelhancaNome(a, b) {
  const pa = new Set(palavrasDoNome(a));
  const pb = new Set(palavrasDoNome(b));
  if (!pa.size || !pb.size) return 0;
  let comum = 0;
  for (const p of pa) if (pb.has(p)) comum++;
  // Uma palavra só em comum precisa ser comprida (evita "SAO", "NOVA").
  if (comum === 1 && ![...pa].some((p) => pb.has(p) && p.length >= 5)) return 0;
  return comum / Math.min(pa.size, pb.size);
}

// ─── Leitura do extrato ─────────────────────────────────────────────────────

/** Palavras que, num extrato sem sinal, indicam saída de dinheiro. */
const CARA_DE_SAIDA = /\b(ENVIAD[OA]|PAGAMENTO|PAGTO|PGTO|PAG\b|DEBITO|DEB\b|TARIFA|SAQUE|COMPRA|TRANSF(ERENCIA)? ENVIADA|IOF|JUROS|EMPRESTIMO|PARCELA|APLICACAO|CESTA)/;

const normalizarTexto = (t) => String(t ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase();

function finalizar(movimentos) {
  // id estável: a mesma linha do mesmo extrato dá sempre o mesmo id, para os
  // vínculos feitos à mão sobreviverem a recarregar o arquivo.
  const vistos = new Map();
  return movimentos
    .filter((m) => m.data && Number.isFinite(m.valor) && m.valor !== 0)
    .map((m) => {
      const descricao = String(m.descricao ?? "").replace(/\s+/g, " ").trim();
      const base = `${m.data}|${centavos(m.valor)}|${descricao.slice(0, 60)}`;
      const n = (vistos.get(base) ?? 0) + 1;
      vistos.set(base, n);
      const documentos = [...new Set([...(m.documento ? [soDigitos(m.documento)].filter((d) => d.length === 11 || d.length === 14) : []), ...documentosNoTexto(descricao)])];
      return { id: `${base}|${n}`, data: m.data, valor: Math.round(m.valor * 100) / 100, descricao, documentos };
    })
    .sort((a, b) => a.data.localeCompare(b.data));
}

/** Linhas de saldo não são movimento. */
const ehSaldo = (texto) => /\bSALDO\b|SDO\s|S A L D O/.test(normalizarTexto(texto));

/** OFX (SGML ou XML) — o formato que todo banco exporta. */
export function lerOfx(texto) {
  const campo = (bloco, tag) => {
    const m = bloco.match(new RegExp(`<${tag}>([^<\\r\\n]*)`, "i"));
    return m ? m[1].trim() : "";
  };
  const movimentos = [];
  for (const m of String(texto).matchAll(/<STMTTRN>([\s\S]*?)(?=<\/STMTTRN>|<STMTTRN>|<\/BANKTRANLIST>)/gi)) {
    const bloco = m[1];
    const valor = lerValor(campo(bloco, "TRNAMT"));
    const descricao = [campo(bloco, "NAME"), campo(bloco, "MEMO")].filter(Boolean).join(" ");
    if (ehSaldo(descricao)) continue;
    movimentos.push({ data: lerData(campo(bloco, "DTPOSTED")), valor, descricao, documento: "" });
  }
  return finalizar(movimentos);
}

/** Separa um CSV (vírgula, ponto e vírgula ou tab), com aspas. */
export function dividirCsv(texto) {
  const linhas = String(texto).replace(/^\uFEFF/, "").split(/\r?\n/).filter((l) => l.trim());
  const amostra = linhas.slice(0, 10).join("\n");
  const sep = [";", "\t", ","].map((s) => [s, amostra.split(s).length]).sort((a, b) => b[1] - a[1])[0][0];
  return linhas.map((linha) => {
    const celulas = [];
    let atual = "";
    let aspas = false;
    for (let i = 0; i < linha.length; i++) {
      const c = linha[i];
      if (c === '"') {
        if (aspas && linha[i + 1] === '"') { atual += '"'; i++; } else aspas = !aspas;
      } else if (c === sep && !aspas) { celulas.push(atual); atual = ""; } else atual += c;
    }
    celulas.push(atual);
    return celulas.map((x) => x.trim());
  });
}

const casa = (titulo, ...padroes) => padroes.some((p) => p.test(titulo));

/**
 * Tabela (CSV ou Excel) → movimentos. Acha a linha de títulos (Data, Histórico,
 * Valor / Crédito e Débito, CNPJ…). Sem títulos, adivinha pela cara das células.
 */
export function lerTabela(linhas, anoPadrao) {
  const tabela = linhas.map((l) => (Array.isArray(l) ? l : []));
  let cab = -1;
  let col = {};
  for (let i = 0; i < Math.min(tabela.length, 40); i++) {
    const t = tabela[i].map((c) => normalizarTexto(c).trim());
    const achar = (...p) => t.findIndex((x) => x && casa(x, ...p));
    const data = achar(/^DATA/, /^DT\b/, /LANCAMENTO$/, /^DATE/);
    const valor = achar(/^VALOR/, /^VLR/, /^AMOUNT/, /^QUANTIA/);
    const credito = achar(/CREDITO/, /ENTRADA/);
    const debito = achar(/DEBITO/, /SAIDA/);
    if (data >= 0 && (valor >= 0 || (credito >= 0 && debito >= 0))) {
      cab = i;
      col = {
        data, valor, credito: valor >= 0 ? -1 : credito, debito: valor >= 0 ? -1 : debito,
        descricao: achar(/HISTORICO/, /DESCRI/, /^LANCAMENTO/, /MEMO/, /DETALHE/, /COMPLEMENTO/, /TITULO/),
        extra: [achar(/NOME/, /FAVORECIDO/, /PAGADOR/, /REMETENTE/, /DESTINATARIO/, /CONTRAPARTE/)].filter((x) => x >= 0),
        documento: achar(/CNPJ/, /CPF/, /DOCUMENTO DO/, /^DOC\.? ?(DO|CONTRA)/),
        tipo: achar(/^TIPO$/, /^D\/C$/, /^C\/D$/, /NATUREZA/),
      };
      break;
    }
  }
  const movimentos = [];
  if (cab >= 0) {
    for (const linha of tabela.slice(cab + 1)) {
      const descricao = [col.descricao, ...col.extra].filter((x) => x >= 0).map((x) => linha[x]).filter(Boolean).join(" ");
      if (ehSaldo(descricao)) continue;
      let valor;
      if (col.valor >= 0) valor = lerValor(linha[col.valor]);
      else {
        const c = lerValor(linha[col.credito]);
        const d = lerValor(linha[col.debito]);
        valor = c ? Math.abs(c) : d ? -Math.abs(d) : null;
      }
      if (valor !== null && col.tipo >= 0) {
        const tipo = normalizarTexto(linha[col.tipo]);
        if (/^D|DEB|SAIDA/.test(tipo)) valor = -Math.abs(valor);
        else if (/^C|CRED|ENTRADA/.test(tipo)) valor = Math.abs(valor);
      }
      movimentos.push({ data: lerData(linha[col.data], anoPadrao), valor, descricao, documento: col.documento >= 0 ? linha[col.documento] : "" });
    }
    return finalizar(movimentos);
  }
  // Sem títulos: data é a primeira célula com cara de data; valor, a primeira
  // com cara de dinheiro depois dela; descrição, o texto mais comprido.
  for (const linha of tabela) {
    const iData = linha.findIndex((c) => lerData(c, anoPadrao));
    if (iData < 0) continue;
    const resto = linha.slice(iData + 1);
    const iValor = resto.findIndex((c) => typeof c === "number" || /\d[.,]\d{2}\s*[-CD]?$/.test(String(c).trim()));
    if (iValor < 0) continue;
    const textos = resto.filter((c) => typeof c === "string" && /[A-Za-z]/.test(c));
    const descricao = textos.sort((a, b) => b.length - a.length)[0] ?? "";
    if (ehSaldo(descricao)) continue;
    movimentos.push({ data: lerData(linha[iData], anoPadrao), valor: lerValor(resto[iValor]), descricao, documento: "" });
  }
  return finalizar(movimentos);
}

const DINHEIRO = /(?:R\$\s*)?\(?-?\d{1,3}(?:\.\d{3})*,\d{2}\)?(?:\s?[-+]|\s?[CD](?![A-Za-z]))?/g;

/**
 * Texto de extrato em PDF, linha a linha. Cada banco desenha de um jeito; a
 * regra geral: linha que começa com data é um movimento, o primeiro valor em
 * dinheiro é o do movimento (o último, quando há dois, costuma ser o saldo),
 * e as linhas seguintes sem valor completam o histórico — é ali que muitos
 * bancos escrevem o nome e o CNPJ de quem pagou.
 */
export function lerTextoExtrato(texto, anoPadrao) {
  const movimentos = [];
  let dataAtual = null;
  let ultimo = null;
  for (const bruta of String(texto).split(/\r?\n/)) {
    const linha = bruta.replace(/\s+/g, " ").trim();
    if (!linha) continue;
    const mData = linha.match(/^(\d{1,2}[/.-]\d{1,2}(?:[/.-]\d{2,4})?)\b\s*/);
    const data = mData ? lerData(mData[1], anoPadrao) : null;
    const corpo = data ? linha.slice(mData[0].length) : linha;
    const valores = [...corpo.matchAll(DINHEIRO)];
    if (data) dataAtual = data;
    if (!valores.length) {
      // Continuação do histórico do movimento anterior.
      if (ultimo && !data && !ehSaldo(linha) && corpo.length < 120) ultimo.descricao += ` ${corpo}`;
      else if (data) ultimo = null;
      continue;
    }
    const descricao = corpo.slice(0, valores[0].index).trim() || corpo.replace(DINHEIRO, "").trim();
    if (ehSaldo(descricao) || !dataAtual) { ultimo = null; continue; }
    let valor = lerValor(valores[0][0]);
    if (valor === null) continue;
    const temSinal = /[-()]|[CD]$/.test(valores[0][0].trim());
    if (!temSinal && valor > 0 && CARA_DE_SAIDA.test(normalizarTexto(descricao))) valor = -valor;
    ultimo = { data: dataAtual, valor, descricao, documento: "" };
    movimentos.push(ultimo);
  }
  return finalizar(movimentos);
}

/** Escolhe o leitor pelo conteúdo do arquivo de texto (OFX ou CSV). */
export function lerExtratoTexto(texto, anoPadrao) {
  if (/<OFX>|<STMTTRN>/i.test(texto)) return lerOfx(texto);
  const tabela = lerTabela(dividirCsv(texto), anoPadrao);
  return tabela.length ? tabela : lerTextoExtrato(texto, anoPadrao);
}

// ─── O que o app sabe ───────────────────────────────────────────────────────

/**
 * Número da NF-e do pedido, para conferir com o relatório do banco. Pedido de
 * nota semanal (consolidado) usa a nota do pedido âncora, que cobre a semana.
 * Sem nota (ainda não emitida, ou só recibo): "".
 */
export function numeroDaNf(venda, vendasPorId = new Map()) {
  const nota = venda.nfeStatus === "consolidada" ? vendasPorId.get(venda.consolidadaEm) ?? venda : venda;
  if (!nota.nfeNumero || nota.nfeStatus === "cancelada") return "";
  return String(nota.nfeNumero);
}

/** Vencimento simples (data + prazo); a tela passa o de verdade (nota semanal). */
const vencimentoSimples = (_dados, v) => (Number(v.prazoDias) > 0 ? vencimentoDe(v.data, v.prazoDias) : null);

/**
 * Tudo que deveria passar pelo banco, num formato só:
 * { chave, tipo, sentido, valores[], data, descricao, documentos[], nomes[], situacao, ref }
 *   - valores: o valor esperado e alternativas (venda com caixa IFCO
 *     descontada, folha com e sem extras) — o primeiro é o principal;
 *   - data: quando o dinheiro deveria passar (vencimento, pagamento…).
 */
export function lancamentosDoSistema(dados, { vencimentoDaVenda = vencimentoSimples } = {}) {
  const lista = [];
  const lojas = new Map((dados.lojas ?? []).map((l) => [l.id, l]));
  const redes = new Map((dados.redes ?? []).map((r) => [r.id, r]));
  const fornecedores = new Map((dados.fornecedores ?? []).map((f) => [f.id, f]));

  // CNPJ do fornecedor sai das notas recebidas (a ficha dele não tem CNPJ).
  const docsDoFornecedor = new Map();
  for (const n of dados.notas_entrada ?? []) {
    const d = soDigitos(n.emitenteCnpj);
    if (!n.fornecedorId || !d) continue;
    docsDoFornecedor.set(n.fornecedorId, [...new Set([...(docsDoFornecedor.get(n.fornecedorId) ?? []), d])]);
  }

  const vendasPorId = new Map((dados.vendas ?? []).map((v) => [v.id, v]));
  for (const v of dados.vendas ?? []) {
    if (v.status === "cancelado") continue;
    const loja = lojas.get(v.lojaId);
    const rede = redes.get(loja?.redeId);
    const conta = contaDoPedido(dados, v);
    const valores = conta.recebido !== null ? [conta.recebido, conta.vendido] : [conta.vendido, conta.esperado];
    const nf = numeroDaNf(v, vendasPorId);
    const nomeCliente = rede ? `${rede.nome} · ${loja?.nome ?? ""}` : loja?.nome ?? "Cliente";
    lista.push({
      chave: `vendas:${v.id}`, tipo: "venda", sentido: 1,
      valores: [...new Set(valores.filter((x) => x > 0))],
      data: vencimentoDaVenda(dados, v) || v.data,
      dataOrigem: v.data,
      descricao: `Pedido ${v.numero ?? ""}${nf ? ` · NF ${nf}` : ""} · ${nomeCliente}`.replace(/\s+·/, " ·"),
      pedido: v.numero ?? "",
      nf,
      cliente: nomeCliente,
      documentos: [loja?.cnpjCpf, rede?.cnpjCpf].map(soDigitos).filter((d) => d.length >= 11),
      nomes: [loja?.razaoSocial, loja?.nome, rede?.razaoSocial, rede?.nome].filter(Boolean),
      situacao: v.status === "pago" ? "pago" : "pendente",
      ref: { colecao: "vendas", id: v.id },
    });
  }

  const despesasDeBoleto = new Set((dados.boletos ?? []).map((b) => b.despesaId).filter(Boolean));
  for (const b of dados.boletos ?? []) {
    lista.push({
      chave: `boletos:${b.id}`, tipo: "boleto", sentido: -1,
      valores: [Number(b.valor) || 0],
      data: (b.pago && b.dataPagamento) || b.vencimento,
      descricao: [b.empresa, b.descricao].filter(Boolean).join(" · ") || "Pagamento programado",
      documentos: documentosNoTexto(`${b.chavePix ?? ""} ${b.observacao ?? ""}`),
      nomes: [b.empresa, b.descricao].filter(Boolean),
      situacao: b.pago ? "pago" : "pendente",
      ref: { colecao: "boletos", id: b.id },
    });
  }

  for (const d of dados.despesas ?? []) {
    if (despesasDeBoleto.has(d.id)) continue; // já está no boleto
    lista.push({
      chave: `despesas:${d.id}`, tipo: "despesa", sentido: -1,
      valores: [Number(d.valor) || 0], data: d.data,
      descricao: [d.categoria, d.descricao].filter(Boolean).join(" · "),
      documentos: documentosNoTexto(d.descricao),
      nomes: [d.descricao].filter(Boolean),
      situacao: "pago", ref: { colecao: "despesas", id: d.id },
    });
  }

  for (const p of dados.pagamentos ?? []) {
    const extras = Number(p.extras) || 0;
    const valor = Number(p.valor) || 0;
    lista.push({
      chave: `pagamentos:${p.id}`, tipo: "folha", sentido: -1,
      valores: [...new Set([valor + extras, valor].filter((x) => x > 0))], data: p.data,
      descricao: `Folha · ${p.funcionarioNome || p.descricao || "funcionário"}`,
      documentos: [], nomes: [p.funcionarioNome].filter(Boolean),
      situacao: "pago", ref: { colecao: "pagamentos", id: p.id },
    });
  }

  for (const c of dados.compras ?? []) {
    const f = fornecedores.get(c.fornecedorId);
    lista.push({
      chave: `compras:${c.id}`, tipo: "compra", sentido: -1,
      valores: [Number(c.total) || (Number(c.pesoKg) || 0) * (Number(c.valorKg) || 0)], data: c.data,
      descricao: `Compra · ${c.fruta ?? ""}${f ? ` · ${f.nome}` : ""}`,
      documentos: docsDoFornecedor.get(c.fornecedorId) ?? [],
      nomes: [f?.nome].filter(Boolean),
      situacao: "pago", ref: { colecao: "compras", id: c.id },
    });
  }

  for (const a of dados.abastecimentos ?? []) {
    lista.push({
      chave: `abastecimentos:${a.id}`, tipo: "combustivel", sentido: -1,
      // O posto é pago de 15 em 15 dias: vale a data em que foi pago, se houver.
      valores: [Number(a.valor) || 0], data: a.pagoEm || a.data,
      descricao: `Combustível · ${a.tipoCombustivel ?? ""} · ${a.litros ?? ""} L`.trim(),
      documentos: [], nomes: ["POSTO"],
      situacao: a.pagoEm ? "pago" : "pendente", ref: { colecao: "abastecimentos", id: a.id },
    });
  }

  return lista.filter((l) => l.valores.length && l.valores[0] > 0 && l.data);
}

// ─── O casamento ────────────────────────────────────────────────────────────

/** Janela de datas aceita entre o movimento e o lançamento. */
export const JANELA_DIAS = 20;

/**
 * Quão bem o movimento identifica quem está no lançamento:
 *   3 = mesmo CNPJ/CPF · 2 = mesma empresa (raiz do CNPJ) · 1 = nome parecido · 0 = nada.
 */
export function identificacao(mov, lanc, nomesDoDoc = new Map()) {
  for (const d of mov.documentos) {
    if (lanc.documentos.includes(d)) return 3;
  }
  for (const d of mov.documentos) {
    if (d.length === 14 && lanc.documentos.some((x) => x.length === 14 && x.slice(0, 8) === d.slice(0, 8))) return 2;
  }
  const textos = [mov.descricao, ...mov.documentos.flatMap((d) => nomesDoDoc.get(d) ?? [])];
  for (const t of textos) {
    for (const n of lanc.nomes) if (semelhancaNome(t, n) >= 0.6) return 1;
  }
  return 0;
}

const valorBate = (mov, lanc) => lanc.valores.some((v) => Math.abs(centavos(v) - centavos(Math.abs(mov.valor))) <= 1);

/**
 * Subconjunto de `itens` cujos valores somam `alvo` (em centavos, ±1).
 * Prefere os mais perto na lista (já vêm ordenados por data). Até 22 itens.
 */
export function somaQueFecha(itens, alvo) {
  const lista = itens.slice(0, 22);
  let estados = new Map([[0, []]]);
  for (let i = 0; i < lista.length; i++) {
    const v = centavos(lista[i].valor);
    const novos = new Map(estados);
    for (const [s, idx] of estados) {
      const ns = s + v;
      if (ns > alvo + 1) continue;
      const caminho = [...idx, i];
      if (Math.abs(ns - alvo) <= 1 && caminho.length >= 2) return caminho.map((k) => lista[k]);
      if (!novos.has(ns)) novos.set(ns, caminho);
    }
    estados = novos;
    if (estados.size > 300_000) break;
  }
  return null;
}

/**
 * O coração da conciliação.
 *
 * @param movimentos  do extrato (lerOfx/lerTabela/…)
 * @param lancamentos de lancamentosDoSistema
 * @param opcoes.de, opcoes.ate  período (ISO) — o que está fora não entra
 * @param opcoes.vinculos  { [idMovimento]: { chaves: string[] } | { ignorado: true, motivo } }
 * @param opcoes.nomesDoDoc  Map(documento → nomes) — ajuda a achar fornecedor pelo CNPJ
 * @returns {{ itens, semExtrato, resumo }}
 */
export function conciliar(movimentos, lancamentos, { de = "", ate = "", vinculos = {}, nomesDoDoc = new Map() } = {}) {
  const noPeriodo = (d) => (!de || d >= de) && (!ate || d <= ate);
  const movs = movimentos.filter((m) => noPeriodo(m.data));
  const porChave = new Map(lancamentos.map((l) => [l.chave, l]));
  const usados = new Set();
  const resultado = new Map();

  const registrar = (mov, status, lancs, extra = {}) => {
    lancs.forEach((l) => usados.add(l.chave));
    const soma = lancs.reduce((s, l) => s + l.valores[0], 0);
    const valorDoLanc = lancs.length === 1 && valorBate(mov, lancs[0]) ? Math.abs(mov.valor) : soma;
    resultado.set(mov.id, {
      movimento: mov, status, lancamentos: lancs,
      diferenca: lancs.length ? Math.round((Math.abs(mov.valor) - valorDoLanc) * 100) / 100 : null,
      ...extra,
    });
  };

  // 1. O que o usuário decidiu à mão.
  for (const mov of movs) {
    const v = vinculos[mov.id];
    if (!v) continue;
    if (v.ignorado) { resultado.set(mov.id, { movimento: mov, status: "ignorado", lancamentos: [], diferenca: null, motivo: v.motivo || "" }); continue; }
    const lancs = (v.chaves ?? []).map((c) => porChave.get(c)).filter(Boolean);
    if (lancs.length) registrar(mov, "conciliado", lancs, { manual: true });
  }

  const livres = () => movs.filter((m) => !resultado.has(m.id));
  const candidatos = (mov, filtro) => lancamentos.filter((l) => !usados.has(l.chave)
    && l.sentido === Math.sign(mov.valor) && diasEntre(l.data, mov.data) <= JANELA_DIAS && filtro(l));

  // 2. Mesmo valor e mesma identificação (CNPJ/nome) — e, de quebra, mesmo
  //    valor com data bem perto, guardado para o passo 5.
  const pares = [];
  for (const mov of livres()) {
    for (const l of candidatos(mov, (x) => valorBate(mov, x))) {
      const ident = identificacao(mov, l, nomesDoDoc);
      const dias = diasEntre(l.data, mov.data);
      if (ident > 0) pares.push({ mov, l, nota: ident * 100 + (JANELA_DIAS - dias) });
    }
  }
  pares.sort((a, b) => b.nota - a.nota);
  for (const { mov, l } of pares) {
    if (resultado.has(mov.id) || usados.has(l.chave)) continue;
    registrar(mov, "conciliado", [l]);
  }

  // 3. Vários lançamentos do mesmo cliente/fornecedor somando o valor.
  for (const mov of livres()) {
    const doMesmo = candidatos(mov, (l) => identificacao(mov, l, nomesDoDoc) > 0
      && (l.tipo !== "venda" || (l.dataOrigem ?? l.data) <= mov.data))
      .map((l) => ({ ...l, valor: l.valores[0], dist: diasEntre(l.data, mov.data) }))
      .sort((a, b) => a.dist - b.dist);
    if (doMesmo.length < 2) continue;
    const grupo = somaQueFecha(doMesmo, centavos(Math.abs(mov.valor)));
    if (grupo) registrar(mov, "conciliado", grupo.map((g) => porChave.get(g.chave)), { agrupado: true });
  }

  // 4. Mesmo cliente/fornecedor, valor diferente: divergente.
  const divergencias = [];
  for (const mov of livres()) {
    for (const l of candidatos(mov, (x) => diasEntre(x.data, mov.data) <= 10)) {
      const ident = identificacao(mov, l, nomesDoDoc);
      if (!ident) continue;
      const dif = Math.abs(Math.abs(mov.valor) - l.valores[0]);
      if (dif / l.valores[0] > 0.5) continue;
      divergencias.push({ mov, l, nota: ident * 1000 - dif });
    }
  }
  divergencias.sort((a, b) => b.nota - a.nota);
  for (const { mov, l } of divergencias) {
    if (resultado.has(mov.id) || usados.has(l.chave)) continue;
    registrar(mov, "divergente", [l]);
  }

  // 5. Mesmo valor, data perto, sem nada que identifique: provável.
  const provaveis = [];
  for (const mov of livres()) {
    for (const l of candidatos(mov, (x) => valorBate(mov, x) && diasEntre(x.data, mov.data) <= 15)) {
      provaveis.push({ mov, l, dias: diasEntre(l.data, mov.data) });
    }
  }
  provaveis.sort((a, b) => a.dias - b.dias);
  for (const { mov, l } of provaveis) {
    if (resultado.has(mov.id) || usados.has(l.chave)) continue;
    registrar(mov, "provavel", [l]);
  }

  // 6. O resto do extrato não tem lançamento.
  for (const mov of livres()) resultado.set(mov.id, { movimento: mov, status: "sem_lancamento", lancamentos: [], diferenca: null });

  const itens = movs.map((m) => resultado.get(m.id));
  const semExtrato = lancamentos
    .filter((l) => !usados.has(l.chave) && noPeriodo(l.data))
    .sort((a, b) => a.data.localeCompare(b.data));

  const somar = (lista, f) => Math.round(lista.reduce((s, x) => s + f(x), 0) * 100) / 100;
  const contar = (st) => itens.filter((i) => i.status === st);
  const resumo = {
    entradas: somar(movs.filter((m) => m.valor > 0), (m) => m.valor),
    saidas: somar(movs.filter((m) => m.valor < 0), (m) => -m.valor),
    total: itens.length,
    conciliados: contar("conciliado").length,
    valorConciliado: somar(contar("conciliado"), (i) => Math.abs(i.movimento.valor)),
    provaveis: contar("provavel").length,
    divergentes: contar("divergente").length,
    semLancamento: contar("sem_lancamento").length,
    ignorados: contar("ignorado").length,
    semExtrato: semExtrato.length,
  };
  return { itens, semExtrato, resumo };
}

/** CNPJ → nomes conhecidos (clientes e emitentes das notas recebidas). */
export function nomesPorDocumento(dados) {
  const mapa = new Map();
  const guardar = (doc, nome) => {
    const d = soDigitos(doc);
    if (d.length < 11 || !nome) return;
    mapa.set(d, [...new Set([...(mapa.get(d) ?? []), nome])]);
  };
  for (const n of dados.notas_entrada ?? []) guardar(n.emitenteCnpj, n.emitenteNome);
  for (const l of dados.lojas ?? []) { guardar(l.cnpjCpf, l.razaoSocial); guardar(l.cnpjCpf, l.nome); }
  for (const r of dados.redes ?? []) { guardar(r.cnpjCpf, r.razaoSocial); guardar(r.cnpjCpf, r.nome); }
  return mapa;
}

/** Primeiro e último dia do mês de uma data ISO. */
export function mesInteiro(iso) {
  const [y, m] = String(iso).split("-").map(Number);
  const ultimo = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const mm = String(m).padStart(2, "0");
  return { de: `${y}-${mm}-01`, ate: `${y}-${mm}-${String(ultimo).padStart(2, "0")}` };
}
