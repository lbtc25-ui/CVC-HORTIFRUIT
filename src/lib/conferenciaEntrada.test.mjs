import test from "node:test";
import assert from "node:assert/strict";
import {
  ajustesDaEntrada, cstDoXml, entradaConferida, faltaConverter, fatorDeConversao, itensParaGravar, montarConferencia,
  manterDoFornecedor, problemasDaConferencia, sugerirCfopEntrada, sugerirConversao, sugerirProduto, unidadeDoProduto,
} from "./conferenciaEntrada.js";

const produtos = [
  { id: "p1", nome: "Laranja Pera", fruta: "Laranja Pera", codigo: "PRD00001", ncm: "08051000" },
  { id: "p2", nome: "Maçã Fuji", fruta: "Maçã", codigo: "PRD00002", ncm: "08081000" },
];

test("CFOP de entrada: compra para revenda vira 1102/2102, ST vira 1403, devolução troca o 1º dígito", () => {
  assert.equal(sugerirCfopEntrada("5102", "compra"), "1102");
  assert.equal(sugerirCfopEntrada("5101", "compra"), "1102");
  assert.equal(sugerirCfopEntrada("6102", "compra"), "2102");
  assert.equal(sugerirCfopEntrada("5405", "compra"), "1403");
  assert.equal(sugerirCfopEntrada("5910", "compra"), "1910");
  assert.equal(sugerirCfopEntrada("5202", "devolucao"), "1202");
  assert.equal(sugerirCfopEntrada("5101", "devolucao"), "1101");
  assert.equal(sugerirCfopEntrada("1102", "compra"), "1102");
});

test("CST: origem + CST; CSOSN do Simples vira 60 ou 90", () => {
  assert.equal(cstDoXml({ origem: "0", cst: "40" }), "040");
  assert.equal(cstDoXml({ origem: "0", csosn: "102" }), "090");
  assert.equal(cstDoXml({ origem: "0", csosn: "500" }), "060");
});

test("produto: pela conferência anterior do mesmo fornecedor, senão pelo nome", () => {
  const anterior = [{ emitenteCnpj: "99.888.777/0001-66", itens: [{ codigo: "X9", produtoProprioId: "p2" }] }];
  assert.equal(sugerirProduto({ codigo: "X9", descricao: "QUALQUER" }, { produtos, emitenteCnpj: "99888777000166", notasEntrada: anterior }), "p2");
  assert.equal(sugerirProduto({ codigo: "A1", descricao: "LARANJA PERA CX 20KG" }, { produtos }), "p1");
  assert.equal(sugerirProduto({ codigo: "A1", descricao: "MACA FUJI 18" }, { produtos }), "p2");
  assert.equal(sugerirProduto({ codigo: "A1", descricao: "BANANA" }, { produtos }), "");
});

test("monta, valida, grava e vira ajuste da escrituração só depois de confirmada", () => {
  const itensXml = [{ numero: 1, codigo: "A1", descricao: "LARANJA PERA", ncm: "08051000", cfop: "5102", origem: "0", cst: "40", unidade: "KG", quantidade: 10 }];
  const conf = montarConferencia(itensXml, { tipo: "compra", produtos, emitenteCnpj: "1", notasEntrada: [] });
  assert.equal(conf[0].produtoProprioId, "p1");
  assert.equal(conf[0].cfopEntrada, "1102");
  assert.equal(conf[0].cstEntrada, "040");
  assert.deepEqual(problemasDaConferencia(conf, produtos), [[]]);
  assert.deepEqual(problemasDaConferencia([{ ...conf[0], cfopEntrada: "5102" }], produtos)[0].length, 1);

  const rascunho = { itens: itensParaGravar(conf, { confirmar: false }) };
  assert.equal(entradaConferida(rascunho), false);
  assert.equal(ajustesDaEntrada(rascunho, produtos), null);

  const ok = { itens: itensParaGravar(conf, { confirmar: true, quando: "2026-11-04T10:00:00Z" }) };
  assert.equal(entradaConferida(ok), true);
  assert.deepEqual(ajustesDaEntrada(ok, produtos), [{ numero: 1, cfop: "1102", cst: "040", codigo: "PRD00001", descricao: "Laranja Pera", ncm: "08051000", quantidade: 10, unidade: "KG" }]);

  // Reabrir mantém o que foi escolhido.
  const reaberta = montarConferencia(itensXml, { tipo: "compra", produtos, anteriores: [{ ...ok.itens[0], cfopEntrada: "1949" }] });
  assert.equal(reaberta[0].cfopEntrada, "1949");
});

