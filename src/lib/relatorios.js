/**
 * Relatórios por período — as tabelas que cada aba exporta e o Relatório
 * geral, que junta todas num arquivo só.
 *
 * Cada seção recebe os dados do app e um intervalo {de, ate} (YYYY-MM-DD,
 * inclusivo; `null` numa ponta = sem limite) e devolve:
 *   - `resumo`: os poucos números que resumem a seção (vão para a primeira
 *     tabela do Relatório geral);
 *   - `tabelas`: as tabelas no formato de src/lib/exportar.js.
 *
 * Os valores saem CRUS (número), com o `tipo` na coluna: quem formata é o
 * exportador — "R$ 1.234,56" no PDF, número de verdade no Excel e "1234,56"
 * no CSV, para dar para somar depois.
 *
 * Sem React e sem import de quem fala com o Supabase: dá para testar no Node.
 */

import { diasDeAtraso, formatarData, rotuloPrazo } from "./datas.js";
import { contaDoPedido, entraNoFechamento } from "./fechamentoCds.js";
import { vencimentoDoPedido } from "./notaSemanal.js";
import { numeroDaNf } from "./conciliacao.js";

const dentro = (data, { de, ate }) => !!data && (!de || data >= de) && (!ate || data <= ate);
const soma = (lista, campo) => lista.reduce((s, x) => s + (Number(typeof campo === "function" ? campo(x) : x[campo]) || 0), 0);
const porData = (a, b) => String(a.data ?? "").localeCompare(String(b.data ?? "")) || String(a.criadoEm ?? "").localeCompare(String(b.criadoEm ?? ""));

/**
 * Número da NF-e do pedido ("" sem nota). Pedido da nota semanal leva a nota
 * da semana (a do pedido âncora). O mapa de vendas é montado uma vez por `dados`.
 */
const vendasPorIdCache = new WeakMap();
export function nfDoPedido(dados, v) {
  let mapa = vendasPorIdCache.get(dados);
  if (!mapa) {
    mapa = new Map((dados.vendas ?? []).map((x) => [x.id, x]));
    vendasPorIdCache.set(dados, mapa);
  }
  return numeroDaNf(v, mapa);
}

/** "PETROX · P.CAJU" — como o cliente aparece em toda tela. */
export function nomeDoClienteRel(dados, lojaId) {
  const loja = (dados.lojas ?? []).find((l) => l.id === lojaId);
  if (!loja) return "—";
  const rede = (dados.redes ?? []).find((r) => r.id === loja.redeId);
  return rede ? `${rede.nome} · ${loja.nome}` : loja.nome;
}

/** Agrupa e soma: uma linha por chave, ordenada pelo maior `ordenarPor`. */
function agrupar(lista, chaveDe, campos, ordenarPor) {
  const mapa = new Map();
  for (const x of lista) {
    const k = chaveDe(x) || "—";
    const l = mapa.get(k) ?? { nome: k, qtd: 0, ...Object.fromEntries(Object.keys(campos).map((c) => [c, 0])) };
    l.qtd += 1;
    for (const [c, f] of Object.entries(campos)) l[c] += Number(f(x)) || 0;
    mapa.set(k, l);
  }
  return [...mapa.values()].sort((a, b) => (b[ordenarPor] ?? 0) - (a[ordenarPor] ?? 0) || a.nome.localeCompare(b.nome));
}

// ─── Vendas ─────────────────────────────────────────────────────────────────

