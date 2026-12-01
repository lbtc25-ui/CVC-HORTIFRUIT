import test from "node:test";
import assert from "node:assert/strict";
import {
  conciliar, documentosNoTexto, lancamentosDoSistema, lerData, lerExtratoTexto, lerOfx, lerTabela,
  lerTextoExtrato, lerValor, mesInteiro, nomesPorDocumento, numeroDaNf, semelhancaNome, somaQueFecha,
} from "./conciliacao.js";

test("valores como os bancos escrevem", () => {
  assert.equal(lerValor("1.234,56"), 1234.56);
  assert.equal(lerValor("-1.234,56"), -1234.56);
  assert.equal(lerValor("1.234,56-"), -1234.56);
  assert.equal(lerValor("1.234,56 D"), -1234.56);
  assert.equal(lerValor("350,00 C"), 350);
  assert.equal(lerValor("R$ 10,00"), 10);
  assert.equal(lerValor("(10,00)"), -10);
  assert.equal(lerValor("-1234.56"), -1234.56);
  assert.equal(lerValor("1,234.56"), 1234.56);
  assert.equal(lerValor("1.234"), 1234);
  assert.equal(lerValor("abc"), null);
  assert.equal(lerValor(""), null);
});

test("datas", () => {
  assert.equal(lerData("31/10/2026"), "2026-10-31");
  assert.equal(lerData("31/10/26"), "2026-10-31");
  assert.equal(lerData("2026-10-31"), "2026-10-31");
  assert.equal(lerData("20261031120000[-3:BRT]"), "2026-10-31");
  assert.equal(lerData("05/10", 2026), "2026-10-05");
  assert.equal(lerData(46326), "2026-10-31");
  assert.equal(lerData("32/10/2026"), null);
});

test("CNPJ e CPF no histórico", () => {
  assert.deepEqual(documentosNoTexto("PIX RECEBIDO 11.222.333/0001-81 MERCADO X"), ["11222333000181"]);
  assert.deepEqual(documentosNoTexto("TED 11222333000181 FULANO"), ["11222333000181"]);
  // Número corrido que não é CNPJ (dígitos não batem) fica de fora.
  assert.deepEqual(documentosNoTexto("DOC 11222333000199"), []);
  assert.deepEqual(documentosNoTexto("PIX 529.982.247-25 JOSE"), ["52998224725"]);
});

test("nomes parecidos", () => {
  assert.ok(semelhancaNome("PIX RECEBIDO PETROX COMERCIO LTDA", "Petrox") >= 0.6);
  assert.equal(semelhancaNome("PIX RECEBIDO NOVA ERA", "Mercado Nova Vida"), 0);
});

const OFX = `OFXHEADER:100
<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><BANKTRANLIST>
<STMTTRN><TRNTYPE>CREDIT<DTPOSTED>20261005120000[-3:BRT]<TRNAMT>1500.00<FITID>1<MEMO>PIX RECEBIDO 11.222.333/0001-81 PETROX COMERCIO
</STMTTRN>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261006<TRNAMT>-89,90<FITID>2<MEMO>PAGAMENTO BOLETO ENERGISA
</STMTTRN>
<STMTTRN><TRNTYPE>OTHER<DTPOSTED>20261006<TRNAMT>0<MEMO>SALDO DO DIA
</STMTTRN>
</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;

test("OFX", () => {
  const m = lerOfx(OFX);
  assert.equal(m.length, 2);
  assert.equal(m[0].data, "2026-10-05");
  assert.equal(m[0].valor, 1500);
  assert.deepEqual(m[0].documentos, ["11222333000181"]);
  assert.equal(m[1].valor, -89.9);
  assert.equal(lerExtratoTexto(OFX).length, 2);
});

test("CSV com Crédito e Débito separados", () => {
  const csv = `Extrato conta corrente
