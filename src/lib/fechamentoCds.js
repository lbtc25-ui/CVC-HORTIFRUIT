/**
 * Fechamento CDs: as redes que não recebem boleto — o pedido entra como «à
 * vista», mas o acerto é semanal, no CD. Toda segunda se fecha a semana
 * anterior: pedido a pedido, agrupados por carrada (mesmo veículo, mesmo dia,
 * mesma viagem), compara-se o que foi vendido, o que se esperava receber (já
 * sem o custo das caixas IFCO) e o que a rede pagou de verdade. A diferença é
 * o desconto que ela tirou.
 *
 * Entra no fechamento o pedido da rede marcada «Fechamento semanal (CD)» no
 * cadastro e, de qualquer rede, o pedido que foi em caixas IFCO.
 */
import { custoIfcoDaLojaId } from "./ifco.js";
import { vencimentoDe } from "./datas.js";

/** Segunda-feira da semana de uma data ("2026-10-15", quinta → "2026-10-12"). */
export function segundaDaSemana(iso) {
  const [a, m, d] = String(iso).split("-").map(Number);
  const diaSemana = new Date(Date.UTC(a, m - 1, d)).getUTCDay(); // 0 = domingo
  return vencimentoDe(iso, -((diaSemana + 6) % 7));
}

/** A semana que se fecha nesta segunda: a anterior à semana de hoje. */
export const semanaParaFechar = (hoje) => vencimentoDe(segundaDaSemana(hoje), -7);

/** Se a rede do cliente fecha semanalmente no CD (cadastro da rede). */
export function ehFechamentoSemanal(dados, lojaId) {
  const loja = dados.lojas.find((l) => l.id === lojaId);
  return Boolean(loja && dados.redes.find((r) => r.id === loja.redeId)?.fechamentoSemanal);
}

/** Pedido que entra no Fechamento CDs: rede de fechamento semanal ou pedido em caixas IFCO. */
export const entraNoFechamento = (dados, v) =>
  v.status !== "cancelado" && !v.aguardandoConferencia
  && (ehFechamentoSemanal(dados, v.lojaId) || (Number(v.caixasIfco) || 0) > 0);

const conferido = (v) => v.recebidoFechamento !== null && v.recebidoFechamento !== undefined && v.recebidoFechamento !== "";

/** Carrada do pedido: mesmo veículo, mesmo dia de rota, mesma viagem. Sem romaneio, o pedido é a carrada. */
export const chaveDaCarrada = (v) =>
  v.veiculoId ? `${v.rotaData || v.data}|${v.veiculoId}|${v.viagemRota ?? 1}` : `pedido:${v.id}`;

const centavos = (n) => Math.round((Number(n) || 0) * 100) / 100;

/** Conta de um pedido: vendido, custo das caixas IFCO, esperado e — se conferido — recebido e diferença. */
export function contaDoPedido(dados, v) {
  const caixas = Number(v.caixasIfco) || 0;
  const custoCaixa = caixas > 0 ? custoIfcoDaLojaId(dados, v.lojaId) : 0;
  const vendido = centavos(v.total);
  const ifco = centavos(caixas * custoCaixa);
  const esperado = centavos(vendido - ifco);
  const recebido = conferido(v) ? centavos(v.recebidoFechamento) : null;
  return { caixas, custoCaixa, vendido, ifco, esperado, recebido, diferenca: recebido === null ? null : centavos(recebido - esperado) };
}

/** Os pedidos do fechamento de uma semana (segunda a domingo), já com a conta, em carradas. */
export function fechamentoDaSemana(dados, segunda) {
  const domingo = vencimentoDe(segunda, 6);
  const pedidos = dados.vendas
    .filter((v) => v.data >= segunda && v.data <= domingo && entraNoFechamento(dados, v))
    .map((v) => ({ venda: v, ...contaDoPedido(dados, v) }));
  const carradas = new Map();
  for (const p of pedidos) {
    const k = chaveDaCarrada(p.venda);
    if (!carradas.has(k)) carradas.set(k, []);
    carradas.get(k).push(p);
  }
  const soma = (lista, campo) => centavos(lista.reduce((s, p) => s + (p[campo] ?? 0), 0));
  const lista = [...carradas].map(([chave, ps]) => {
    ps.sort((a, b) => (a.venda.numero ?? 0) - (b.venda.numero ?? 0));
    const feitos = ps.filter((p) => p.recebido !== null);
    return {
      chave,
      data: ps[0].venda.rotaData || ps[0].venda.data,
      veiculoId: ps[0].venda.veiculoId || "",
      viagem: ps[0].venda.viagemRota ?? 1,
      pedidos: ps,
      vendido: soma(ps, "vendido"),
      ifco: soma(ps, "ifco"),
      esperado: soma(ps, "esperado"),
      recebido: feitos.length ? soma(feitos, "recebido") : null,
      diferenca: feitos.length ? soma(feitos, "diferenca") : null,
      completa: feitos.length === ps.length,
    };
  });
  lista.sort((a, b) => a.data.localeCompare(b.data) || a.chave.localeCompare(b.chave));
  const feitos = pedidos.filter((p) => p.recebido !== null);
  return {
    segunda,
    domingo,
    carradas: lista,
    totais: {
      pedidos: pedidos.length,
      conferidos: feitos.length,
      caixas: pedidos.reduce((s, p) => s + p.caixas, 0),
      vendido: soma(pedidos, "vendido"),
      ifco: soma(pedidos, "ifco"),
      esperado: soma(pedidos, "esperado"),
      // Esperado e recebido dos conferidos: a diferença só faz sentido entre os dois.
      esperadoConferidos: soma(feitos, "esperado"),
      recebido: soma(feitos, "recebido"),
      diferenca: soma(feitos, "diferenca"),
    },
  };
}

/**
 * Pedidos do fechamento das últimas semanas já fechadas (até o último
 * domingo) que ninguém conferiu — o número da barra lateral. Só as 4
 * últimas semanas: o que é mais antigo já não se confere no fechamento.
 */
export function fechamentoSemConferir(dados, hoje) {
  const segunda = segundaDaSemana(hoje);
  const ultimoDomingo = vencimentoDe(segunda, -1);
  const desde = vencimentoDe(segunda, -28);
  return dados.vendas.filter((v) =>
    v.data >= desde && v.data <= ultimoDomingo && !conferido(v) && entraNoFechamento(dados, v));
}