/** Vendas do período (pela data do pedido). Pedido do cliente ainda a conferir não é venda. */
export function relatorioVendas(dados, intervalo) {
  const vendas = (dados.vendas ?? [])
    .filter((v) => dentro(v.data, intervalo) && !v.aguardandoConferencia)
    .sort((a, b) => porData(a, b) || (a.numero ?? 0) - (b.numero ?? 0));
  const validas = vendas.filter((v) => v.status !== "cancelado");
  const faturado = soma(validas, "total");
  const recebido = soma(validas.filter((v) => v.status === "pago"), "total");
  return {
    resumo: [
      { indicador: "Pedidos", valor: validas.length, tipo: "numero" },
      { indicador: "Faturado", valor: faturado, tipo: "moeda" },
      { indicador: "Recebido", valor: recebido, tipo: "moeda" },
      { indicador: "A receber", valor: faturado - recebido, tipo: "moeda" },
      { indicador: "Quilos vendidos", valor: soma(validas, "kgTotal"), tipo: "kg" },
      { indicador: "Cancelados", valor: vendas.length - validas.length, tipo: "numero" },
    ],
    tabelas: [
      {
        nome: "Vendas", titulo: "Vendas",
        colunas: [
          { chave: "pedido", rotulo: "Pedido" }, { chave: "nf", rotulo: "NF" }, { chave: "data", rotulo: "Data" }, { chave: "cliente", rotulo: "Cliente" },
          { chave: "prazo", rotulo: "Prazo" }, { chave: "vencimento", rotulo: "Vencimento" },
          { chave: "itens", rotulo: "Itens", tipo: "numero" }, { chave: "kg", rotulo: "Quilos", tipo: "kg" },
          { chave: "total", rotulo: "Total", tipo: "moeda" }, { chave: "status", rotulo: "Status" },
        ],
        linhas: vendas.map((v) => {
          const venc = vencimentoDoPedido(dados, v);
          return {
            pedido: `#${v.numero ?? "—"}`, nf: nfDoPedido(dados, v), data: formatarData(v.data), cliente: nomeDoClienteRel(dados, v.lojaId),
            prazo: rotuloPrazo(Number(v.prazoDias) || 0), vencimento: venc ? formatarData(venc) : "—",
            itens: (v.itens ?? []).length, kg: Number(v.kgTotal) || 0, total: Number(v.total) || 0, status: v.status,
          };
        }),
      },
      {
        nome: "Vendas por cliente", titulo: "Vendas por cliente (sem as canceladas)",
        colunas: [
          { chave: "nome", rotulo: "Cliente" }, { chave: "qtd", rotulo: "Pedidos", tipo: "numero" },
          { chave: "kg", rotulo: "Quilos", tipo: "kg" }, { chave: "total", rotulo: "Total", tipo: "moeda" },
          { chave: "aberto", rotulo: "Em aberto", tipo: "moeda" },
        ],
        linhas: agrupar(validas, (v) => nomeDoClienteRel(dados, v.lojaId), {
          kg: (v) => v.kgTotal, total: (v) => v.total, aberto: (v) => (v.status === "pago" ? 0 : v.total),
        }, "total"),
      },
    ],
  };
}

// ─── Cobrança ───────────────────────────────────────────────────────────────

/** Em que pé está a cobrança de uma venda a prazo — as mesmas respostas da aba Cobrança. */
export function situacaoDaCobranca(v, vencimento, hoje) {
  if (v.status === "pago") return "Paga";
  if (v.cobrancaConferidaEm) return "Não paga · cobrar";
  return vencimento < hoje ? "Vencida sem conferir" : "A vencer";
}

