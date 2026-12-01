/**
 * Emissão de NF-e via Spedy.
 *
 * Migração da integração que antes usava o Omie (src/lib/omie.js, mantido
 * no repo por enquanto só como referência histórica — ver README). Troca
 * decidida pela Carvalho Cruz: mais barato, chave de API fixa (sem OAuth
 * pra manter vivo) e sandbox de testes de verdade, além de não precisar de
 * uma etapa de "resolver código interno" de cliente/produto como o Omie
 * pedia — o CNPJ e os dados do produto vão direto no corpo do pedido de
 * emissão.
 *
 * Diferente do Omie (uma chamada síncrona que já fatura), a emissão pela
 * Spedy é sempre assíncrona: o POST só enfileira a nota (status:
 * "enqueued"); a autorização de verdade vem depois, via consulta ou
 * webhook. `emitirNfeParaVenda` faz o polling por enquanto (mais simples
 * que configurar webhook agora); dá pra trocar por webhook depois sem
 * mudar a tela de Vendas, já que ela só espera o resultado final.
 *
 * Regime tributário: Lucro Presumido (confirmado com a Carvalho Cruz) — os
 * itens usam `cst`, não `csosn` (que é só pra quem é Simples Nacional).
 * O CST 40 (isenta) e a observação fiscal abaixo vêm de uma NF-e real já
 * emitida pela empresa (produtos de produção própria — laranja, abóbora —
 * são isentos de ICMS em Sergipe: RICMS/SE, Anexo I, Tabela I, item 23,
 * inciso I, alínea "e"). Item comprado de terceiro pra revenda usaria CST
 * 00 (tributado) — não é o caso dos 7 produtos cadastrados hoje, que são
 * todos produção própria (CFOP 5.101).
 *
 * O que ainda não foi confirmado contra a API de verdade (só contra a
 * documentação e uma nota já emitida por outro emissor) e pode precisar de
 * ajuste ao testar no sandbox:
 *   - CST de PIS/COFINS para item isento de ICMS (usando "07" — "Operação
 *     isenta da contribuição" — como palpite).
 *   - Nomes dos campos da nota já autorizada (`number`, `series`,
 *     `accessKey` são palpites com base no padrão camelCase da API).
 */

import { pendenciasNfe, separarNumero } from "./cadastro";
import { formatarData, hojeISO, vencimentoDe } from "./datas";
import { pedidoCompraDaVenda } from "./pedidoPdf";

const ENDPOINT = "/api/spedy";

// Emissão de NF-e (venda, nota da semana e devolução) desligada no sistema da
// CVC: as notas saem por fora do app. Consulta, DANFE/XML, cancelamento e
// carta de correção das notas já emitidas continuam funcionando. Para religar,
// volte para false aqui E em EMISSAO_NFE_DESABILITADA no api/spedy.js.
export const EMISSAO_NFE_DESABILITADA = true;
export const AVISO_EMISSAO_DESABILITADA = "A emissão de NF-e pelo sistema da CVC está desabilitada.";

// Versão das regras da nota (código e descrição dos produtos). Vai em toda
// chamada ao api/spedy.js, que só deixa emitir NF-e com a versão mínima de
// lá — aparelho com o app antigo aberto (a atualização do PWA espera a
// pessoa aceitar o aviso) não emite nota com as regras velhas. Ao mudar o
// que vai no item da nota, suba aqui E em VERSAO_NFE_MINIMA no api/spedy.js.
const VERSAO_NFE = 4;

// Regra observada numa NF-e real da empresa: frete "(9) Sem Frete", sem
// transportadora nem veículo preenchidos.
const FREIGHT_MODALITY_SEM_FRETE = 9;

// Mesma isenção citada na nota real (RICMS/SE) — repetida aqui pra não
// depender de digitar de novo toda vez que for confirmar/ajustar.
const OBSERVACAO_ISENCAO =
  'MERCADORIA ISENTA CONFORME ANEXO I TABELA I ITEM 23 INCISO I. ' +
  'Base Legal da Isenção: Item 23, Inciso I, alínea "e", da Tabela I, do Anexo I do RICMS/SE.';

function soDigitos(v) {
  return String(v || "").replace(/\D/g, "");
}

/**
 * Tira do corpo de erro da Spedy o motivo legível. Ela não responde sempre
 * no mesmo formato — `message` (texto ou lista), `errors` (lista, ou objeto
 * campo → mensagens, no padrão "problem+json"), `title`/`detail` — e o erro
 * 400 genérico, sem o motivo, não diz o que corrigir.
 */
function motivoDoErro(dados, texto) {
  const partes = [];
  const add = (v) => {
    if (!v) return;
    if (Array.isArray(v)) v.forEach(add);
    else if (typeof v === "object") partes.push(v.message || v.description || v.detail || JSON.stringify(v));
    else partes.push(String(v));
  };
  if (dados && typeof dados === "object") {
    add(dados.message);
    if (dados.errors && typeof dados.errors === "object" && !Array.isArray(dados.errors)) {
      for (const [campo, msgs] of Object.entries(dados.errors)) {
        partes.push(`${campo}: ${[].concat(msgs).join(", ")}`);
      }
    } else {
      add(dados.errors);
    }
    add(dados.detail);
    add(dados.erro);
    if (!partes.length) add(dados.title);
  }
  if (!partes.length && texto) partes.push(texto.slice(0, 500));
  return partes.join("\n");
}

const corta = (v, max) => {
  const t = String(v ?? "").trim();
  return t ? t.slice(0, max) : undefined;
};


async function chamarSpedy(method, path, body, emitente) {
  const resposta = await fetch(ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path, method, body, versaoNfe: VERSAO_NFE, emitente }),
  });
  const texto = await resposta.text().catch(() => "");
  let dados;
  try {
    dados = texto ? JSON.parse(texto) : null;
  } catch {
    dados = null;
  }

  if (!resposta.ok) {
    const motivo = motivoDoErro(dados, texto);
    const erro = new Error(
      motivo
        ? `Spedy recusou (HTTP ${resposta.status}):\n${motivo}`
        : `Spedy recusou ${method} ${path} (HTTP ${resposta.status})`
    );
    // Quem chama às vezes precisa distinguir o motivo, não só mostrar o texto.
    erro.status = resposta.status;
    erro.dados = dados;
    throw erro;
  }
  return dados;
}

/**
 * Unidade do item na nota. Agranel vendido por unidade sai como UN; vendido
 * por quilo sai como KG mesmo que o cadastro do Omie diga UN (melancia,
 * tangerina): a quantidade digitada é em quilos. Saco usa a unidade do
 * cadastro (BAG).
 */
export function unidadeDaNota(produto, item) {
  if (item.unidade === "un") return "UN";
  if (produto.unidadeVenda === "kg") return "KG";
  return produto.unidadeOmie || "UN";
}

/** CFOP da venda do produto, em número (5101). */
const cfopDeVenda = (produto) => Number(String(produto.cfopPadrao || "5102").replace(".", ""));

// CSTs que o app emite. ICMS: 40 isenta, 41 não tributada, 50 suspensão,
// 60 ST já recolhida — sem base nem alíquota — e 00, tributada integralmente,
// com a alíquota do cadastro do produto (maçã, pera, kiwi, ameixa e coco a
// 19%, como o Omie emitia). PIS/COFINS: 04 monofásica, 05 ST, 06 alíquota
// zero, 07 isenta, 08 sem incidência, 09 suspensão. PIS/COFINS com alíquota
// (01) nenhum produto usa, e segue recusado.
const CST_ICMS_SEM_ALIQUOTA = ["40", "41", "50", "60"];
const CST_ICMS_TRIBUTADO = ["00"];
const CST_PIS_COFINS_SEM_ALIQUOTA = ["04", "05", "06", "07", "08", "09"];

/**
 * A tributação do item, tirada do cadastro do produto (migracao-28). Os
 * produtos de produção própria da Carvalho Cruz sem nada cadastrado ficam com
 * a de sempre (CST 40 / 07 / 07); revenda (CVC) precisa da dela.
 */
export function tributacaoDoProduto(produto) {
  const legado = false; // na CVC todo produto precisa do CST cadastrado
  const icms = String(produto.icmsCst || (legado ? "40" : "")).trim();
  const pis = String(produto.pisCst || (legado ? "07" : "")).trim();
  const cofins = String(produto.cofinsCst || (legado ? "07" : "")).trim();
  const origem = Number.isInteger(Number(produto.origem)) && produto.origem !== null && produto.origem !== "" ? Number(produto.origem) : 0;

  if (!icms || !pis || !cofins) {
    throw new Error(
      `O produto "${produto.nome}" ainda não tem a tributação cadastrada (CST de ICMS, PIS e COFINS).\n\n` +
      "Confirme com o contador e preencha em Estoque → lápis do produto → Dados da nota fiscal."
    );
  }
  const tributado = CST_ICMS_TRIBUTADO.includes(icms);
  if ((!tributado && !CST_ICMS_SEM_ALIQUOTA.includes(icms)) ||
      !CST_PIS_COFINS_SEM_ALIQUOTA.includes(pis) || !CST_PIS_COFINS_SEM_ALIQUOTA.includes(cofins)) {
    throw new Error(
      `O produto "${produto.nome}" tem uma tributação que o app não emite (ICMS CST ${icms}, PIS ${pis}, COFINS ${cofins}). ` +
      "Emita esta nota direto no painel do Spedy."
    );
  }
  const aliquota = Number(produto.icmsAliquota);
  if (tributado && !(aliquota > 0 && aliquota < 100)) {
    throw new Error(
      `O produto "${produto.nome}" é tributado (ICMS CST ${icms}) mas está sem a alíquota do ICMS.\n\n` +
      "Preencha em Estoque → lápis do produto → Dados da nota fiscal."
    );
  }
  return {
    icms: { origin: origem, cst: icms },
    pis: { cst: pis },
    cofins: { cst: cofins },
    // Só no CST 00: a base e o valor dependem do item, calculados na nota.
    ...(tributado && { aliquotaIcms: aliquota }),
  };
}

