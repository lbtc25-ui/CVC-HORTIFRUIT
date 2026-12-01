/**
 * Abastecimento lançado pelo motorista — a aba "Abastecimento".
 *
 * Como em "Minhas Entregas", o motorista não lê as tabelas do negócio: tudo
 * passa por funções do banco (supabase/migracao-71-abastecimento-motorista.sql).
 * O lançamento cai na mesma tabela `abastecimentos` da aba Combustível, e a
 * foto do cupom vai para o bucket dos comprovantes, na pasta
 * abastecimentos/<conta do motorista>/. Precisa de internet e do Supabase.
 */

import { modoSupabase } from "./auth";
import { enviarComprovante } from "./comprovantes";
import { supabase } from "./supabase";

/**
 * O abastecimento conta (resultado, km/l, conta do posto)? O do escritório
 * vale direto; o do motorista só depois de confirmado (migração 72).
 */
export const abastecimentoValido = (a) => !a.confirmacao || a.confirmacao === "confirmado";

/** Lançado pelo motorista e ainda esperando o escritório conferir. */
export const abastecimentoPendente = (a) => a.confirmacao === "pendente";

function traduzir(erro) {
  const texto = String(erro?.message ?? erro);
  if (/opcoes_abastecimento|registrar_abastecimento|meus_abastecimentos/.test(texto) && /function|função|schema cache/i.test(texto)) {
    return new Error("Falta rodar supabase/migracao-71-abastecimento-motorista.sql no Supabase.");
  }
  if (/row-level security|violates|policy/i.test(texto)) {
    return new Error("Sem permissão para enviar a foto. Falta rodar supabase/migracao-71-abastecimento-motorista.sql no Supabase?");
  }
  return new Error(texto);
}

const exigirNuvem = () => {
  if (!modoSupabase) throw new Error("O lançamento pelo motorista precisa do Supabase configurado.");
};

/** Veículos ativos (com o último km lançado), motoristas da Folha e o nome de quem está logado. */
export async function opcoesAbastecimento() {
  exigirNuvem();
  const { data, error } = await supabase.rpc("opcoes_abastecimento");
  if (error) throw traduzir(error);
  return {
    veiculos: (data?.veiculos ?? []).map((v) => ({
      id: v.id, nome: v.nome, placa: v.placa ?? "", ultimoKm: v.ultimo_km == null ? null : Number(v.ultimo_km),
    })),
    motoristas: data?.motoristas ?? [],
    eu: data?.eu ?? "",
  };
}

/** Sobe a foto do cupom e grava o abastecimento. Devolve o id novo. */
export async function registrarAbastecimento(usuarioId, { data, veiculoId, motorista, tipoCombustivel, kmAtual, litros, valor, foto }) {
  exigirNuvem();
  if (!foto) throw new Error("Tire a foto do cupom do posto.");
  let cupom;
  try {
    cupom = await enviarComprovante(foto, `abastecimentos/${usuarioId}`);
  } catch (e) {
    throw traduzir(e);
  }
  const { data: id, error } = await supabase.rpc("registrar_abastecimento", {
    dia: data,
    veiculo: veiculoId,
    motorista,
    combustivel: tipoCombustivel,
    km: Number(kmAtual),
    litros: Number(litros),
    valor_pago: Number(valor),
    cupom_path: cupom.caminho,
    cupom_nome: cupom.nome,
  });
  if (error) throw traduzir(error);
  return id;
}

/** O que esta conta lançou nos últimos `dias` dias, o mais novo primeiro. */
export async function meusAbastecimentos(dias = 30) {
  exigirNuvem();
  const { data, error } = await supabase.rpc("meus_abastecimentos", { dias });
  if (error) throw traduzir(error);
  return (data ?? []).map((r) => ({
    id: r.id,
    data: r.data,
    veiculo: r.veiculo ?? "",
    motorista: r.motorista ?? "",
    tipoCombustivel: r.tipo_combustivel ?? "Diesel",
    kmAtual: Number(r.km_atual ?? 0),
    litros: Number(r.litros ?? 0),
    valor: Number(r.valor ?? 0),
    cupomPath: r.cupom_path ?? "",
    // Sem a migração 72 não há confirmação: tudo aparece como lançado.
    confirmacao: r.confirmacao ?? "",
    recusaMotivo: r.recusa_motivo ?? "",
  }));
}