/** Vendas a prazo que VENCEM no período (a data que importa aqui é o vencimento). */
export function relatorioCobranca(dados, intervalo, hoje) {
  const lista = (dados.vendas ?? [])
    .map((v) => ({ v, vencimento: vencimentoDoPedido(dados, v) }))
    .filter(({ v, vencimento }) => vencimento && dentro(vencimento, intervalo) && !v.aguardandoConferencia)
    .map((x) => ({ ...x, situacao: situacaoDaCobranca(x.v, x.vencimento, hoje) }))
    .sort((a, b) => a.vencimento.localeCompare(b.vencimento)
      || nomeDoClienteRel(dados, a.v.lojaId).localeCompare(nomeDoClienteRel(dados, b.v.lojaId)));
  const total = (s) => soma(lista.filter((x) => !s || x.situacao === s), (x) => x.v.total);
  const SITUACOES = ["Paga", "Não paga · cobrar", "Vencida sem conferir", "A vencer"];
  const abertas = lista.filter((x) => x.situacao !== "Paga");
  return {
    resumo: [
      { indicador: "Vencendo no período", valor: total(), tipo: "moeda" },
      { indicador: "Pago", valor: total("Paga"), tipo: "moeda" },
      { indicador: "Não pago (cobrar)", valor: total("Não paga · cobrar"), tipo: "moeda" },
      { indicador: "Vencido sem conferir", valor: total("Vencida sem conferir"), tipo: "moeda" },
      { indicador: "A vencer", valor: total("A vencer"), tipo: "moeda" },
    ],
    tabelas: [
      {
        nome: "Cobrança por situação", titulo: "Cobrança por situação",
        colunas: [
          { chave: "situacao", rotulo: "Situação" }, { chave: "qtd", rotulo: "Vendas", tipo: "numero" },
          { chave: "valor", rotulo: "Valor", tipo: "moeda" },
        ],
        linhas: SITUACOES.map((s) => ({ situacao: s, qtd: lista.filter((x) => x.situacao === s).length, valor: total(s) })),
      },
      {
        nome: "Cobrança", titulo: "Vendas a prazo que vencem no período",
        colunas: [
          { chave: "pedido", rotulo: "Pedido" }, { chave: "nf", rotulo: "NF" }, { chave: "cliente", rotulo: "Cliente" }, { chave: "emissao", rotulo: "Emissão" },
          { chave: "prazo", rotulo: "Prazo" }, { chave: "vencimento", rotulo: "Vencimento" },
          { chave: "atraso", rotulo: "Dias de atraso", tipo: "numero" }, { chave: "valor", rotulo: "Valor", tipo: "moeda" },
          { chave: "situacao", rotulo: "Situação" },
        ],
        linhas: lista.map(({ v, vencimento, situacao }) => ({
          pedido: `#${v.numero ?? "—"}`, nf: nfDoPedido(dados, v), cliente: nomeDoClienteRel(dados, v.lojaId), emissao: formatarData(v.data),
          prazo: rotuloPrazo(Number(v.prazoDias) || 0), vencimento: formatarData(vencimento),
          atraso: situacao === "Paga" ? "" : Math.max(0, diasDeAtraso(vencimento, hoje)), valor: Number(v.total) || 0, situacao,
        })),
      },
      {
        nome: "Em aberto por cliente", titulo: "Em aberto por cliente",
        colunas: [
          { chave: "nome", rotulo: "Cliente" }, { chave: "qtd", rotulo: "Vendas", tipo: "numero" },
          { chave: "valor", rotulo: "Valor", tipo: "moeda" },
        ],
        linhas: agrupar(abertas, (x) => nomeDoClienteRel(dados, x.v.lojaId), { valor: (x) => x.v.total }, "valor"),
      },
    ],
  };
}

// ─── Fechamento CDs ─────────────────────────────────────────────────────────

export function relatorioFechamentoCds(dados, intervalo) {
  const pedidos = (dados.vendas ?? [])
    .filter((v) => dentro(v.data, intervalo) && entraNoFechamento(dados, v))
    .sort((a, b) => porData(a, b) || (a.numero ?? 0) - (b.numero ?? 0))
    .map((v) => ({ v, ...contaDoPedido(dados, v) }));
  const conferidos = pedidos.filter((p) => p.recebido !== null);
  return {
    resumo: [
      { indicador: "Pedidos", valor: pedidos.length, tipo: "numero" },
      { indicador: "Conferidos", valor: conferidos.length, tipo: "numero" },
      { indicador: "Esperado", valor: soma(pedidos, "esperado"), tipo: "moeda" },
      { indicador: "Recebido (conferidos)", valor: soma(conferidos, "recebido"), tipo: "moeda" },
      { indicador: "Diferença (conferidos)", valor: soma(conferidos, "diferenca"), tipo: "moeda" },
    ],
    tabelas: [{
      nome: "Fechamento CDs", titulo: "Fechamento CDs",
      colunas: [
        { chave: "data", rotulo: "Data" }, { chave: "pedido", rotulo: "Pedido" }, { chave: "nf", rotulo: "NF" }, { chave: "cliente", rotulo: "Cliente" },
        { chave: "caixas", rotulo: "Caixas IFCO", tipo: "numero" }, { chave: "vendido", rotulo: "Vendido", tipo: "moeda" },
        { chave: "ifco", rotulo: "IFCO", tipo: "moeda" }, { chave: "esperado", rotulo: "Esperado", tipo: "moeda" },
        { chave: "recebido", rotulo: "Recebido", tipo: "moeda" }, { chave: "diferenca", rotulo: "Diferença", tipo: "moeda" },
      ],
      linhas: pedidos.map((p) => ({
        data: formatarData(p.v.data), pedido: `#${p.v.numero ?? "—"}`, nf: nfDoPedido(dados, p.v), cliente: nomeDoClienteRel(dados, p.v.lojaId),
        caixas: p.caixas, vendido: p.vendido, ifco: p.ifco, esperado: p.esperado,
        recebido: p.recebido ?? "", diferenca: p.diferenca ?? "",
      })),
    }],
  };
}

