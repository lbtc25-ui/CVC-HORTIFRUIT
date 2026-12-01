// Lembrete de pedido do Agente de WhatsApp — quem recebe e o que diz.
//
// A conta do ritmo é a mesma da aba Previsão de Pedidos
// (src/lib/previsaoPedidos.js): o que a tela mostra como "esperado amanhã" ou
// "não pediu" é o que o agente lembra. Dois lembretes, cada um no máximo uma
// vez por dia esperado (a chave no banco não repete):
//
//   vespera   o próximo pedido esperado é AMANHÃ e ainda não entrou
//   atraso    passou do dia esperado sem pedido (só o primeiro ciclo perdido;
//             depois disso é caso para alguém ligar, não para robô insistir)
//
// Aqui só se decide QUEM está na véspera ou passou do dia. Se manda, para
// quem e com que texto é das regras da aba (whatsapp_regras), no banco:
// dias da semana, horário, lojas, ritmo irregular… Ficam sempre de fora a
// loja sinalizada na Previsão ("ciente", "me lembre", "parou de pedir" —
// alguém já está cuidando) e quem parou de pedir.

import { nomeDoDia, painelDePedidos, somarDias } from "../../src/lib/previsaoPedidos.js";

const ddmm = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
const diaCurto = (iso) => `${nomeDoDia(iso)}, ${ddmm(iso)}`;

export function linkDePedido(urlApp, token) {
  if (!urlApp || !token) return "";
  return `${String(urlApp).replace(/\/+$/, "")}/pedido/${token}`;
}

/**
 * dados: { vendas, lojas, redes, sinalizacoes_clientes } no formato do app
 * (camelCase); hoje: "AAAA-MM-DD" em Aracaju.
 * Devolve [{ lojaId, nome, esperado, tipo: "vespera" | "atraso", regularidade,
 * campos: { dia, link } }] — os campos que as regras usam no texto.
 */
export function lembretesDoDia(dados, hoje, { urlApp = "" } = {}) {
  const amanha = somarDias(hoje, 1);
  const { clientes } = painelDePedidos(dados, hoje);
  const saida = [];
  for (const c of clientes) {
    if (!c.padrao || c.sinal) continue;
    const base = { lojaId: c.lojaId, nome: c.nome.replace(" · ", " — "), regularidade: c.regularidade };
    const link = linkDePedido(urlApp, c.loja?.tokenPedido);
    if (c.situacao === "em_dia" && c.esperado === amanha) {
      saida.push({ ...base, esperado: c.esperado, tipo: "vespera", campos: { dia: diaCurto(amanha), link } });
    } else if (c.situacao === "atrasado" && c.ciclosPerdidos === 1) {
      saida.push({ ...base, esperado: c.esperado, tipo: "atraso", campos: { dia: diaCurto(c.esperado), link } });
    }
  }
  return saida;
}