/**
 * ICMS destacado do item (CST 00), no formato da Spedy: base de cálculo pelo
 * valor da operação (modBC 3), igual às notas que o Omie emitia —
 * vBC = valor do item, vICMS = vBC × alíquota. O ICMS é "por dentro": não
 * soma no total da nota.
 */
function icmsDestacado(totalItem, aliquota) {
  return {
    baseTaxModality: 3,
    baseTax: totalItem,
    rate: aliquota,
    amount: Number(((totalItem * aliquota) / 100).toFixed(2)),
  };
}

/*
 * IBS/CBS (Reforma Tributária, LC 214/2025; grupo IBSCBS do item, NT
 * 2025.002). Enquadramento confirmado com o contador para os hortifrútis:
 * CST 200 (alíquota reduzida), cClassTrib 200014 — hortícolas, frutas e
 * ovos do Anexo XV (art. 148), redução de 100%. Em 2026 as alíquotas de
 * referência são as de teste (CBS 0,9% e IBS estadual 0,1%); com a redução
 * de 100% a alíquota efetiva e o valor ficam zerados, e nada soma no total.
 *
 * Campos conforme o swagger da Spedy (SefazInvoiceItemIbsCbsDto, conferido
 * em 23/10): cst e classification são números; a redução vai nos objetos
 * ibsStateRed / ibsCityRed / cbsRed ({ rate: pRedAliq, effectiveRate:
 * pAliqEfet }) — sem eles a SEFAZ rejeita "Não informado o grupo de
 * redução de alíquota Estadual". Valores e alíquota efetiva NÃO vão: com
 * eles zerados a SEFAZ rejeitou "Valor do IBS da UF difere do calculado"
 * (NF 335) — a Spedy parece tomar o zero por "não informado" e calcular
 * por conta própria. Vai só alíquota + redução, e a Spedy calcula (como a
 * documentação dela diz para o ICMS/PIS/COFINS). Por garantia, a emissão confere no XML
 * autorizado se o grupo IBSCBS saiu (avisa se não) e, se a Spedy ou a SEFAZ
 * recusar a nota por causa dele, emite de novo sem o grupo e avisa — o
 * faturamento não para por isso.
 */
export const IBS_CBS_CST = 200;
export const IBS_CBS_CLASSIFICACAO = 200014;
const ALIQUOTA_CBS = 0.9;
const ALIQUOTA_IBS_UF = 0.1;
const ALIQUOTA_IBS_MUNICIPIO = 0;
const REDUCAO = 100;

/** O grupo IBS/CBS de um item, no formato da Spedy: alíquota e redução; os valores a Spedy calcula. */
export function ibsCbsDoItem(totalItem) {
  return {
    cst: IBS_CBS_CST,
    classification: IBS_CBS_CLASSIFICACAO,
    baseTax: totalItem,
    ibsStateRate: ALIQUOTA_IBS_UF,
    ibsStateRed: { rate: REDUCAO },
    ibsCityRate: ALIQUOTA_IBS_MUNICIPIO,
    ibsCityRed: { rate: REDUCAO },
    cbsRate: ALIQUOTA_CBS,
    cbsRed: { rate: REDUCAO },
  };
}

/** A mesma nota sem o grupo IBS/CBS nos itens. */
function semIbsCbs(payload) {
  return {
    ...payload,
    items: payload.items.map((item) => {
      const taxes = { ...item.taxes };
      delete taxes.ibsCbs;
      return { ...item, taxes };
    }),
  };
}

/**
 * Recusa (da Spedy ou da SEFAZ) que fala do IBS/CBS, não de outro problema da
 * nota. A SEFAZ nem sempre diz "IBS"/"CBS": "Não informado o grupo de redução
 * de alíquota Estadual" é do grupo IBS/CBS (gRed).
 */
const ASSUNTO_IBS_CBS = new RegExp([
  "\\bibs", "\\bcbs", "classtrib", "\\bUB\\d", "\\bgRed\\b", "\\bgIBS",
  "redu[cç][aã]o d[ae] al[ií]quota", "al[ií]quota (estadual|municipal|efetiva)",
  "tributa[cç][aã]o regular", "diferimento", "cr[eé]dito presumido", "reforma tribut",
].join("|"), "i");
const recusaPorIbsCbs = (erro) =>
  (erro.status === 400 || /rejeitada/i.test(erro.message)) && ASSUNTO_IBS_CBS.test(erro.message);

/**
 * Código do produto que vai na NF-e (cProd). É o `codigo` do cadastro (o SKU
 * PRD000… que as notas do Omie já usavam, e que o ERP dos clientes já
 * conhece). Nunca o id interno: UUID com hífens e 36 caracteres é recusado
 * pelo sistema de entrada de nota de clientes como a Rede Mais — por isso
 * o código é obrigatório e só aceita letras e números.
 */
export function codigoDaNota(produto) {
  const codigo = String(produto.codigo || "").trim();
  if (!codigo) {
    throw new Error(
      `O produto "${produto.nome}" ainda não tem código cadastrado.\n\n` +
      "Preencha em Estoque → lápis do produto → Código do produto (ex.: PRD00016)."
    );
  }
  if (!/^[0-9A-Za-z]+$/.test(codigo)) {
    throw new Error(
      `O código "${codigo}" do produto "${produto.nome}" tem espaço, hífen ou outro símbolo — ` +
      "o sistema de alguns clientes recusa a nota. Use só letras e números (ex.: PRD00016)."
    );
  }
  return codigo;
}

/**
 * Descrição do produto na NF-e (xProd). Saco sai com a fruta e o peso —
 * "Saco Laranja Pera In Natura 10 kg" —, não só "Saco 10 kg" (pedido dos
 * clientes: o nome curto não diz o que é). O resto sai com o nome do
 * cadastro.
 */
export function descricaoDaNota(produto) {
  if (produto.unidadeVenda === "saco" && produto.fruta && Number(produto.kgPorUnidade) > 0) {
    const kg = Number(produto.kgPorUnidade).toLocaleString("pt-BR", { maximumFractionDigits: 3 });
    return `Saco ${produto.fruta} In Natura ${kg} kg`;
  }
  return produto.nome;
}

/**
 * Um item da NF-e no formato da Spedy — o mesmo na venda e na devolução
 * (muda só o CFOP e a quantidade). Lança erro claro quando o produto não
 * tem NCM, em vez de deixar a SEFAZ rejeitar.
 */
function itemDaNota({ produto, item, cfop }) {
  if (!produto.ncm) throw new Error(`O produto "${produto.nome}" ainda não tem NCM cadastrado.`);

  const totalItem = Number((item.qty * item.precoUnitario).toFixed(2));
  const unidade = unidadeDaNota(produto, item);
  const { aliquotaIcms, ...tributos } = tributacaoDoProduto(produto);
  if (aliquotaIcms) tributos.icms = { ...tributos.icms, ...icmsDestacado(totalItem, aliquotaIcms) };

  return {
    code: codigoDaNota(produto),
    description: descricaoDaNota(produto),
    ncm: soDigitos(produto.ncm),
    cfop,
    unit: unidade,
    quantity: item.qty,
    unitAmount: item.precoUnitario,
    totalAmount: totalItem,
    // Campos de tributação (unitTax/quantityTax/unitTaxAmount) são
    // separados dos comerciais no schema da Spedy — sem eles a base
    // tributável fica zerada e a SEFAZ rejeita o item (vProd ≠
    // quantityTax × unitTaxAmount). Não há conversão de unidade aqui,
    // então espelham os valores comerciais.
    unitTax: unidade,
    quantityTax: item.qty,
    unitTaxAmount: item.precoUnitario,
    taxes: { ...tributos, ibsCbs: ibsCbsDoItem(totalItem) },
  };
}

/**
 * Destinatário da nota a partir da ficha da loja. Na nota de devolução
 * (entrada) é a mesma loja: em NF-e de entrada o grupo "destinatário"
 * guarda quem está mandando a mercadoria de volta.
 */
function destinatarioDaLoja(loja) {
  const endereco = separarNumero(loja.numero, loja.complemento);
  return {
    // A nota sai no nome registrado na Receita; o nome curto da loja
    // ("CD", "FILIAL") só entra quando a ficha ainda não tem razão social.
    // xNome da NF-e aceita até 60 caracteres.
    name: corta(loja.razaoSocial || loja.nome, 60),
    federalTaxNumber: soDigitos(loja.cnpjCpf),
    stateTaxNumber: soDigitos(loja.ie) || undefined,
    address: {
      // Limites da NF-e: logradouro, complemento e bairro até 60.
      street: corta(loja.logradouro, 60),
      number: endereco.numero,
      additionalInformation: corta(endereco.complemento, 60),
      district: corta(loja.bairro, 60),
      postalCode: soDigitos(loja.cep),
      city: { name: loja.cidade, state: loja.uf },
    },
  };
}