// ─── Compras ────────────────────────────────────────────────────────────────

export function relatorioCompras(dados, intervalo) {
  const nomeFornecedor = (id) => (dados.fornecedores ?? []).find((f) => f.id === id)?.nome ?? "Sem fornecedor";
  const compras = (dados.compras ?? []).filter((c) => dentro(c.data, intervalo)).sort(porData);
  const colunasGrupo = (rotulo) => [
    { chave: "nome", rotulo }, { chave: "qtd", rotulo: "Compras", tipo: "numero" }, { chave: "kg", rotulo: "Peso", tipo: "kg" },
    { chave: "total", rotulo: "Valor", tipo: "moeda" }, { chave: "medio", rotulo: "Custo médio / kg", tipo: "moeda" },
  ];
  const comMedia = (l) => l.map((x) => ({ ...x, medio: x.kg > 0 ? x.total / x.kg : 0 }));
  const campos = { kg: (c) => c.pesoKg, total: (c) => c.total };
  const kgTotal = soma(compras, "pesoKg");
  const valorTotal = soma(compras, "total");
  return {
    resumo: [
      { indicador: "Compras", valor: compras.length, tipo: "numero" },
      { indicador: "Valor comprado", valor: valorTotal, tipo: "moeda" },
      { indicador: "Quilos comprados", valor: kgTotal, tipo: "kg" },
      { indicador: "Custo médio / kg", valor: kgTotal > 0 ? valorTotal / kgTotal : 0, tipo: "moeda" },
    ],
    tabelas: [
      { nome: "Compras por fruta", titulo: "Compras por fruta", colunas: colunasGrupo("Fruta"), linhas: comMedia(agrupar(compras, (c) => c.fruta, campos, "total")) },
      { nome: "Compras por fornecedor", titulo: "Compras por fornecedor", colunas: colunasGrupo("Fornecedor"), linhas: comMedia(agrupar(compras, (c) => nomeFornecedor(c.fornecedorId), campos, "total")) },
      {
        nome: "Compras", titulo: "Lançamentos de compra",
        colunas: [
          { chave: "data", rotulo: "Data" }, { chave: "fornecedor", rotulo: "Fornecedor" }, { chave: "fruta", rotulo: "Fruta" },
          { chave: "peso", rotulo: "Peso", tipo: "kg" }, { chave: "valorKg", rotulo: "R$ / kg", tipo: "moeda" },
          { chave: "total", rotulo: "Total", tipo: "moeda" }, { chave: "observacao", rotulo: "Observação" },
        ],
        linhas: compras.map((c) => ({
          data: formatarData(c.data), fornecedor: nomeFornecedor(c.fornecedorId), fruta: c.fruta,
          peso: Number(c.pesoKg) || 0, valorKg: Number(c.valorKg) || 0, total: Number(c.total) || 0, observacao: c.observacao ?? "",
        })),
      },
    ],
  };
}

// ─── Despesas ───────────────────────────────────────────────────────────────

export function relatorioDespesas(dados, intervalo) {
  const despesas = (dados.despesas ?? []).filter((d) => dentro(d.data, intervalo)).sort(porData);
  return {
    resumo: [
      { indicador: "Lançamentos", valor: despesas.length, tipo: "numero" },
      { indicador: "Total de despesas", valor: soma(despesas, "valor"), tipo: "moeda" },
    ],
    tabelas: [
      {
        nome: "Despesas por categoria", titulo: "Despesas por categoria",
        colunas: [
          { chave: "nome", rotulo: "Categoria" }, { chave: "qtd", rotulo: "Lançamentos", tipo: "numero" },
          { chave: "valor", rotulo: "Total", tipo: "moeda" },
        ],
        linhas: agrupar(despesas, (d) => d.categoria, { valor: (d) => d.valor }, "valor"),
      },
      {
        nome: "Despesas", titulo: "Lançamentos de despesa",
        colunas: [
          { chave: "data", rotulo: "Data" }, { chave: "categoria", rotulo: "Categoria" },
          { chave: "descricao", rotulo: "Descrição" }, { chave: "valor", rotulo: "Valor", tipo: "moeda" },
        ],
        linhas: despesas.map((d) => ({ data: formatarData(d.data), categoria: d.categoria, descricao: d.descricao ?? "", valor: Number(d.valor) || 0 })),
      },
    ],
  };
}