Data;Histórico;Documento;Crédito;Débito;Saldo
01/10/2026;SALDO ANTERIOR;;;;1.000,00
02/10/2026;PIX RECEBIDO PETROX;;2.000,00;;3.000,00
03/10/2026;TARIFA PACOTE;;;35,00;2.965,00`;
  const m = lerExtratoTexto(csv);
  assert.equal(m.length, 2);
  assert.equal(m[0].valor, 2000);
  assert.equal(m[1].valor, -35);
});

test("tabela com coluna D/C", () => {
  const m = lerTabela([
    ["Data", "Lançamento", "Valor", "Tipo"],
    ["02/10/2026", "PIX ENVIADO JOAO", "100,00", "D"],
    ["03/10/2026", "PIX RECEBIDO MARIA", "50,00", "C"],
  ]);
  assert.deepEqual(m.map((x) => x.valor), [-100, 50]);
});

test("texto de PDF: histórico em duas linhas e saldo no fim", () => {
  const texto = `EXTRATO DE CONTA CORRENTE
05/10 PIX RECEBIDO 1.500,00 C 2.500,00
PETROX COMERCIO LTDA 11.222.333/0001-81
06/10 PAGAMENTO DE BOLETO 89,90 2.410,10
06/10 SALDO DO DIA 2.410,10`;
  const m = lerTextoExtrato(texto, 2026);
  assert.equal(m.length, 2);
  assert.equal(m[0].valor, 1500);
  assert.deepEqual(m[0].documentos, ["11222333000181"]);
  assert.equal(m[1].valor, -89.9); // "PAGAMENTO" sem sinal = saída
  assert.equal(m[1].data, "2026-10-06");
});

test("soma que fecha", () => {
  const itens = [{ valor: 100 }, { valor: 250.5 }, { valor: 300 }, { valor: 49.5 }];
  const g = somaQueFecha(itens, 30000); // 250,50 + 49,50 (o 300 sozinho não é grupo)
  assert.ok(g);
  assert.equal(g.reduce((s, x) => s + x.valor, 0), 300);
  assert.equal(g.length, 2);
  assert.equal(somaQueFecha(itens, 12345), null);
});

const dados = {
  redes: [{ id: "r1", nome: "PETROX", cnpjCpf: "11.222.333/0001-81", taxas: [] }],
  lojas: [
    { id: "l1", redeId: "r1", nome: "Praia", cnpjCpf: "11.222.333/0002-62", taxas: [] },
    { id: "l2", redeId: null, nome: "Mercadinho Bom Preço", razaoSocial: "BOM PRECO ALIMENTOS LTDA", cnpjCpf: "", taxas: [] },
  ],
  fornecedores: [{ id: "f1", nome: "Sítio Laranjal" }],
  notas_entrada: [{ id: "n1", fornecedorId: "f1", emitenteCnpj: "45.723.174/0001-10", emitenteNome: "SITIO LARANJAL LTDA" }],
  vendas: [
    { id: "a", numero: 10, lojaId: "l1", data: "2026-10-01", prazoDias: 7, total: 1000, status: "pendente" },
    { id: "b", numero: 11, lojaId: "l1", data: "2026-10-02", prazoDias: 7, total: 600, status: "pendente" },
    { id: "c", numero: 12, lojaId: "l1", data: "2026-10-03", prazoDias: 7, total: 400, status: "pendente" },
    { id: "d", numero: 13, lojaId: "l2", data: "2026-10-05", prazoDias: 0, total: 250, status: "pago" },
    { id: "e", numero: 14, lojaId: "l1", data: "2026-10-20", prazoDias: 0, total: 800, status: "pendente" },
    { id: "x", numero: 15, lojaId: "l1", data: "2026-10-20", total: 999, status: "cancelado" },
  ],
  boletos: [{ id: "bo1", empresa: "Energisa", valor: 89.9, vencimento: "2026-10-06", pago: false, despesaId: "dp1" }],
  despesas: [
    { id: "dp1", data: "2026-10-06", categoria: "Custos fixos", descricao: "Energisa", valor: 89.9 },
    { id: "dp2", data: "2026-10-10", categoria: "Outros", descricao: "Material de limpeza", valor: 45 },
  ],
  compras: [{ id: "co1", data: "2026-10-04", fornecedorId: "f1", fruta: "Laranja", pesoKg: 1000, valorKg: 2, total: 2000 }],
  pagamentos: [], abastecimentos: [],
};

test("lançamentos do sistema", () => {
  const l = lancamentosDoSistema(dados);
  assert.ok(!l.some((x) => x.chave === "vendas:x"), "cancelada fica de fora");
  assert.ok(!l.some((x) => x.chave === "despesas:dp1"), "despesa do boleto não conta duas vezes");
  assert.equal(l.find((x) => x.chave === "vendas:a").data, "2026-10-08"); // vencimento
  assert.deepEqual(l.find((x) => x.chave === "compras:co1").documentos, ["45723174000110"]);
});

test("conciliação: CNPJ, agrupado, divergente, provável e sem lançamento", () => {
  const movs = lerTextoExtrato(`