/**
 * Monta o corpo de POST /product-invoices a partir de uma venda do app.
 *
 * Lança erro com mensagem clara (não deixa a Spedy rejeitar com um erro
 * genérico) quando falta cadastro: loja sem CNPJ, ou produto sem NCM.
 */
/**
 * Quantos dias para trás a data de emissão pode ir. A SEFAZ rejeita (228,
 * "Data de Emissão muito atrasada") nota com mais de 30 dias; fica um dia de
 * folga porque a nota retroativa sai ao meio-dia e a autorização é agora.
 */
export const DIAS_EMISSAO_RETROATIVA = 29;

/**
 * Confere a data de emissão escolhida (YYYY-MM-DD). Devolve a mensagem de
 * erro, ou "" quando dá para emitir com ela. Vazia = hoje.
 */
export function problemaDataEmissao(dataEmissao, hoje = hojeISO()) {
  if (!dataEmissao) return "";
  // vencimentoDe normaliza (31/09 vira 01/10): só é válida se voltar igual.
  if (vencimentoDe(dataEmissao) !== dataEmissao) return "Data de emissão inválida.";
  if (dataEmissao > hoje) return "A data de emissão não pode ser no futuro.";
  const limite = vencimentoDe(hoje, -DIAS_EMISSAO_RETROATIVA);
  if (dataEmissao < limite) {
    return `A SEFAZ só aceita emissão até ${DIAS_EMISSAO_RETROATIVA} dias atrás (a partir de ${formatarData(limite)}).`;
  }
  return "";
}

/**
 * Instante de emissão pedido à Spedy: agora, ou — numa data passada
 * escolhida — meio-dia daquele dia no horário de Brasília (longe da virada do dia em
 * qualquer fuso, para a nota não cair no dia ao lado).
 */
export function instanteDeEmissao(dataEmissao, hoje = hojeISO()) {
  // Em UTC ("Z"), no mesmo formato do exemplo da documentação da Spedy:
  // 15:00Z = 12:00 em Brasília.
  return dataEmissao && dataEmissao < hoje ? `${dataEmissao}T15:00:00.000Z` : new Date().toISOString();
}

export function montarNotaSpedy({ venda, loja, produtosPorId, dataEmissao }) {
  if (!loja) throw new Error("Essa venda não está ligada a nenhuma loja.");
  // O que a SEFAZ confere no destinatário (CNPJ, IE, endereço): melhor
  // dizer aqui o que corrigir do que receber um 400 da Spedy.
  const pendencias = pendenciasNfe(loja);
  if (pendencias.length) {
    throw new Error(
      `O cadastro da loja "${loja.nome}" não está pronto para NF-e:\n• ${pendencias.join("\n• ")}\n\n` +
      "Corrija em Clientes → abrir a loja → Editar, e emita de novo."
    );
  }

  const itensFaturaveis = (venda.itens ?? []).filter((i) => i.natureza !== "bonificacao");
  if (!itensFaturaveis.length) {
    throw new Error("Essa venda só tem itens de bonificação — não há o que faturar.");
  }

  const items = itensFaturaveis.map((item) => {
    const produto = produtosPorId[item.produtoId];
    if (!produto) throw new Error(`Produto ${item.produtoId} não encontrado.`);
    return itemDaNota({ produto, item, cfop: cfopDeVenda(produto) });
  });

  const total = Number(items.reduce((soma, i) => soma + i.totalAmount, 0).toFixed(2));
  // `venda.vencimento` nunca vem preenchido no objeto do app (é coluna
  // gerada só no Postgres — o mapper não a lê de volta), então precisa
  // recalcular aqui. É isso que a SEFAZ checa na regra Y09-40 (NT
  // 2025.001): duplicata única com vencimento == emissão é tratada como
  // à vista e rejeitada (853) se houver dados de cobrança.
  //
  // A nota é datada no momento em que é emitida, não na data da venda: uma
  // venda lançada dias antes saía com emissão no passado (NF 6: emissão
  // 18/09, autorização 24/09), e com mais de 30 dias a SEFAZ recusa.
  // Uma data passada só entra quando escolhida de propósito (`dataEmissao`,
  // ex.: nota do mês anterior, com o contador de acordo), e dentro do limite.
  // Emitida depois do vencimento combinado, a duplicata não pode ficar
  // vencida nem no dia da emissão (853 acima): vai para o dia seguinte.
  const problema = problemaDataEmissao(dataEmissao);
  if (problema) throw new Error(problema);
  const emissao = dataEmissao || hojeISO();
  const vencimentoCombinado = vencimentoDe(venda.data, venda.prazoDias);
  const vencimento = vencimentoCombinado > emissao ? vencimentoCombinado : vencimentoDe(emissao, 1);
  const aPrazo = Number(venda.prazoDias) > 0;

  return {
    integrationId: venda.id,
    effectiveDate: instanteDeEmissao(dataEmissao),
    // effectiveDate é a emissão (dhEmi); a saída (dhSaiEnt) é operationDate
    // (swagger da Spedy, CreateProductInvoiceDto). Sem ela, a nota retroativa
    // saía com saída no dia do envio (NF 243–245: emissão 29/09, saída 15/10).
    // Só vai na retroativa: no dia, a Spedy já usa a hora do envio.
    ...(dataEmissao && dataEmissao < hojeISO() ? { operationDate: instanteDeEmissao(dataEmissao) } : {}),
    operationNature: "Venda de Mercadoria Adquirida/Recebida de Terceiros",
    isFinalCustomer: false,
    receiver: destinatarioDaLoja(loja),
    transport: { freightModality: FREIGHT_MODALITY_SEM_FRETE },
    // "Depósito bancário" é um meio de pagamento à vista pra SEFAZ —
    // pareado com duplicata de vencimento futuro, ela rejeita (853) por
    // contradição. Venda a prazo usa "duplicata mercantil", que é o meio
    // de pagamento que corresponde ao grupo Fatura/duplicates abaixo.
    payments: [{ method: aPrazo ? "commercialDuplicate" : "bankDeposit", amount: total }],
    // O grupo "Fatura" (billing + duplicates, campos irmãos no payload —
    // duplicates NÃO fica dentro de billing) só pode ir em venda a prazo:
    // a SEFAZ rejeita (853, regra Y09-40 da NT 2025.001) uma duplicata
    // única cujo vencimento seja igual à emissão, tratando como à vista.
    ...(aPrazo
      ? {
          billing: { number: "001", originalAmount: total, discountAmount: 0, netAmount: total },
          duplicates: [{ number: "001", dueDate: vencimento, amount: total }],
        }
      : {}),
    // Pedido importado de PDF: clientes como o Atakarejo exigem o número do
    // pedido de compra deles na nota ("NUMERO DO PEDIDO DEVE CONSTAR NA NOTA").
    // Depois, a observação digitada no pedido (campo "Observação" da Nova
    // Venda); a isenção sai sempre, por último.
    additionalInformation: [
      pedidoCompraDaVenda(venda) && `Pedido de compra nº ${pedidoCompraDaVenda(venda)}.`,
      venda.observacaoNf?.trim(),
      OBSERVACAO_ISENCAO,
    ].filter(Boolean).join(" "),
    items,
  };
}

/** Cria a nota na Spedy. Devolve o objeto criado (com `id` e `status: "enqueued"`). */
export async function criarNotaSpedy(payload, emitente) {
  if (EMISSAO_NFE_DESABILITADA) throw new Error(AVISO_EMISSAO_DESABILITADA);
  return chamarSpedy("POST", "/product-invoices", payload, emitente);
}

/** Consulta uma nota pelo id (pra saber se já foi autorizada/rejeitada). */
export async function consultarNotaSpedy(id, emitente) {
  return chamarSpedy("GET", `/product-invoices/${id}`, undefined, emitente);
}

/** Link direto (clicável) pro PDF do DANFe, via o proxy autenticado. */
export function danfeUrlSpedy(id) {
  return `${ENDPOINT}?path=${encodeURIComponent(`/product-invoices/${id}/pdf`)}`;
}

/** XML autorizado da nota (o arquivo que o contador pede e que se guarda por 5 anos). */
export function xmlUrlSpedy(id) {
  return `${ENDPOINT}?path=${encodeURIComponent(`/product-invoices/${id}/xml`)}`;
}

/**
 * Dados do cancelamento (protocolo, data, justificativa) como a Spedy devolve
 * na consulta da nota. A API NÃO tem download do XML do evento de
 * cancelamento (procEventoNFe) — esse só sai pelo portal da Spedy ou da SEFAZ.
 */
export async function obterDadosCancelamentoSpedy(id) {
  const nota = await consultarNotaSpedy(id);
  const c = nota?.cancellation;
  if (!c) return null;
  return { protocolo: c.protocol ?? "", data: c.date ?? "", justificativa: c.justification ?? "" };
}

/**
 * A nota autorizada que já está na Spedy com este integrationId, se houver.
 * Filtra de novo aqui porque a listagem pode ignorar o parâmetro e devolver
 * outras notas.
 */