// ─── Combustível ────────────────────────────────────────────────────────────

/**
 * Km rodado, km/l e custo/km de cada abastecimento — o KM INICIAL e KM FINAL
 * da aba COMBUSTIVEIS da planilha. Só que aqui não se digita a dupla: cada
 * abastecimento leva o km atual do painel, e a distância vem da diferença
 * para o abastecimento anterior do mesmo veículo.
 *
 * O primeiro abastecimento de um veículo — ou um km atual menor ou igual ao
 * anterior, sinal de erro de digitação — fica sem quilometragem.
 */
export function abastecimentosComKm(abastecimentos) {
  const porVeiculo = new Map();
  for (const a of abastecimentos) {
    if (!porVeiculo.has(a.veiculoId)) porVeiculo.set(a.veiculoId, []);
    porVeiculo.get(a.veiculoId).push(a);
  }

  const comKm = new Map();
  for (const lista of porVeiculo.values()) {
    const ordenada = [...lista].sort(porData);
    let anterior = null;
    for (const a of ordenada) {
      const kmRodado = anterior && a.kmAtual > anterior.kmAtual ? a.kmAtual - anterior.kmAtual : null;
      comKm.set(a.id, {
        ...a,
        kmRodado,
        kmPorLitro: kmRodado && a.litros > 0 ? kmRodado / a.litros : null,
        custoPorKm: kmRodado > 0 ? a.valor / kmRodado : null,
      });
      anterior = a;
    }
  }

  return abastecimentos.map((a) => comKm.get(a.id));
}

/** Lançado pelo motorista e ainda não confirmado (ou recusado) não conta — igual a abastecimentoValido. */
const abastecimentoConta = (a) => !a.confirmacao || a.confirmacao === "confirmado";

