import assert from "node:assert/strict";
import test from "node:test";

import { lerConsultaSituacao, montarConsultaSituacao } from "./dfe.js";

const CHAVE = "28261048995197000253550040000003331046211332";
const procEvento = (tpEvento, cStat) =>
  `<procEventoNFe versao="1.00"><evento versao="1.00"><infEvento Id="ID${tpEvento}${CHAVE}01"><cOrgao>28</cOrgao><chNFe>${CHAVE}</chNFe><tpEvento>${tpEvento}</tpEvento></infEvento></evento>` +
  `<retEvento versao="1.00"><infEvento><cStat>${cStat}</cStat><xMotivo>Evento registrado</xMotivo><nProt>128260000123456</nProt></infEvento></retEvento></procEventoNFe>`;
const resposta = (corpo) =>
  `<soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope"><soap:Body><nfeResultMsg xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/NFeConsultaProtocolo4">` +
  `<retConsSitNFe versao="4.00" xmlns="http://www.portalfiscal.inf.br/nfe"><tpAmb>1</tpAmb><cStat>101</cStat><xMotivo>Cancelamento de NF-e homologado</xMotivo>${corpo}</retConsSitNFe></nfeResultMsg></soap:Body></soap:Envelope>`;

test("consulta de situação vai com a chave e o ambiente", () => {
  const xml = montarConsultaSituacao({ tpAmb: 1, chave: CHAVE });
  assert.match(xml, /<consSitNFe xmlns="http:\/\/www.portalfiscal.inf.br\/nfe" versao="4.00"><tpAmb>1<\/tpAmb><xServ>CONSULTAR<\/xServ><chNFe>28261048995197000253550040000003331046211332<\/chNFe>/);
});

test("devolve o procEventoNFe do cancelamento, com namespace", () => {
  const protNFe = `<protNFe versao="4.00"><infProt><cStat>100</cStat><xMotivo>Autorizado</xMotivo></infProt></protNFe>`;
  const r = lerConsultaSituacao(resposta(protNFe + procEvento("110110", "135") + procEvento("110111", "135")));
  assert.equal(r.cStat, "101");
  assert.equal(r.xMotivo, "Cancelamento de NF-e homologado");
  assert.ok(r.cancelamento.startsWith('<?xml version="1.0" encoding="UTF-8"?><procEventoNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.00">'));
  assert.match(r.cancelamento, /<tpEvento>110111<\/tpEvento>/);
  assert.match(r.cancelamento, /<nProt>128260000123456<\/nProt>/);
});

test("nota sem cancelamento homologado não devolve XML", () => {
  assert.equal(lerConsultaSituacao(resposta(procEvento("110111", "573"))).cancelamento, null);
  assert.equal(lerConsultaSituacao(resposta("")).cancelamento, null);
});