async function buscarNotaAutorizada(integrationId, emitente) {
  const qs = new URLSearchParams({ integrationId });
  const dados = await chamarSpedy("GET", `/product-invoices?${qs}`, undefined, emitente);
  const lista = Array.isArray(dados) ? dados : dados?.items ?? dados?.data ?? [];
  const achada = lista.find((n) => n?.integrationId === integrationId && n?.status === "authorized");
  // A listagem pode vir resumida: consulta pelo id para ter número, série e chave.
  return achada ? consultarNotaSpedy(achada.id, emitente) : null;
}

const aguardar = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function criarEAguardar(payload, aoCriar) {
  const criada = await criarNotaSpedy(payload);
  await aoCriar?.(criada.id);
  try {
    return await aguardarAutorizacao(criada.id);
  } catch (erro) {
    erro.spedyId = criada.id;
    throw erro;
  }
}

/**
 * O grupo IBSCBS como a Spedy montou no XML da nota recusada ("vBC=300.00,
 * pIBSUF=0.1000, pRedAliq=100.0000, …"), para o aviso dizer o que a SEFAZ
 * recebeu — "Valor do IBS da UF difere do calculado" não diz qual valor.
 */
async function ibsCbsDaRecusada(spedyId) {
  if (!spedyId) return "";
  try {
    const resp = await fetch(xmlUrlSpedy(spedyId));
    if (!resp.ok) return "";
    const doc = new DOMParser().parseFromString(await resp.text(), "application/xml");
    const grupo = doc.getElementsByTagNameNS("*", "IBSCBS")[0];
    if (!grupo) return "";
    const folhas = [];
    const andar = (el) => (el.children.length ? [...el.children].forEach(andar) : folhas.push(el));
    [...grupo.children].forEach(andar);
    return folhas.map((el) => `${el.localName}=${el.textContent.trim()}`).join(", ");
  } catch {
    return "";
  }
}

/**
 * Cria a nota e espera a autorização; recusada por causa do IBS/CBS, emite
 * de novo sem o grupo (mesmo integrationId, como reemitir uma rejeitada).
 * Devolve { nota, aviso } — o aviso diz quando saiu sem IBS/CBS e por quê.
 */
async function emitirComIbsCbs(payload, aoCriar) {
  try {
    return { nota: await criarEAguardar(payload, aoCriar), aviso: "" };
  } catch (erro) {
    if (!recusaPorIbsCbs(erro)) throw erro;
    // Lido antes de reemitir: a reemissão reaproveita a nota na Spedy.
    const enviado = await ibsCbsDaRecusada(erro.spedyId);
    const nota = await criarEAguardar(semIbsCbs(payload), aoCriar);
    return {
      nota,
      aviso: `A NF-e ${nota.number ?? ""} foi autorizada SEM o IBS/CBS: a nota com o IBS/CBS foi recusada.\n\n` +
        `${erro.message}\n\n` +
        `IBS/CBS que a Spedy mandou: ${enviado || "XML da nota recusada não disponível na Spedy"}\n\n` +
        "Mande esta mensagem (print) para quem cuida do sistema, para ajustar o formato.",
    };
  }
}

/** Aviso quando o XML autorizado não trouxe o grupo IBS/CBS (a Spedy ignorou os campos). */
// A NF 346 saiu sem o grupo e sem aviso: o XML não veio logo depois da
// autorização (xmlDaNota tenta de novo) e a falta dele passava calada.
const avisoSemIbsCbsNoXml = (nota, xml) => {
  if (!xml) {
    return `A NF-e ${nota.number ?? ""} foi autorizada, mas não deu para conferir no XML se o IBS/CBS saiu. ` +
      "Baixe o XML em Notas Fiscais e procure por IBSCBS.";
  }
  return xml.temIbsCbs ? "" :
    `A NF-e ${nota.number ?? ""} foi autorizada, mas o XML saiu sem o IBS/CBS (CST ${IBS_CBS_CST}, ` +
    `cClassTrib ${IBS_CBS_CLASSIFICACAO}): a Spedy não usou os campos enviados. Confira no painel da Spedy ` +
    "se \"Habilitar campos da Reforma Tributária\" está ligado (configurações gerais da empresa).";
};

/**
 * A emissão é assíncrona (a Spedy enfileira e manda pra SEFAZ depois), por
 * isso consulta de novo algumas vezes com um intervalo curto antes de
 * desistir — mesma lógica usada com o Omie, só que aqui dá pra trocar por
 * webhook mais pra frente sem mexer em quem chama esta função.
 */
export async function aguardarAutorizacao(id, emitente) {
  const tentativas = 8;

  for (let tentativa = 1; tentativa <= tentativas; tentativa++) {
    const nota = await consultarNotaSpedy(id, emitente);

    if (nota?.status === "authorized") return nota;
    if (nota?.status === "rejected") {
      const motivo = nota.processingDetail?.message || nota.processingDetail?.code || "motivo não informado pela Spedy";
      throw new Error(`Nota rejeitada pela SEFAZ: ${motivo}`);
    }

    if (tentativa < tentativas) await aguardar(2000);
  }

  throw new Error(
    "Nota enfileirada, mas ainda não foi autorizada — confira de novo em alguns segundos."
  );
}

/**
 * Orquestra o fluxo inteiro: monta a nota, cria (enfileira) e espera a
 * autorização da SEFAZ. É essa função que o botão "Emitir NF-e" na tela de
 * Vendas chama (no lugar de emitirNfeParaVenda do src/lib/omie.js).
 */
export async function emitirNfeParaVenda({ venda, loja, produtosPorId, dataEmissao }) {
  const payload = montarNotaSpedy({ venda, loja, produtosPorId, dataEmissao });
  let nota;
  let avisoIbsCbs = "";
  try {
    ({ nota, aviso: avisoIbsCbs } = await emitirComIbsCbs(payload));
  } catch (erro) {
    // A nota vai com integrationId = id da venda, então a Spedy não cria
    // uma segunda: se a primeira já foi autorizada (ex.: ficou presa num
    // fechamento de mês e a Spedy reprocessou depois de reabrir), o POST
    // volta 400 "Nota fiscal está autorizada". A nota existe e vale — só
    // falta o app saber dela.
    if (erro.status !== 400 || !/autorizada/i.test(erro.message)) throw erro;
    nota = await buscarNotaAutorizada(venda.id);
    if (!nota) {
      throw new Error(
        "A Spedy diz que a nota desta venda já está autorizada, mas não deu para encontrá-la " +
        "pela API. Confira no painel da Spedy (a nota sai com o id da venda como código de " +
        "integração) antes de tentar emitir de novo.",
        { cause: erro }
      );
    }
  }

  // A data que vale é a que saiu no XML autorizado (dhEmi), não a pedida:
  // a Spedy pode ignorar o effectiveDate e emitir com a data do dia — aí o
  // app gravava a data pedida e a nota caía no mês errado (Notas Fiscais, SPED).
  // Sem XML, agora: o effectiveDate da consulta é só o eco do que foi pedido.
  const xml = await xmlDaNota(nota.id);
  const emitidaEm = xml?.emitidaEm || new Date().toISOString();
  const retroativa = dataEmissao && dataEmissao < hojeISO();
  const diaEmitido = diaEmBrasilia(emitidaEm);
  const diaSaida = xml?.saidaEm ? diaEmBrasilia(xml.saidaEm) : diaEmitido;
  const avisos = [
    retroativa && (diaEmitido !== dataEmissao || diaSaida !== dataEmissao)
      && `A NF-e ${nota.number ?? ""} foi autorizada, mas saiu com emissão ${formatarData(diaEmitido)} e saída ${formatarData(diaSaida)}, não ${formatarData(dataEmissao)}: a Spedy não aplicou a data pedida.`,
    avisoIbsCbs || avisoSemIbsCbsNoXml(nota, xml),
  ].filter(Boolean);

  return {
    spedyId: nota.id,
    nfeStatus: "autorizada",
    nfeNumero: nota.number ?? null,
    nfeSerie: nota.series ?? null,
    nfeChave: nota.accessKey ?? null,
    nfeDanfeUrl: danfeUrlSpedy(nota.id),
    nfeEmitidaEm: emitidaEm,
    // Motivo em nota autorizada = cancelamento pedido ("Cancelando…" em Vendas).
    nfeMotivoCancelamento: "",
    // Só para avisar quem emitiu; não vai para o banco (o mapper ignora).
    ...(avisos.length ? { aviso: avisos.join("\n\n") } : {}),
  };
}

/** "2026-09-20T12:00:00-03:00" → "2026-09-20", o dia no horário de Brasília. */
function diaEmBrasilia(instante) {
  const d = new Date(instante);
  if (Number.isNaN(d.getTime())) return String(instante).slice(0, 10);
  return new Date(d.getTime() - 3 * 3_600_000).toISOString().slice(0, 10);
}

/** Dados do XML autorizado (dhEmi, dhSaiEnt…), ou null se o XML não vier. */
async function xmlDaNota(id) {
  // Logo depois da autorização o XML às vezes ainda não está pronto.
  for (let tentativa = 1; tentativa <= 4; tentativa++) {
    try {
      const resp = await fetch(xmlUrlSpedy(id));
      if (resp.ok) {
        const dados = dadosDoXmlNfe(await resp.text());
        if (dados.chave) return dados;
      }
    } catch {
      // tenta de novo
    }
    if (tentativa < 4) await aguardar(2000);
  }
  return null;
}

