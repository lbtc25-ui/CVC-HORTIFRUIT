/**
 * Configurações compartilhadas — escolhas que valem para todo mundo, em
 * qualquer aparelho (tabela `configuracoes`, migracao-69). Sem Supabase
 * (modo demonstração) ou sem a migração rodada, devolvem null e o app segue
 * com a cópia local.
 */

import { supabase } from "./supabase";

/** O valor salvo na nuvem para a chave; `undefined` quando não deu para ler. */
export async function lerConfiguracao(chave) {
  if (!supabase) return undefined;
  const { data, error } = await supabase.from("configuracoes").select("valor").eq("chave", chave).maybeSingle();
  if (error) {
    console.warn(`configurações: não li «${chave}» — rodou a migracao-69-configuracoes.sql?`, error.message);
    return undefined;
  }
  return data ? data.valor : null;
}

/** Grava o valor na nuvem; `true` se gravou. */
export async function salvarConfiguracao(chave, valor) {
  if (!supabase) return false;
  const { error } = await supabase.from("configuracoes")
    .upsert({ chave, valor, atualizado_em: new Date().toISOString() });
  if (error) {
    console.warn(`configurações: não gravei «${chave}»`, error.message);
    return false;
  }
  return true;
}