export function relatorioCombustivel(dados, intervalo) {
  const nomeVeiculo = (id) => (dados.veiculos ?? []).find((v) => v.id === id)?.nome ?? "—";
  // O km rodado precisa do abastecimento anterior, que pode estar fora do período.
  const lista = abastecimentosComKm((dados.abastecimentos ?? []).filter(abastecimentoConta))
    .filter((a) => dentro(a.data, intervalo))
    .sort(porData);
  const comKm = lista.filter((a) => a.kmRodado > 0);
  const kmRodado = soma(comKm, "kmRodado");
  const litrosComKm = soma(comKm, "litros");
  const porVeiculo = [...new Set(lista.map((a) => a.veiculoId))].map((id) => {
    const doVeiculo = lista.filter((a) => a.veiculoId === id);
    const comKmV = doVeiculo.filter((a) => a.kmRodado > 0);
    const km = soma(comKmV, "kmRodado");
    const litrosKm = soma(comKmV, "litros");
    return {
      nome: nomeVeiculo(id), qtd: doVeiculo.length, litros: soma(doVeiculo, "litros"), valor: soma(doVeiculo, "valor"),
      km, kmPorLitro: litrosKm > 0 ? km / litrosKm : "", custoPorKm: km > 0 ? soma(comKmV, "valor") / km : "",
    };
  }).sort((a, b) => b.valor - a.valor);
  return {
    resumo: [
      { indicador: "Abastecimentos", valor: lista.length, tipo: "numero" },
      { indicador: "Gasto com combustível", valor: soma(lista, "valor"), tipo: "moeda" },
      { indicador: "Litros", valor: soma(lista, "litros"), tipo: "litros" },
      { indicador: "Km rodados", valor: kmRodado, tipo: "numero" },
      { indicador: "Km / litro médio", valor: litrosComKm > 0 ? kmRodado / litrosComKm : 0, tipo: "decimal" },
      { indicador: "Em aberto no posto", valor: soma(lista.filter((a) => a.pagoEm !== undefined && !a.pagoEm), "valor"), tipo: "moeda" },
    ],
    tabelas: [
      {
        nome: "Combustível por veículo", titulo: "Combustível por veículo",
        colunas: [
          { chave: "nome", rotulo: "Veículo" }, { chave: "qtd", rotulo: "Abastecimentos", tipo: "numero" },
          { chave: "litros", rotulo: "Litros", tipo: "litros" }, { chave: "valor", rotulo: "Valor", tipo: "moeda" },
          { chave: "km", rotulo: "Km rodados", tipo: "numero" }, { chave: "kmPorLitro", rotulo: "Km / l", tipo: "decimal" },
          { chave: "custoPorKm", rotulo: "R$ / km", tipo: "moeda" },
        ],
        linhas: porVeiculo,
      },
      {
        nome: "Abastecimentos", titulo: "Abastecimentos",
        colunas: [
          { chave: "data", rotulo: "Data" }, { chave: "veiculo", rotulo: "Veículo" }, { chave: "motorista", rotulo: "Motorista" },
          { chave: "combustivel", rotulo: "Combustível" }, { chave: "kmAtual", rotulo: "Km atual", tipo: "numero" },
          { chave: "kmRodado", rotulo: "Km rodado", tipo: "numero" }, { chave: "litros", rotulo: "Litros", tipo: "litros" },
          { chave: "precoLitro", rotulo: "R$ / litro", tipo: "moeda" }, { chave: "valor", rotulo: "Valor", tipo: "moeda" },
          { chave: "kmPorLitro", rotulo: "Km / l", tipo: "decimal" }, { chave: "pago", rotulo: "Pago ao posto" },
        ],
        linhas: lista.map((a) => ({
          data: formatarData(a.data), veiculo: nomeVeiculo(a.veiculoId), motorista: a.motorista ?? "",
          combustivel: a.tipoCombustivel ?? "", kmAtual: Number(a.kmAtual) || 0, kmRodado: a.kmRodado ?? "",
          litros: Number(a.litros) || 0, precoLitro: Number(a.precoLitro) || 0, valor: Number(a.valor) || 0,
          kmPorLitro: a.kmPorLitro ?? "", pago: a.pagoEm ? formatarData(a.pagoEm) : a.pagoEm === undefined ? "" : "em aberto",
        })),
      },
    ],
  };
}

// ─── Folha de pagamento ─────────────────────────────────────────────────────

export function relatorioFolha(dados, intervalo) {
  const funcionario = (p) => (dados.funcionarios ?? []).find((f) => f.id === p.funcionarioId);
  const nome = (p) => funcionario(p)?.nome ?? (p.funcionarioNome || "Pessoa removida");
  const tipo = (p) => funcionario(p)?.tipo ?? (p.funcionarioTipo || "—");
  const pagamentos = (dados.pagamentos ?? []).filter((p) => dentro(p.data, intervalo)).sort(porData);
  const doTipo = (t) => soma(pagamentos.filter((p) => tipo(p) === t), "valor");
  return {
    resumo: [
      { indicador: "Pagamentos", valor: pagamentos.length, tipo: "numero" },
      { indicador: "Total pago", valor: soma(pagamentos, "valor"), tipo: "moeda" },
      { indicador: "Funcionários", valor: doTipo("Funcionário"), tipo: "moeda" },
      { indicador: "Diaristas", valor: doTipo("Diarista"), tipo: "moeda" },
      { indicador: "Horas extras", valor: soma(pagamentos, "extras"), tipo: "moeda" },
    ],
    tabelas: [
      {
        nome: "Folha por pessoa", titulo: "Folha por pessoa",
        colunas: [
          { chave: "nome", rotulo: "Pessoa" }, { chave: "tipo", rotulo: "Tipo" }, { chave: "qtd", rotulo: "Pagamentos", tipo: "numero" },
          { chave: "extras", rotulo: "Horas extras", tipo: "moeda" }, { chave: "valor", rotulo: "Total", tipo: "moeda" },
        ],
        linhas: agrupar(pagamentos, nome, { extras: (p) => p.extras, valor: (p) => p.valor }, "valor")
          .map((l) => ({ ...l, tipo: tipo(pagamentos.find((p) => nome(p) === l.nome)) })),
      },
      {
        nome: "Pagamentos", titulo: "Pagamentos da folha",
        colunas: [
          { chave: "data", rotulo: "Data" }, { chave: "pessoa", rotulo: "Pessoa" }, { chave: "tipo", rotulo: "Tipo" },
          { chave: "descricao", rotulo: "Descrição" }, { chave: "horas", rotulo: "Horas extras (h)", tipo: "decimal" },
          { chave: "extras", rotulo: "Valor extras", tipo: "moeda" }, { chave: "valor", rotulo: "Valor", tipo: "moeda" },
        ],
        linhas: pagamentos.map((p) => ({
          data: formatarData(p.data), pessoa: nome(p), tipo: tipo(p), descricao: p.descricao ?? "",
          horas: Number(p.horasExtras) || "", extras: Number(p.extras) || "", valor: Number(p.valor) || 0,
        })),
      },
    ],
  };
}