// ─── Conversão de unidade (fornecedor em caixa, nós em quilo) ───────────────

const laranja = { id: "p1", nome: "Laranja Pera", fruta: "Laranja Pera", codigo: "PRD00001", ncm: "08051000", unidadeVenda: "kg", kgPorCaixa: 25 };
const saco = { id: "p3", nome: "Laranja Saco 2,5 kg", fruta: "Laranja Pera", codigo: "PRD00003", unidadeVenda: "saco", unidadeOmie: "SC", kgPorUnidade: 2.5, sacosPorCaixa: 8 };

test("unidade do produto: KG no agranel, a fiscal do cadastro no saco", () => {
  assert.equal(unidadeDoProduto(laranja), "KG");
  assert.equal(unidadeDoProduto(saco), "SC");
  assert.equal(unidadeDoProduto({ unidadeVenda: "saco" }), "UN");
});

test("fator: mesma unidade = 1; caixa → kg pela descrição, depois pelo cadastro", () => {
  assert.equal(fatorDeConversao({ unidade: "kgs" }, laranja), 1);
  assert.equal(fatorDeConversao({ unidade: "CX", descricao: "LARANJA PERA CX 20KG" }, laranja), 20);
  assert.equal(fatorDeConversao({ unidade: "CXA", descricao: "LARANJA PERA" }, laranja), 25);
  assert.equal(fatorDeConversao({ unidade: "CX", descricao: "LARANJA" }, { ...laranja, kgPorCaixa: null }), 0);
  assert.equal(fatorDeConversao({ unidade: "TON" }, laranja), 1000);
  assert.equal(fatorDeConversao({ unidade: "UN" }, { ...laranja, pesoMedioUnidade: 6 }), 6);
  // Produto em saco: kg ÷ kg do saco; caixa × sacos por caixa.
  assert.equal(fatorDeConversao({ unidade: "KG" }, saco), 0.4);
  assert.equal(fatorDeConversao({ unidade: "CX" }, saco), 8);
});

test("fator: a conversão já usada com o mesmo fornecedor vale antes do cadastro", () => {
  const notasEntrada = [{ emitenteCnpj: "99.888.777/0001-66", itens: [
    { codigo: "A1", produtoProprioId: "p1", unidade: "CX", quantidade: 10, quantidadeEntrada: 180, unidadeEntrada: "KG" },
  ] }];
  const item = { codigo: "A1", unidade: "CX", quantidade: 4, descricao: "LARANJA" };
  assert.equal(fatorDeConversao(item, laranja, { emitenteCnpj: "99888777000166", notasEntrada }), 18);
  assert.equal(fatorDeConversao(item, laranja, { emitenteCnpj: "11111111000111", notasEntrada }), 25);
});

test("conversão: sugere, exige quando não dá para sugerir, grava e vai para a escrituração", () => {
  const xml = [
    { numero: 1, codigo: "A1", descricao: "LARANJA PERA CX", unidade: "CX", quantidade: 10, total: 500, cfop: "5102", origem: "0", cst: "40" },
    { numero: 2, codigo: "B2", descricao: "SACOLA PLASTICA", unidade: "PCT", quantidade: 3, total: 30, cfop: "5102", origem: "0", cst: "00" },
  ];
  const lista = [laranja, saco];
  const conf = montarConferencia(xml, { tipo: "compra", produtos: lista, emitenteCnpj: "1", notasEntrada: [] });
  assert.equal(conf[0].quantidadeEntrada, 250);
  assert.equal(conf[0].unidadeEntrada, "KG");
  // Item sem produto do cadastro: fica como o fornecedor mandou.
  assert.equal(conf[1].produtoProprioId, "");
  assert.equal(conf[1].quantidadeEntrada, 3);
  assert.equal(conf[1].unidadeEntrada, "PCT");
  assert.deepEqual(problemasDaConferencia(conf, lista), [[], []]);

  // Sem peso da caixa no cadastro: não sugere e não deixa confirmar.
  const semPeso = [{ ...laranja, kgPorCaixa: null }];
  assert.deepEqual(sugerirConversao(xml[0], semPeso[0]), { quantidadeEntrada: "", unidadeEntrada: "KG" });
  const confSemPeso = montarConferencia([xml[0]], { tipo: "compra", produtos: semPeso });
  assert.equal(problemasDaConferencia(confSemPeso, semPeso)[0].length, 1);

  // Digitado na tela (texto) vira número ao gravar; o XML original fica intacto.
  const digitado = [{ ...conf[0], quantidadeEntrada: "243,5", qtdManual: true }, conf[1]];
  const ok = { itens: itensParaGravar(digitado, { confirmar: true, quando: "2026-11-13T10:00:00Z" }) };
  assert.equal(ok.itens[0].quantidadeEntrada, 243.5);
  assert.equal(ok.itens[0].quantidade, 10);
  assert.equal(ok.itens[0].unidade, "CX");
  assert.equal("qtdManual" in ok.itens[0], false);
  const ajustes = ajustesDaEntrada(ok, lista);
  assert.equal(ajustes[0].quantidade, 243.5);
  assert.equal(ajustes[0].unidade, "KG");
  assert.equal("quantidade" in ajustes[1], false); // sem código nosso, não converte

  // Reabrir mantém a quantidade digitada.
  const reaberta = montarConferencia(xml, { tipo: "compra", produtos: lista, anteriores: ok.itens });
  assert.equal(reaberta[0].quantidadeEntrada, 243.5);
});