08/10/2026 PIX RECEBIDO 11.222.333/0002-62 1.000,00 C
09/10/2026 PIX RECEBIDO 11.222.333/0001-81 1.000,00 C
06/10/2026 PAGAMENTO BOLETO 89,90 D
05/10/2026 PIX RECEBIDO BOM PRECO ALIMENTOS 250,00 C
05/10/2026 PIX ENVIADO 45.723.174/0001-10 1.980,00 D
11/10/2026 PIX ENVIADO FULANO 45,00 D
12/10/2026 TARIFA BANCARIA 12,50 D
20/11/2026 PIX RECEBIDO 11.222.333/0002-62 800,00 C
`, 2026);
  const lanc = lancamentosDoSistema(dados);
  const r = conciliar(movs, lanc, { ...mesInteiro("2026-10-15"), nomesDoDoc: nomesPorDocumento(dados) });
  const por = (v) => r.itens.find((i) => i.movimento.valor === v);

  assert.equal(r.itens.length, 7, "o de novembro fica fora do período");
  assert.equal(por(1000).status, "conciliado");
  assert.deepEqual(r.itens.filter((i) => i.movimento.valor === 1000).map((i) => i.status), ["conciliado", "conciliado"]);
  const grupo = r.itens.find((i) => i.agrupado);
  assert.ok(grupo, "600 + 400 pagos juntos pela rede");
  assert.deepEqual(grupo.lancamentos.map((l) => l.chave).sort(), ["vendas:b", "vendas:c"]);
  assert.equal(por(-89.9).status, "provavel"); // sem CNPJ nem nome em comum
  assert.equal(por(-89.9).lancamentos[0].chave, "boletos:bo1");
  assert.equal(por(250).status, "conciliado"); // pelo nome da razão social
  assert.equal(por(-1980).status, "divergente");
  assert.equal(por(-1980).diferenca, -20);
  assert.equal(por(-45).status, "provavel");
  assert.equal(por(-12.5).status, "sem_lancamento");
  assert.ok(r.semExtrato.some((l) => l.chave === "vendas:e"), "pedido do dia 20 não caiu");
  assert.equal(r.resumo.semLancamento, 1);
});

test("vínculo à mão e ignorado", () => {
  const movs = lerTextoExtrato("12/10/2026 TARIFA BANCARIA 12,50 D\n11/10/2026 PIX ENVIADO FULANO 45,00 D", 2026);
  const lanc = lancamentosDoSistema(dados);
  const [tarifa, pix] = movs;
  const r = conciliar(movs, lanc, {
    vinculos: { [tarifa.id]: { ignorado: true, motivo: "tarifa" }, [pix.id]: { chaves: ["despesas:dp2"] } },
  });
  assert.equal(r.itens.find((i) => i.movimento.id === tarifa.id).status, "ignorado");
  const p = r.itens.find((i) => i.movimento.id === pix.id);
  assert.equal(p.status, "conciliado");
  assert.ok(p.manual);
});

test("número da NF do pedido (e da nota semanal)", () => {
  const ancora = { id: "a1", nfeStatus: "autorizada", nfeNumero: 1234 };
  const porId = new Map([["a1", ancora]]);
  assert.equal(numeroDaNf(ancora, porId), "1234");
  assert.equal(numeroDaNf({ nfeStatus: "consolidada", consolidadaEm: "a1" }, porId), "1234");
  assert.equal(numeroDaNf({ nfeStatus: "nao_emitida", nfeNumero: null }), "");
  assert.equal(numeroDaNf({ nfeStatus: "cancelada", nfeNumero: 99 }), "");
  const l = lancamentosDoSistema({ ...dados, vendas: [{ id: "n", numero: 50, lojaId: "l1", data: "2026-10-01", total: 10, status: "pendente", nfeStatus: "autorizada", nfeNumero: 777 }] });
  assert.equal(l[0].nf, "777");
  assert.equal(l[0].pedido, 50);
  assert.match(l[0].descricao, /NF 777/);
});
