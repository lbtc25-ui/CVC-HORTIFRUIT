-- ============================================================================
--  Migração 75 — notas de remessa de caixas IFCO
--
--  NF-e de SAÍDA que a distribuidora emite quando manda caixas IFCO
--  (vasilhame retornável) ao cliente: CFOP 5.920 "Remessa de vasilhame ou
--  sacaria" (6.920 para fora de Sergipe). Não é venda: não entra em
--  faturamento, estoque, cobrança nem DRE — só no arquivo fiscal (SPED) e na
--  aba Notas Fiscais → Remessas.
--
--    venda_id        o pedido em que as caixas foram (opcional; a nota pode
--                    ser avulsa)
--    caixas          quantidade de caixas
--    valor_unitario  valor de cada caixa declarado na nota
--
--  Rode ANTES de publicar a versão do app que traz a aba Remessas — sem a
--  tabela, as remessas ficam presas na fila de Sincronização.
--
--  Mesmas regras de acesso de notas_entrada (migracao-25). Idempotente.
-- ============================================================================

begin;

create table if not exists public.remessas (
  id              uuid primary key default gen_random_uuid(),
  venda_id        uuid references public.vendas (id) on delete set null,
  loja_id         uuid references public.lojas (id) on delete set null,
  caixas          integer not null default 0,
  valor_unitario  numeric(14,2) not null default 0,
  valor           numeric(14,2) not null default 0,
  cfop            integer,
  spedy_id        text,
  chave           text,
  numero          bigint,
  serie           text,
  emitida_em      timestamptz,
  nfe_status      text,                  -- processando / autorizada / rejeitada / cancelada
  nfe_erro        text,
  observacao      text,
  criado_em       timestamptz not null default now(),
  atualizado_em   timestamptz not null default now()
);

create index if not exists remessas_venda_idx on public.remessas (venda_id);
create index if not exists remessas_emitida_idx on public.remessas (emitida_em desc);

drop trigger if exists remessas_atualizado_em on public.remessas;
create trigger remessas_atualizado_em before update on public.remessas
  for each row execute function public.tocar_atualizado_em();

alter table public.remessas enable row level security;

drop policy if exists acesso_app           on public.remessas;
drop policy if exists remessas_leitura     on public.remessas;
drop policy if exists remessas_insercao    on public.remessas;
drop policy if exists remessas_atualizacao on public.remessas;
drop policy if exists remessas_exclusao    on public.remessas;

do $$
begin
  if to_regprocedure('public.e_gestor()') is not null then
    create policy remessas_leitura on public.remessas
      for select to authenticated using (public.e_gestor());
    create policy remessas_insercao on public.remessas
      for insert to authenticated with check (public.e_gestor());
    create policy remessas_atualizacao on public.remessas
      for update to authenticated using (public.e_gestor()) with check (public.e_gestor());

    if to_regprocedure('public.pode_excluir_registros()') is not null then
      create policy remessas_exclusao on public.remessas
        for delete to authenticated using (public.pode_excluir_registros());
    else
      create policy remessas_exclusao on public.remessas
        for delete to authenticated using (public.e_socio());
    end if;

    revoke all on public.remessas from anon;
    grant select, insert, update, delete on public.remessas to authenticated;
  else
    create policy acesso_app on public.remessas
      for all to anon, authenticated using (true) with check (true);
    grant select, insert, update, delete on public.remessas to anon, authenticated;
  end if;
end;
$$;

commit;