// ─── Programação de pagamentos (contas a pagar) ─────────────────────────────

/** Contas que VENCEM no período — pagas ou não. */
export function relatorioProgramacao(dados, intervalo, hoje) {
  const contas = (dados.boletos ?? []).filter((b) => dentro(b.vencimento, intervalo))
    .sort((a, b) => String(a.vencimento).localeCompare(String(b.vencimento)));
  const situacao = (b) => (b.pago ? "Paga" : b.vencimento < hoje ? "Vencida" : b.vencimento === hoje ? "Vence hoje" : "A pagar");
  const pagas = contas.filter((b) => b.pago);
  const vencidas = contas.filter((b) => !b.pago && b.vencimento < hoje);
  return {
    resumo: [
      { indicador: "Contas vencendo no período", valor: soma(contas, "valor"), tipo: "moeda" },
      { indicador: "Pagas", valor: soma(pagas, "valor"), tipo: "moeda" },
      { indicador: "Vencidas sem pagar", valor: soma(vencidas, "valor"), tipo: "moeda" },
      { indicador: "A pagar", valor: soma(contas, "valor") - soma(pagas, "valor") - soma(vencidas, "valor"), tipo: "moeda" },
    ],
    tabelas: [{
      nome: "Contas a pagar", titulo: "Contas a pagar que vencem no período",
      colunas: [
        { chave: "vencimento", rotulo: "Vencimento" }, { chave: "empresa", rotulo: "Empresa" },
        { chave: "descricao", rotulo: "Descrição" }, { chave: "categoria", rotulo: "Categoria" },
        { chave: "forma", rotulo: "Forma" }, { chave: "valor", rotulo: "Valor", tipo: "moeda" },
        { chave: "situacao", rotulo: "Situação" }, { chave: "pagoEm", rotulo: "Pago em" },
      ],
      linhas: contas.map((b) => ({
        vencimento: formatarData(b.vencimento), empresa: b.empresa ?? "", descricao: b.descricao ?? "", categoria: b.categoria ?? "",
        forma: b.formaPagamento ?? "", valor: Number(b.valor) || 0, situacao: situacao(b),
        pagoEm: b.pago && b.dataPagamento ? formatarData(b.dataPagamento) : "",
      })),
    }],
  };
}

// ─── Estoque: perdas ────────────────────────────────────────────────────────