/** Pede o cancelamento de uma nota autorizada, com a justificativa exigida pela SEFAZ. */
export async function cancelarNotaSpedy(id, motivo) {
  return chamarSpedy("DELETE", `/product-invoices/${id}`, { reason: motivo });
}

/**
 * O cancelamento também é assíncrono — mesma lógica de espera da emissão,
 * só que aguardando o status virar "canceled" em vez de "authorized". Na
 * prática demora mais que autorizar (visto num teste real: passou dos 16s
 * que bastavam pra emissão), por isso mais tentativas aqui.
 */
export async function aguardarCancelamento(id) {
  const tentativas = 15;

  for (let tentativa = 1; tentativa <= tentativas; tentativa++) {
    const nota = await consultarNotaSpedy(id);

    if (nota?.status === "canceled") return nota;
    if (tentativa < tentativas) await aguardar(2000);
  }

  // emAndamento: a tela marca a nota como "Cancelando…" e oferece conferir depois.
  throw Object.assign(new Error(
    "O cancelamento está em andamento na Spedy, esperando a confirmação da SEFAZ (às vezes " +
    "demora alguns minutos). A nota fica como \"Cancelando…\": clique em Conferir daqui a pouco " +
    "— o app só confere a situação, sem pedir o cancelamento outra vez."
  ), { emAndamento: true });
}

/**
 * Cancelamento já pedido e ainda na fila da Spedy. Durante o processamento
 * a nota continua "authorized", e só o processingDetail diz que há um
 * cancelamento andando ("Cancelamento da nota fiscal está em processamento").
 */
function cancelamentoEmAndamento(nota) {
  if (!nota) return false;
  if (nota.status !== "canceled" && /cancel/i.test(nota.status ?? "")) return true;
  return /cancelamento/i.test(nota.processingDetail?.message ?? "") && /processamento/i.test(nota.processingDetail?.message ?? "");
}

/**
 * Orquestra o cancelamento: pede, espera confirmar e devolve os campos que
 * a tela de Vendas usa pra atualizar o status da venda.
 */
export async function cancelarNfeDaVenda({ spedyId, motivo }) {
  const pronto = { nfeStatus: "cancelada", nfeMotivoCancelamento: motivo };

  // Consulta antes de pedir: se um clique anterior já cancelou (a
  // confirmação demora e a espera pode estourar antes), a Spedy recusa um
  // segundo pedido com "A nota fiscal não pode ser cancelada". Aqui isso vira
  // só a atualização do status no app.
  const antes = await consultarNotaSpedy(spedyId);
  if (antes?.status === "canceled") return pronto;
  // Já tem um cancelamento andando (de um clique anterior): só espera
  // terminar, sem pedir de novo — a Spedy recusaria com "Existe outro
  // processamento em andamento".
  if (cancelamentoEmAndamento(antes)) {
    await aguardarCancelamento(spedyId);
    return pronto;
  }
  if (antes?.status && antes.status !== "authorized") {
    throw new Error(
      `A Spedy informa a nota como "${antes.status}"${detalhe(antes)} — só dá para cancelar nota autorizada.`
    );
  }

  try {
    await cancelarNotaSpedy(spedyId, motivo);
  } catch (erro) {
    // Recusou: confere de novo — pode ter cancelado entre a consulta e o pedido.
    const depois = await consultarNotaSpedy(spedyId).catch(() => null);
    if (depois?.status === "canceled") return pronto;
    if (cancelamentoEmAndamento(depois) || /processamento em andamento/i.test(erro.message)) {
      await aguardarCancelamento(spedyId);
      return pronto;
    }
    throw new Error(
      `${erro.message}\n\nSituação da nota na Spedy: "${depois?.status ?? "não consultada"}"${detalhe(depois)}. ` +
      "A SEFAZ só aceita cancelar em até 24 horas depois da autorização.",
      { cause: erro }
    );
  }
  await aguardarCancelamento(spedyId);
  return pronto;
}

/*
 * ─── Carta de correção (CC-e) do código e da descrição dos produtos ────────
 *
 * As notas emitidas pela Spedy até 29/09/2026 saíram com o id interno do
 * produto (UUID com hífens) no cProd, e o sistema de entrada de nota de
 * clientes como a Rede Mais recusa. O código do produto não mexe em valor,
 * quantidade, imposto nem destinatário, então dá para corrigir por CC-e sem
 * cancelar a nota.
 *
 * Em 01/10 entrou também a descrição: saco saía só "Saco 10 kg" (ver
 * descricaoDaNota).
 *
 * O texto sai do XML autorizado da própria nota (não da venda, que pode ter
 * mudado depois): cada item com cProd de UUID ou descrição diferente da do
 * cadastro vira "item N: onde se le X, leia-se Y". A SEFAZ vale a última
 * CC-e da nota, então o texto sempre traz todas as correções do item.
 *
 * O endereço da CC-e na API da Spedy NÃO foi conferido na documentação
 * (bloqueada no ambiente em que isto foi escrito), e o primeiro palpite
 * (POST …/correction-letter) voltou 404 em produção. Por isso tenta os
 * endereços prováveis em ordem: 404/405 quer dizer que aquele endereço não
 * existe — nada chegou à SEFAZ — e passa para o próximo. Qualquer outra
 * resposta (sucesso ou recusa de verdade) para ali. O corpo leva o texto nos
 * nomes de campo mais prováveis; a API ignora os que não conhece.
 */

/**
 * Notas emitidas antes disto podem ter código ou descrição errados: a NF 43
 * saiu com UUID (provavelmente aparelho com a versão antiga do app aberta).
 * Desde 01/10 o api/spedy.js recusa nota com código de UUID.
 */
export const CODIGO_ERRADO_ATE = "2026-10-02";
/** CC-e enviada antes disto só corrigiu o código — confere de novo a descrição. */
export const CCE_SO_CODIGO_ATE = "2026-10-01T12:00:00Z";

/** A nota entra na correção: autorizada, da época do erro e sem CC-e completa. */
export function precisaConferirCce({ status, spedyId, emitidaEm, cceEm }) {
  return status === "autorizada" && !!spedyId && String(emitidaEm || "") < CODIGO_ERRADO_ATE
    && (!cceEm || String(cceEm) < CCE_SO_CODIGO_ATE);
}

const CAMINHOS_CCE = [
  ["POST", (id) => `/product-invoices/${id}/correction-letters`],
  ["POST", (id) => `/product-invoices/${id}/correction`],
  ["POST", (id) => `/product-invoices/${id}/corrections`],
  ["PUT", (id) => `/product-invoices/${id}/correction-letter`],
  ["POST", (id) => `/product-invoices/${id}/events/correction-letter`],
  ["POST", (id) => `/product-invoices/${id}/cce`],
];

async function enviarCartaCorrecao(spedyId, texto) {
  // `letter` é o campo que a Spedy pede ("The Letter field is required",
  // HTTP 400 em produção); os outros ficam por garantia e são ignorados.
  const corpo = { letter: texto, correction: texto, text: texto, correctionText: texto, description: texto, reason: texto };
  const tentativas = [];
  for (const [metodo, caminho] of CAMINHOS_CCE) {
    try {
      return await chamarSpedy(metodo, caminho(spedyId), corpo);
    } catch (erro) {
      if (erro.status !== 404 && erro.status !== 405) throw erro;
      tentativas.push(`${metodo} ${caminho("{id}")} → HTTP ${erro.status}`);
    }
  }
  throw new Error(
    "A Spedy não aceitou a carta de correção em nenhum dos endereços testados (nada foi enviado à SEFAZ):\n• " +
    tentativas.join("\n• ")
  );
}
// A SEFAZ aceita de 15 a 1000 caracteres em xCorrecao.
const CCE_MIN = 15;
const CCE_MAX = 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Itens do XML com código (cProd de UUID) ou descrição diferentes do
 * cadastro: { item, codigo: { errado, certo } | null, descricao: { errada, certa } | null }.
 */
export function itensACorrigir(xml, produtosPorId) {
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  const tag = (raiz, nome) => raiz?.getElementsByTagNameNS("*", nome)?.[0]?.textContent?.trim() ?? "";
  const porCodigo = Object.fromEntries(
    Object.values(produtosPorId).filter((p) => p.codigo).map((p) => [String(p.codigo).trim(), p])
  );
  return [...doc.getElementsByTagNameNS("*", "det")]
    .map((det, i) => {
      const prod = det.getElementsByTagNameNS("*", "prod")[0];
      const item = Number(det.getAttribute("nItem")) || i + 1;
      const cProd = tag(prod, "cProd");
      const xProd = tag(prod, "xProd");
      const uuid = UUID.test(cProd);
      const produto = uuid ? (produtosPorId[cProd.toLowerCase()] ?? produtosPorId[cProd]) : porCodigo[cProd];
      if (!produto) {
        if (uuid) throw new Error(`O item ${item} (${xProd}) tem o código ${cProd}, que não é de nenhum produto do cadastro.`);
        return null; // código que não é UUID nem do cadastro: não mexe
      }
      const certo = codigoDaNota(produto);
      const certa = descricaoDaNota(produto);
      return {
        item,
        codigo: uuid ? { errado: cProd, certo } : null,
        descricao: xProd !== certa ? { errada: xProd, certa } : null,
      };
    })
    .filter((i) => i && (i.codigo || i.descricao));
}

