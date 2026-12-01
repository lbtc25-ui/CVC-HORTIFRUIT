/**
 * Inventário de bens — as contas da aba Inventário (src/pages/Inventario.jsx).
 * Ficam aqui para o menu também contar as manutenções vencidas.
 */

export const CATEGORIAS_BEM = [
  "Caminhão / veículo",
  "Câmara fria / refrigeração",
  "Balança",
  "Empilhadeira / paleteira",
  "Caixas e paletes",
  "Informática",
  "Móveis e escritório",
  "Ferramentas e equipamentos",
  "Imóvel / benfeitoria",
  "Outro",
];

export const SITUACOES = [
  { value: "em_uso", label: "Em uso" },
  { value: "conserto", label: "No conserto" },
  { value: "parado", label: "Parado / guardado" },
  { value: "baixado", label: "Baixado (vendido ou descartado)" },
];
export const rotuloSituacao = (v) => SITUACOES.find((s) => s.value === v)?.label.replace(/ \(.*\)$/, "") ?? "Em uso";

/** Quantos dias antes a manutenção já aparece como "vence logo". */
export const DIAS_AVISO = 15;

export const numero = (v) => Number(v) || 0;
export const valorTotal = (b) => numero(b.valor) * (numero(b.quantidade) || 1);
export const somaValor = (lista) => lista.reduce((s, b) => s + valorTotal(b), 0);
export const ativo = (b) => b.situacao !== "baixado";

/** Bens ainda em uso com a manutenção vencida ou vencendo hoje (número do menu). */
export const manutencoesVencidas = (bens, hojeIso) =>
  (bens ?? []).filter((b) => ativo(b) && b.proximaManutencao && b.proximaManutencao <= hojeIso);