export function relatorioPerdas(dados, intervalo) {
  const perdas = (dados.perdas ?? []).filter((p) => dentro(p.data, intervalo)).sort(porData);
  const valor = (p) => Number(p.valor) || (Number(p.kg) || 0) * (Number(p.custoKg) || 0);
  return {
    resumo: [
      { indicador: "Quilos perdidos", valor: soma(perdas, "kg"), tipo: "kg" },
      { indicador: "Valor perdido", valor: soma(perdas, valor), tipo: "moeda" },
    ],
    tabelas: [
      {
        nome: "Perdas por fruta", titulo: "Perdas por fruta",
        colunas: [
          { chave: "nome", rotulo: "Fruta" }, { chave: "qtd", rotulo: "Registros", tipo: "numero" },
          { chave: "kg", rotulo: "Quilos", tipo: "kg" }, { chave: "valor", rotulo: "Valor", tipo: "moeda" },
        ],
        linhas: agrupar(perdas, (p) => p.fruta, { kg: (p) => p.kg, valor }, "valor"),
      },
      {
        nome: "Perdas", titulo: "Perdas de estoque",
        colunas: [
          { chave: "data", rotulo: "Data" }, { chave: "fruta", rotulo: "Fruta" }, { chave: "kg", rotulo: "Quilos", tipo: "kg" },
          { chave: "custoKg", rotulo: "Custo / kg", tipo: "moeda" }, { chave: "valor", rotulo: "Valor", tipo: "moeda" },
          { chave: "motivo", rotulo: "Motivo" },
        ],
        linhas: perdas.map((p) => ({
          data: formatarData(p.data), fruta: p.fruta, kg: Number(p.kg) || 0, custoKg: Number(p.custoKg) || 0,
          valor: valor(p), motivo: p.motivo ?? "",
        })),
      },
    ],
  };
}

// ─── Relatório geral ────────────────────────────────────────────────────────

/**
 * As seções do Relatório geral, na ordem do arquivo. `aba` diz que aba a
 * pessoa precisa enxergar para a seção entrar — quem não vê Compras não leva
 * o custo da mercadoria no relatório geral.
 */
export const SECOES_RELATORIO = [
  { id: "vendas", rotulo: "Vendas", aba: "vendas", gerar: relatorioVendas },
  { id: "cobranca", rotulo: "Cobrança", aba: "cobranca", gerar: relatorioCobranca },
  { id: "fechamentoCds", rotulo: "Fechamento CDs", aba: "fechamentoCds", gerar: relatorioFechamentoCds },
  { id: "compras", rotulo: "Compras", aba: "compras", gerar: relatorioCompras },
  { id: "despesas", rotulo: "Despesas", aba: "despesas", gerar: relatorioDespesas },
  { id: "combustivel", rotulo: "Combustível", aba: "combustivel", gerar: relatorioCombustivel },
  { id: "folha", rotulo: "Folha de pagamento", aba: "folha", gerar: relatorioFolha },
  { id: "programacao", rotulo: "Contas a pagar", aba: "programacao", gerar: relatorioProgramacao },
  { id: "perdas", rotulo: "Perdas de estoque", aba: "estoque", gerar: relatorioPerdas },
];

/** Uma seção só, pelo id — o que cada aba exporta. */
export function relatorioDaSecao(id, dados, intervalo, hoje) {
  const secao = SECOES_RELATORIO.find((s) => s.id === id);
  if (!secao) throw new Error(`Relatório desconhecido: ${id}`);
  return secao.gerar(dados, intervalo, hoje);
}

/**
 * Todas as seções escolhidas num relatório só: primeiro um resumo com os
 * números de cada uma, depois as tabelas, com o nome da seção na frente.
 */
export function relatorioGeral(dados, intervalo, idsSecoes, hoje) {
  const escolhidas = SECOES_RELATORIO.filter((s) => idsSecoes.includes(s.id));
  const partes = escolhidas.map((s) => ({ secao: s, ...s.gerar(dados, intervalo, hoje) }));
  const resumo = {
    nome: "Resumo", titulo: "Resumo do período",
    colunas: [
      { chave: "secao", rotulo: "Seção" }, { chave: "indicador", rotulo: "Indicador" },
      { chave: "valor", rotulo: "Valor", tipo: (linha) => linha.tipo },
    ],
    linhas: partes.flatMap(({ secao, resumo: r }) => r.map((l) => ({ secao: secao.rotulo, ...l }))),
  };
  return [
    resumo,
    ...partes.flatMap(({ secao, tabelas }) => tabelas.map((t) => ({
      ...t,
      // O nome da aba do Excel já carrega a seção ("Vendas por cliente"); o
      // título do PDF ganha a seção na frente quando ela ainda não está lá.
      titulo: t.titulo.startsWith(secao.rotulo) ? t.titulo : `${secao.rotulo} — ${t.titulo}`,
    }))),
  ];
}