/** Texto da CC-e; encurta (tira o que estava escrito antes) se passar de 1000 caracteres. */
export function textoCartaCorrecao(itens) {
  const inicio = "Correcao do codigo e/ou da descricao do produto, sem alteracao de valores, quantidades ou tributos. ";
  const partes = (i, completo) => [
    i.codigo && (completo ? `onde se le codigo ${i.codigo.errado}, leia-se ${i.codigo.certo}` : `codigo ${i.codigo.certo}`),
    i.descricao && (completo ? `onde se le descricao "${i.descricao.errada}", leia-se "${i.descricao.certa}"` : `descricao ${i.descricao.certa}`),
  ].filter(Boolean).join("; ");
  const formatos = [
    (i) => `Item ${i.item}: ${partes(i, true)}.`,
    (i) => `Item ${i.item}: ${partes(i, false)}.`,
  ];
  for (const f of formatos) {
    const texto = inicio + itens.map(f).join(" ");
    if (texto.length <= CCE_MAX) return texto;
  }
  throw new Error(`A nota tem ${itens.length} itens a corrigir — não cabem numa carta de correção (máx. ${CCE_MAX} caracteres).`);
}

/**
 * CC-e com o texto e o motivo escolhidos na tela: "Motivo: detalhe". Sem
 * acentos, como a automática. Devolve { texto }.
 */
export async function enviarCartaCorrecaoLivre({ spedyId, motivo, detalhe }) {
  const texto = `${motivo}: ${String(detalhe || "").trim()}`
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ").trim();
  if (texto.length < CCE_MIN) throw new Error(`Descreva melhor a correção (mínimo ${CCE_MIN} caracteres).`);
  if (texto.length > CCE_MAX) throw new Error(`O texto tem ${texto.length} caracteres; a SEFAZ aceita até ${CCE_MAX}.`);
  await enviarCartaCorrecao(spedyId, texto);
  return { texto };
}

/**
 * Corrige código e descrição de uma nota por CC-e. Devolve { texto } quando
 * enviou, ou { semErro: true } quando não há o que corrigir — inclusive
 * quando a nota já teve CC-e do código (`jaCorrigiuCodigo`) e a descrição
 * está certa.
 */
export async function corrigirCodigosDaNota({ spedyId, produtosPorId, jaCorrigiuCodigo = false }) {
  const resp = await fetch(xmlUrlSpedy(spedyId));
  if (!resp.ok) throw new Error(`Não consegui baixar o XML da nota (HTTP ${resp.status}).`);
  const itens = itensACorrigir(await resp.text(), produtosPorId);
  if (!itens.length || (jaCorrigiuCodigo && !itens.some((i) => i.descricao))) return { semErro: true };
  const texto = textoCartaCorrecao(itens);
  await enviarCartaCorrecao(spedyId, texto);
  return { texto };
}

/*
 * ─── Venda no painel da Spedy (POST /v1/orders) ─────────────────────────────
 *
 * A NF-e continua saindo por /product-invoices (montarNotaSpedy acima): é lá
 * que vão CST, isenção, duplicata e o resto que já foi acertado com a SEFAZ.
 * A "venda" da Spedy é só o registro comercial, pra operação aparecer na aba
 * Vendas do painel, concluída quando a nota é autorizada e cancelada quando a
 * nota é cancelada.
 *
 * `autoIssueMode: "disabled"` é o que importa aqui: sem ele a Spedy emitiria
 * uma SEGUNDA nota a partir da venda, com a tributação do backoffice.
 *
 * `transactionId` é o id da venda no app — a Spedy não duplica a venda se
 * vier de novo, e é por ele que a venda é achada na hora de cancelar (não
 * precisa guardar mais um id no banco).
 */

function montarVendaSpedy({ venda, loja, produtosPorId }) {
  const itens = (venda.itens ?? []).filter((i) => i.natureza !== "bonificacao");
  const items = itens.map((item) => {
    const produto = produtosPorId[item.produtoId];
    const nome = produto ? descricaoDaNota(produto) : item.produtoId;
    return {
      description: nome,
      quantity: item.qty,
      price: item.precoUnitario,
      amount: Number((item.qty * item.precoUnitario).toFixed(2)),
      product: { code: produto?.codigo?.trim() || item.produtoId, name: nome, price: item.precoUnitario, invoiceModel: "productInvoice" },
    };
  });
  const amount = Number(items.reduce((soma, i) => soma + i.amount, 0).toFixed(2));
  const endereco = separarNumero(loja.numero, loja.complemento);

  return {
    transactionId: venda.id,
    // Meio-dia de Aracaju: a data da venda não escorrega de dia no fuso.
    date: `${venda.data}T12:00:00-03:00`,
    amount,
    discountAmount: 0,
    status: "completed",
    autoIssueMode: "disabled",
    sendEmailToCustomer: false,
    paymentMethod: Number(venda.prazoDias) > 0 ? "other" : "bankTransfer",
    customer: {
      name: corta(loja.nome || loja.razaoSocial, 60),
      // A Spedy exige razão social na venda (400 "Razão social é
      // obrigatório"); sem ela na ficha, vai o nome — igual ao da NF-e.
      legalName: corta(loja.razaoSocial || loja.nome, 60),
      federalTaxNumber: soDigitos(loja.cnpjCpf) || undefined,
      stateTaxNumber: soDigitos(loja.ie) || undefined,
      address: {
        street: corta(loja.logradouro, 60),
        number: endereco.numero,
        additionalInformation: corta(endereco.complemento, 60),
        district: corta(loja.bairro, 60),
        postalCode: soDigitos(loja.cep) || undefined,
        city: { name: loja.cidade, state: String(loja.uf || "").toLowerCase() || undefined },
      },
    },
    items,
  };
}

