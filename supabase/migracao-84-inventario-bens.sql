-- ============================================================================
--  Migração 84 — inventário de bens
--
--  A lista de tudo que a distribuidora tem: caminhões e carros, câmara fria,
--  balanças, empilhadeira e paleteiras, caixas plásticas e paletes,
--  computadores, móveis… com marca, modelo, ano, placa/série, onde está,
--  valor e a data da próxima manutenção. É a aba "Inventário", igual ao
--  inventário de máquinas do sistema da fazenda.
--
--  Rode ANTES de publicar a versão do app que traz a aba — sem a tabela, os
--  bens ficam presos na fila de Sincronização.
--
--  Mesmas regras de acesso dos boletos (migracao-78). Idempotente.
-- ============================================================================

begin;

create table if not exists public.bens (
  id                 uuid primary key default gen_random_uuid(),
  nome               text not null,
  categoria          text,
  quantidade         numeric(12,2) not null default 1,
  marca              text,
  modelo             text,
  ano                integer,
  identificacao      text,                -- placa, nº de série ou plaqueta de patrimônio
  local              text,                -- onde o bem está (CD, depósito, loja…)
  data_aquisicao     date,
  valor              numeric(14,2) not null default 0,   -- valor de CADA unidade
  situacao           text not null default 'em_uso',     -- em_uso, conserto, parado, baixado
  proxima_manutencao date,
  observacao         text,
  criado_em          timestamptz not null default now(),
  atualizado_em      timestamptz not null default now()
);

drop trigger if exists bens_atualizado_em on public.bens;
create trigger bens_atualizado_em before update on public.bens
  for each row execute function public.tocar_atualizado_em();

alter table public.bens enable row level security;

drop policy if exists acesso_app      on public.bens;
drop policy if exists bens_leitura     on public.bens;
drop policy if exists bens_insercao    on public.bens;
drop policy if exists bens_atualizacao on public.bens;
drop policy if exists bens_exclusao    on public.bens;

do $$
begin
  if to_regprocedure('public.e_gestor()') is not null then
    create policy bens_leitura on public.bens
      for select to authenticated using (public.e_gestor());
    create policy bens_insercao on public.bens
      for insert to authenticated with check (public.e_gestor());
    create policy bens_atualizacao on public.bens
      for update to authenticated using (public.e_gestor()) with check (public.e_gestor());

    if to_regprocedure('public.pode_excluir_registros()') is not null then
      create policy bens_exclusao on public.bens
        for delete to authenticated using (public.pode_excluir_registros());
    else
      create policy bens_exclusao on public.bens
        for delete to authenticated using (public.e_socio());
    end if;

    revoke all on public.bens from anon;
    grant select, insert, update, delete on public.bens to authenticated;
  else
    create policy acesso_app on public.bens
      for all to anon, authenticated using (true) with check (true);
    grant select, insert, update, delete on public.bens to anon, authenticated;
  end if;
end;
$$;

commit;
