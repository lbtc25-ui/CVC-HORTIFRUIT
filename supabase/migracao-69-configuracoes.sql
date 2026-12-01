-- ============================================================================
--  Migração 69 — configurações compartilhadas do app
--
--  Escolhas que valem para todo mundo, em qualquer aparelho, numa tabela de
--  chave → valor (jsonb). A primeira:
--
--    despesas_fora_resultado  → categorias de despesa que NÃO entram no
--                               resultado do Painel e do Financeiro
--                               (começa com ["Investimentos"])
--
--  Acesso: sócio master e assistente administrativo leem e gravam — os dois
--  enxergam o Painel e o Financeiro.
--
--  Como aplicar: no SQL Editor do Supabase, depois do auth.sql. Idempotente:
--  pode rodar de novo, e não sobrescreve uma escolha já salva.
-- ============================================================================

begin;

create table if not exists public.configuracoes (
  chave          text primary key,
  valor          jsonb not null,
  atualizado_em  timestamptz not null default now(),
  atualizado_por uuid default auth.uid()
);

insert into public.configuracoes (chave, valor)
values ('despesas_fora_resultado', '["Investimentos"]'::jsonb)
on conflict (chave) do nothing;

alter table public.configuracoes enable row level security;

drop policy if exists acesso_app                 on public.configuracoes;
drop policy if exists configuracoes_leitura      on public.configuracoes;
drop policy if exists configuracoes_insercao     on public.configuracoes;
drop policy if exists configuracoes_atualizacao  on public.configuracoes;

do $$
begin
  if to_regprocedure('public.e_gestor()') is not null then
    create policy configuracoes_leitura on public.configuracoes
      for select to authenticated using (public.e_gestor());
    create policy configuracoes_insercao on public.configuracoes
      for insert to authenticated with check (public.e_gestor());
    create policy configuracoes_atualizacao on public.configuracoes
      for update to authenticated using (public.e_gestor()) with check (public.e_gestor());

    revoke all on public.configuracoes from anon;
    grant select, insert, update on public.configuracoes to authenticated;
  else
    -- Antes do auth.sql: aberta, como as outras tabelas nessa fase.
    create policy acesso_app on public.configuracoes
      for all to anon, authenticated using (true) with check (true);
    grant select, insert, update on public.configuracoes to anon, authenticated;
  end if;
end;
$$;

commit;

-- Confira:  select chave, valor, atualizado_em from public.configuracoes;