const diaDeslocado = (dataISO, dias) => {
  const d = new Date(`${dataISO}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
};

/**
 * A venda que já está na Spedy com este transactionId, se houver. A listagem
 * exige período (initialDate/endDate); a venda é gravada com a data da venda
 * ao meio-dia, então um dia de folga para cada lado basta.
 */
async function buscarVendaSpedy({ id: transactionId, data }) {
  const qs = new URLSearchParams({
    initialDate: `${diaDeslocado(data, -1)}T00:00:00-03:00`,
    endDate: `${diaDeslocado(data, 1)}T23:59:59-03:00`,
    transactionId,
  });
  const dados = await chamarSpedy("GET", `/orders?${qs}`);
  const lista = Array.isArray(dados) ? dados : dados?.items ?? [];
  return lista.find((o) => o?.transactionId === transactionId) ?? null;
}

/** Garante que a venda existe na Spedy (cria se ainda não existir) e devolve ela. */
export async function registrarVendaSpedy({ venda, loja, produtosPorId }) {
  if (!loja) throw new Error("Essa venda não está ligada a nenhuma loja.");
  const existente = await buscarVendaSpedy(venda);
  if (existente) return existente;
  return chamarSpedy("POST", "/orders", montarVendaSpedy({ venda, loja, produtosPorId }));
}

/**
 * Marca a venda como cancelada na Spedy. Uma venda cuja nota foi emitida
 * antes desta integração ainda não existe lá: é criada e cancelada em
 * seguida, pra nota cancelada aparecer do mesmo jeito no painel.
 */
export async function cancelarVendaSpedy({ venda, loja, produtosPorId, motivo }) {
  const pedido = await registrarVendaSpedy({ venda, loja, produtosPorId });
  if (pedido?.status === "canceled") return pedido;
  return chamarSpedy("DELETE", `/orders/${pedido.id}/cancel`, { reason: motivo });
}

/** Motivo que a Spedy anexa ao status da nota, quando há. */
function detalhe(nota) {
  const d = nota?.processingDetail;
  const texto = d?.message || d?.description || d?.code;
  return texto ? ` (${texto})` : "";
}

/*
 * ─── Nota de devolução (NF-e de entrada emitida pela distribuidora) ─────────
 *
 * Quando o cliente devolve mercadoria, quem emite a nota de devolução é, em
 * regra, o próprio cliente (se tem IE) — essa nota chega pelas notas
 * recebidas, que vêm direto da SEFAZ (lib/sefaz.js). Quando ele não emite (sem IE, produtor, pessoa
 * física, ou por orientação do contador), a distribuidora emite uma NF-e de
 * ENTRADA com finalidade "devolução", referenciando a chave da NF-e de venda.
 *
 * Diferenças para a nota de venda (montarNotaSpedy):
 *   - operationType "incoming" (tpNF 0) e purposeType "devolution" (finNFe 4);
 *   - referencedDocuments com a chave da nota original (NFref), obrigatório
 *     em nota de devolução;
 *   - CFOP de entrada correspondente (5.101 → 1.201, 5.102 → 1.202, e os
 *     equivalentes 6.xxx → 2.xxx em operação interestadual);
 *   - sem cobrança: pagamento "noPayment" (tPag 90), valor zero.
 * A tributação do item (CST 40, isenção do RICMS/SE) é a mesma da venda —
 * a devolução desfaz a operação nas mesmas condições.
 */

const CFOP_DEVOLUCAO = { 101: 201, 102: 202 };

/** CFOP de entrada da devolução a partir do CFOP da venda (5101 → 1201). */
export function cfopDevolucao(cfopVenda) {
  const c = Number(String(cfopVenda).replace(".", ""));
  const grupo = Math.floor(c / 1000);
  const final = CFOP_DEVOLUCAO[c % 1000];
  if (!final || (grupo !== 5 && grupo !== 6)) {
    throw new Error(
      `Não sei o CFOP de devolução para a venda com CFOP ${cfopVenda}. Confirme com o contador antes de emitir.`
    );
  }
  return (grupo === 5 ? 1000 : 2000) + final;
}

/**
 * Corpo de POST /product-invoices da nota de devolução. `itens` são os
 * itens da venda com a quantidade devolvida em `qty` (preço igual ao da
 * venda). `id` é o id do registro no app, usado como integrationId.
 */
export function montarNotaDevolucao({ id, venda, loja, produtosPorId, itens, motivo }) {
  if (!loja) throw new Error("Essa venda não está ligada a nenhuma loja.");
  if (!venda.nfeChave) throw new Error("A venda não tem a chave da NF-e — sem ela não dá para referenciar a devolução.");
  const pendencias = pendenciasNfe(loja);
  if (pendencias.length) {
    throw new Error(
      `O cadastro da loja "${loja.nome}" não está pronto para NF-e:\n• ${pendencias.join("\n• ")}`
    );
  }
  const devolvidos = itens.filter((i) => Number(i.qty) > 0);
  if (!devolvidos.length) throw new Error("Informe a quantidade devolvida de pelo menos um item.");

  const items = devolvidos.map((item) => {
    const produto = produtosPorId[item.produtoId];
    if (!produto) throw new Error(`Produto ${item.produtoId} não encontrado.`);
    return itemDaNota({ produto, item, cfop: cfopDevolucao(cfopDeVenda(produto)) });
  });

  const referencia = `Devolução referente à NF-e nº ${venda.nfeNumero ?? "?"}` +
    `${venda.nfeSerie != null ? `, série ${venda.nfeSerie}` : ""}, chave ${venda.nfeChave}.`;

  return {
    integrationId: id,
    effectiveDate: new Date().toISOString(),
    operationType: "incoming",
    purposeType: "devolution",
    operationNature: "Devolução de venda",
    referencedDocuments: [{ accessKey: soDigitos(venda.nfeChave) }],
    isFinalCustomer: false,
    receiver: destinatarioDaLoja(loja),
    transport: { freightModality: FREIGHT_MODALITY_SEM_FRETE },
    payments: [{ method: "noPayment", amount: 0 }],
    additionalInformation: [referencia, motivo ? `Motivo: ${motivo}.` : "", OBSERVACAO_ISENCAO]
      .filter(Boolean).join(" "),
    items,
  };
}

/** Campos do registro no app a partir da nota autorizada na Spedy. */
export const camposDaNotaAutorizada = (nota) => ({
  spedyId: nota.id,
  nfeStatus: "autorizada",
  nfeErro: "",
  numero: nota.number ?? null,
  serie: nota.series ?? null,
  chave: nota.accessKey ?? "",
  emitidaEm: new Date().toISOString(),
});

/**
 * Emite a nota de devolução e espera a SEFAZ autorizar (mesmo fluxo da
 * venda). `aoCriar(spedyId)` é chamado assim que a Spedy aceita a nota,
 * antes da espera: se a espera estourar, o app já sabe qual nota conferir
 * depois e não emite uma segunda. Devolve { campos, aviso } — o aviso diz
 * quando a nota saiu sem o IBS/CBS.
 */
export async function emitirNotaDevolucao({ aoCriar, ...args }) {
  const payload = montarNotaDevolucao(args);
  const { nota, aviso } = await emitirComIbsCbs(payload, aoCriar);
  return { campos: camposDaNotaAutorizada(nota), aviso: aviso || avisoSemIbsCbsNoXml(nota, await xmlDaNota(nota.id)) };
}

/*
 * ─── Remessa de caixas IFCO (NF-e de saída, CFOP 5.920) ─────────────────────
 *
 * As caixas IFCO são vasilhame retornável: vão ao cliente com a fruta e
 * voltam vazias. A saída delas tem nota própria, separada da venda:
 *   - CFOP 5.920 "Remessa de vasilhame ou sacaria" (6.920 quando o cliente é
 *     de fora de Sergipe); o retorno, quando o cliente emite, é 1.921/2.921;
 *   - natureza "Remessa de vasilhame", finalidade normal, sem cobrança
 *     (pagamento "noPayment", tPag 90);
 *   - um item só: a caixa IFCO, com a quantidade e o valor de cada caixa;
 *   - ICMS CST 40 (isenta) pelo Convênio ICMS 88/91 (vasilhame retornável);
 *     PIS/COFINS CST 08 (sem incidência: não há receita);
 *   - sem o grupo IBS/CBS: o enquadramento da venda (cClassTrib 200014,
 *     hortifrúti) não vale para caixa plástica, e remessa não é operação
 *     onerosa. Se o contador indicar um cClassTrib, entra aqui.
 * Tributação e NCM ficam nas constantes abaixo para ajustar com o contador.
 */

export const IFCO_NCM = "39231090"; // caixas plásticas (NCM 3923.10.90)
export const IFCO_CODIGO = "IFCO";
export const IFCO_DESCRICAO = "Caixa plastica IFCO retornavel (vasilhame)";
const IFCO_ICMS_CST = "40";
const IFCO_PIS_COFINS_CST = "08";
const UF_EMPRESA = "SE";
const OBSERVACAO_VASILHAME =
  "Remessa de vasilhame retornavel (caixas IFCO). ICMS isento conforme Convenio ICMS 88/91.";

/** CFOP da remessa: 5.920 dentro de Sergipe, 6.920 para outro estado. */
export function cfopRemessaVasilhame(loja) {
  const uf = String(loja?.uf || UF_EMPRESA).trim().toUpperCase();
  return uf === UF_EMPRESA ? 5920 : 6920;
}

/**
 * Corpo de POST /product-invoices da remessa de caixas IFCO. `venda` é
 * opcional: quando há, a nota cita o pedido e a NF-e da venda.
 */
export function montarNotaRemessaIfco({ id, loja, caixas, valorUnitario, venda, observacao }) {
  if (!loja) throw new Error("Escolha o cliente que recebe as caixas.");
  const pendencias = pendenciasNfe(loja);
  if (pendencias.length) {
    throw new Error(
      `O cadastro da loja "${loja.nome}" não está pronto para NF-e:\n• ${pendencias.join("\n• ")}\n\n` +
      "Corrija em Clientes → abrir a loja → Editar, e emita de novo."
    );
  }
  const qtd = Number(caixas);
  if (!Number.isInteger(qtd) || qtd <= 0) throw new Error("Informe quantas caixas IFCO vão na remessa.");
  const unitario = Number(Number(valorUnitario).toFixed(2));
  if (!(unitario > 0)) throw new Error("Informe o valor de cada caixa IFCO (vai declarado na nota).");

  const total = Number((qtd * unitario).toFixed(2));
  const cfop = cfopRemessaVasilhame(loja);
  const referencia = venda
    ? `Caixas do pedido nº ${venda.numero ?? "?"}` +
      (venda.nfeNumero ? `, NF-e de venda nº ${venda.nfeNumero}${venda.nfeSerie != null ? ` série ${venda.nfeSerie}` : ""}` : "") + "."
    : "";

  return {
    integrationId: id,
    effectiveDate: new Date().toISOString(),
    operationNature: "Remessa de vasilhame",
    isFinalCustomer: false,
    receiver: destinatarioDaLoja(loja),
    transport: { freightModality: FREIGHT_MODALITY_SEM_FRETE },
    payments: [{ method: "noPayment", amount: 0 }],
    additionalInformation: [referencia, observacao?.trim(), OBSERVACAO_VASILHAME].filter(Boolean).join(" "),
    items: [{
      code: IFCO_CODIGO,
      description: IFCO_DESCRICAO,
      ncm: IFCO_NCM,
      cfop,
      unit: "UN",
      quantity: qtd,
      unitAmount: unitario,
      totalAmount: total,
      unitTax: "UN",
      quantityTax: qtd,
      unitTaxAmount: unitario,
      taxes: {
        icms: { origin: 0, cst: IFCO_ICMS_CST },
        pis: { cst: IFCO_PIS_COFINS_CST },
        cofins: { cst: IFCO_PIS_COFINS_CST },
      },
    }],
  };
}

/**
 * Emite a remessa e espera a SEFAZ autorizar. `aoCriar(spedyId)` como na
 * devolução: assim que a Spedy aceita, o app guarda o id para conferir
 * depois se a espera estourar. Devolve os campos do registro autorizado.
 */
export async function emitirNotaRemessaIfco({ aoCriar, ...args }) {
  const payload = montarNotaRemessaIfco(args);
  const nota = await criarEAguardar(payload, aoCriar);
  return { ...camposDaNotaAutorizada(nota), cfop: payload.items[0].cfop };
}

/*
 * ─── Recuperar NF-e canceladas de pedidos já apagados ───────────────────────
 *
 * Antes da migracao-52, apagar um pedido com NF-e cancelada levava a nota
 * junto. A Spedy continua com todas: lista as notas de lá, fica com as
 * canceladas que o app não conhece (nenhuma venda, arquivo ou devolução com
 * aquele id da Spedy) e monta o registro de nfe_arquivadas a partir do XML —
 * a fonte oficial de número, série, chave, emissão, destinatário e valor.
 */

const PAGINA_SPEDY = 100;

/** Repete a chamada quando a Spedy limita as requisições (HTTP 429): 2, 4, 8... segundos. */
async function comEsperaSpedy(chamada) {
  for (let tentativa = 1; ; tentativa++) {
    try {
      return await chamada();
    } catch (e) {
      if (e.status !== 429 || tentativa >= 6) throw e;
      await aguardar(2 ** tentativa * 1000);
    }
  }
}

/** Todas as notas de produto da conta, página por página. */
export async function listarNotasSpedy() {
  const vistas = new Map();
  for (let page = 1; page <= 500; page++) {
    const qs = new URLSearchParams({ page: String(page), pageSize: String(PAGINA_SPEDY) });
    const dados = await comEsperaSpedy(() => chamarSpedy("GET", `/product-invoices?${qs}`));
    const lista = Array.isArray(dados) ? dados : dados?.items ?? dados?.data ?? [];
    // A API pode ignorar a paginação e devolver sempre a mesma página.
    const novas = lista.filter((n) => n?.id && !vistas.has(n.id));
    for (const n of novas) vistas.set(n.id, n);
    const total = Number(dados?.totalCount ?? dados?.total);
    // Página com menos de PAGINA_SPEDY não é a última: a Spedy pode limitar
    // o tamanho da página abaixo do pedido, e parar ali deixava de fora as
    // notas mais antigas (a NF 113 sumia assim). Só para quando nada novo vem.
    if (!novas.length || dados?.hasNext === false
      || (Number.isFinite(total) && total > 0 && vistas.size >= total)) break;
  }
  return [...vistas.values()];
}

/**
 * A nota da Spedy criada com este integrationId (qualquer situação), ou null.
 * Serve para o registro que ficou "processando" sem o id da Spedy: o app foi
 * fechado ou recarregado no meio da emissão, antes de a Spedy responder.
 * Tenta a listagem filtrada; se a Spedy ignorar o filtro, varre a conta toda.
 * Entre várias (reemissão), fica com a autorizada, senão a mais recente.
 */
export async function buscarNotaPorIntegrationId(integrationId) {
  if (!integrationId) return null;
  const escolher = (lista) => {
    const doRegistro = lista.filter((n) => n?.id && n?.integrationId === integrationId);
    if (!doRegistro.length) return null;
    return doRegistro.find((n) => n.status === "authorized")
      ?? doRegistro.sort((a, b) => String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? "")))[0];
  };
  const qs = new URLSearchParams({ integrationId });
  const dados = await comEsperaSpedy(() => chamarSpedy("GET", `/product-invoices?${qs}`));
  let achada = escolher(Array.isArray(dados) ? dados : dados?.items ?? dados?.data ?? []);
  if (!achada) achada = escolher(await listarNotasSpedy());
  // A listagem pode vir resumida: consulta pelo id para ter número, série e chave.
  return achada ? consultarNotaSpedy(achada.id) : null;
}

/** Os dados que importam do XML da NF-e (procNFe ou NFe). */
export function dadosDoXmlNfe(xml) {
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  const tag = (raiz, nome) => raiz?.getElementsByTagNameNS("*", nome)?.[0]?.textContent?.trim() ?? "";
  const ide = doc.getElementsByTagNameNS("*", "ide")[0];
  const dest = doc.getElementsByTagNameNS("*", "dest")[0];
  const infNFe = doc.getElementsByTagNameNS("*", "infNFe")[0];
  const chave = tag(doc, "chNFe") || String(infNFe?.getAttribute("Id") ?? "").replace(/^NFe/, "");
  return {
    numero: Number(tag(ide, "nNF")) || null,
    serie: tag(ide, "serie") === "" ? null : Number(tag(ide, "serie")),
    emitidaEm: tag(ide, "dhEmi") || null,
    saidaEm: tag(ide, "dhSaiEnt") || null,
    tipo: tag(ide, "tpNF"), // 1 = saída, 0 = entrada
    finalidade: tag(ide, "finNFe"), // 4 = devolução
    chave,
    clienteNome: tag(dest, "xNome"),
    clienteCnpj: tag(dest, "CNPJ") || tag(dest, "CPF"),
    total: Number(tag(doc.getElementsByTagNameNS("*", "ICMSTot")[0], "vNF")) || 0,
    temIbsCbs: doc.getElementsByTagNameNS("*", "IBSCBS").length > 0,
  };
}

const STATUS_NA_SPEDY = {
  authorized: "AUTORIZADA",
  rejected: "recusada pela SEFAZ",
  denied: "denegada",
  processing: "em processamento",
  enqueued: "na fila",
};

const motivoCancelamentoSpedy = (nota) =>
  nota?.cancellation?.reason || nota?.cancellationReason || nota?.cancelReason || nota?.reason || "";

/**
 * Canceladas na Spedy que o app não tem. `conhecidos` é o conjunto de ids da
 * Spedy já registrados (vendas, nfe_arquivadas, notas_entrada); `todas`, a
 * listagem já lida (senão lê aqui). `vendasPorId`
 * liga a nota ao pedido pelo integrationId (= id da venda), quando o pedido
 * ainda existe (nota cancelada e reemitida no mesmo pedido).
 *
 * Devolve { recuperadas, falhas, puladas, todas }: `recuperadas` já no
 * formato de nfe_arquivadas; `puladas` as canceladas que não são desta
 * relação e por quê; `todas` a listagem da Spedy (para o diagnóstico de
 * número faltando).
 */
export async function recuperarCanceladasSpedy({ conhecidos, vendasPorId, aoProgredir, todas: lidas, consultarSempre = new Set() }) {
  const todas = lidas ?? await listarNotasSpedy();
  // A listagem pode trazer o status desatualizado: as de `consultarSempre`
  // (número que falta na sequência do app) são consultadas de qualquer jeito.
  const candidatas = todas.filter((n) => !conhecidos.has(n.id)
    && (!n.status || /cancel/i.test(n.status) || consultarSempre.has(n.id)));
  const recuperadas = [];
  const falhas = [];
  const puladas = []; // { numero, motivo }: lidas na Spedy mas fora desta relação
  for (let i = 0; i < candidatas.length; i++) {
    aoProgredir?.(i, candidatas.length);
    const resumo = candidatas[i];
    try {
      const nota = await comEsperaSpedy(() => consultarNotaSpedy(resumo.id));
      if (nota?.status !== "canceled") {
        const pedido = vendasPorId.get(nota?.integrationId)?.numero;
        const cliente = nota?.receiver?.name;
        const valor = Number(nota?.total?.invoiceAmount ?? nota?.totalAmount ?? nota?.amount);
        const data = String(nota?.effectiveDate || "").slice(0, 10).split("-").reverse().join("/");
        puladas.push({
          numero: nota?.number ?? resumo.number ?? null,
          motivo: `na Spedy ela está ${STATUS_NA_SPEDY[nota?.status] ?? `com status "${nota?.status || "?"}"`}, não cancelada`
            + (pedido ? ` (emitida para o pedido #${pedido})` : "")
            + [cliente, data, Number.isFinite(valor) && valor > 0 ? `R$ ${valor.toFixed(2).replace(".", ",")}` : ""]
              .filter(Boolean).map((t) => ` · ${t}`).join(""),
          // Para a pessoa conferir a nota: chave (SEFAZ) e DANFE.
          spedyId: nota?.id,
          chave: nota?.accessKey || "",
        });
        continue;
      }
      let xml = {};
      try {
        const resp = await fetch(xmlUrlSpedy(nota.id));
        if (resp.ok) xml = dadosDoXmlNfe(await resp.text());
      } catch {
        // Sem XML, fica com o que a Spedy devolveu na consulta.
      }
      // Nota de entrada/devolução é da aba Devoluções, não desta relação.
      if (xml.tipo === "0" || xml.finalidade === "4") {
        puladas.push({ numero: xml.numero ?? nota.number ?? null, motivo: "é nota de entrada/devolução (aba Devoluções)" });
        continue;
      }
      const venda = vendasPorId.get(nota.integrationId);
      recuperadas.push({
        spedyId: nota.id,
        numero: venda?.numero ?? null,
        lojaId: venda?.lojaId ?? "",
        data: String(xml.emitidaEm || nota.effectiveDate || "").slice(0, 10) || null,
        total: xml.total || Number(nota.total?.invoiceAmount ?? nota.totalAmount ?? nota.amount) || 0,
        clienteNome: xml.clienteNome || nota.receiver?.name || "",
        clienteCnpj: xml.clienteCnpj || nota.receiver?.federalTaxNumber || "",
        nfeStatus: "cancelada",
        nfeNumero: xml.numero ?? nota.number ?? null,
        nfeSerie: xml.serie ?? nota.series ?? null,
        nfeChave: xml.chave || nota.accessKey || "",
        nfeEmitidaEm: xml.emitidaEm || nota.effectiveDate || null,
        nfeMotivoCancelamento: motivoCancelamentoSpedy(nota),
        origem: "spedy",
      });
    } catch (e) {
      falhas.push(`${resumo.number ? `NF ${resumo.number}` : resumo.id}: ${e.message}`);
    }
  }
  return { recuperadas, falhas, puladas, todas, total: todas.length };
}