test("nota conferida antes da conversão existir fica marcada para rever", () => {
  const antiga = { itens: [{ numero: 1, codigo: "A1", unidade: "CX", quantidade: 10, produtoProprioId: "p1", cfopEntrada: "1102", conferidoEm: "2026-11-01T10:00:00Z" }] };
  assert.equal(faltaConverter(antiga, [laranja]), true);
  assert.equal(ajustesDaEntrada(antiga, [laranja])[0].quantidade, undefined);
  assert.equal(faltaConverter({ itens: [{ ...antiga.itens[0], unidade: "KG" }] }, [laranja]), false);
  assert.equal(faltaConverter({ itens: [{ ...antiga.itens[0], quantidadeEntrada: 250, unidadeEntrada: "KG" }] }, [laranja]), false);
});

test("dá para manter a unidade do fornecedor (abacaxi em UN1) e a escolha vale nas próximas notas", () => {
  const abacaxi = { id: "p9", nome: "Abacaxi", fruta: "Abacaxi", codigo: "PRD00039", ncm: "08043000", unidadeVenda: "kg" };
  const xml = [{ numero: 1, codigo: "227048", descricao: "ABACAXI UN", unidade: "UN1", quantidade: 1536, total: 4608, cfop: "5202", origem: "0", cst: "40" }];
  const conf = montarConferencia(xml, { tipo: "devolucao", produtos: [abacaxi], emitenteCnpj: "73849952000158", notasEntrada: [] });
  // Sem peso médio no cadastro: não sugere quilos e não deixa confirmar…
  assert.equal(conf[0].quantidadeEntrada, "");
  assert.equal(problemasDaConferencia(conf, [abacaxi])[0].length, 1);
  // …até manter como o fornecedor mandou.
  const mantido = [{ ...conf[0], ...manterDoFornecedor(conf[0]), qtdManual: true }];
  assert.deepEqual(problemasDaConferencia(mantido, [abacaxi]), [[]]);
  const ok = { emitenteCnpj: "73849952000158", emitidaEm: "2026-11-10", itens: itensParaGravar(mantido, { confirmar: true }) };
  assert.equal(ok.itens[0].unidadeEntrada, "UN1");
  assert.equal(faltaConverter(ok, [abacaxi]), false);
  const [a] = ajustesDaEntrada(ok, [abacaxi]);
  assert.equal(a.quantidade, 1536);
  assert.equal(a.unidade, "UN1");
  // Reabrir mantém; e a próxima nota do mesmo fornecedor já vem em UN1.
  assert.equal(montarConferencia(xml, { tipo: "devolucao", produtos: [abacaxi], anteriores: ok.itens })[0].unidadeEntrada, "UN1");
  const proxima = montarConferencia([{ ...xml[0], quantidade: 100 }], { tipo: "devolucao", produtos: [abacaxi], emitenteCnpj: "73849952000158", notasEntrada: [ok] });
  assert.equal(proxima[0].unidadeEntrada, "UN1");
  assert.equal(proxima[0].quantidadeEntrada, 100);
});
