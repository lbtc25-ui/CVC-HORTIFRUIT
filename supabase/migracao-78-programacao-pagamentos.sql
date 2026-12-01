-- ============================================================================
--  Migração 78 — programação de pagamentos
--
--  As contas a pagar da distribuidora por data de vencimento: boleto (com a
--  linha digitável, de onde saem valor, vencimento e banco), PIX,
--  transferência, cartão… É a aba "Programação de pagamentos", igual à do
--  sistema da fazenda.
--
--  Não entra no DRE: a conta só vira despesa quando é paga e a pessoa manda
--  lançar em Despesas (aí `despesa_id` guarda qual despesa foi criada).
--
--  Rode ANTES de publicar a versão do app que traz a aba — sem a tabela, os
--  pagamentos programados ficam presos na fila de Sincronização.
--
--  Mesmas regras de acesso das remessas (migracao-75). Idempotente.
-- ============================================================================

begin;

create table if not exists public.boletos (
  id               uuid primary key default gen_random_uuid(),
  empresa          text,                  -- quem recebe (beneficiário)
  descricao        text,
  valor            numeric(14,2) not null default 0,
  vencimento       date,
  forma_pagamento  text not null default 'Boleto',
  categoria        text,                  -- a mesma das despesas
  linha_digitavel  text,
  banco            text,
  chave_pix        text,
  pago             boolean not null default false,
  data_pagamento   date,
  observacao       text,
  despesa_id       uuid,                  -- despesa lançada ao pagar (sem FK: a despesa pode ser apagada)
  criado_em        timestamptz not null default now(),
  atualizado_em    timestamptz not null default now()
);

create index if not exists boletos_vencimento_idx on public.boletos (vencimento);

drop trigger if exists boletos_atualizado_em on public.boletos;
create trigger boletos_atualizado_em before update on public.boletos
  for each row execute function public.tocar_atualizado_em();

alter table public.boletos enable row level security;

drop policy if exists acesso_app          on public.boletos;
drop policy if exists boletos_leitura     on public.boletos;
drop policy if exists boletos_insercao    on public.boletos;
drop policy if exists boletos_atualizacao on public.boletos;
drop policy if exists boletos_exclusao    on public.boletos;

do $$
begin
  if to_regprocedure('public.e_gestor()') is not null then
    create policy boletos_leitura on public.boletos
      for select to authenticated using (public.e_gestor());
    create policy boletos_insercao on public.boletos
      for insert to authenticated with check (public.e_gestor());
    create policy boletos_atualizacao on public.boletos
      for update to authenticated using (public.e_gestor()) with check (public.e_gestor());

    if to_regprocedure('public.pode_excluir_registros()') is not null then
      create policy boletos_exclusao on public.boletos
        for delete to authenticated using (public.pode_excluir_registros());
    else
      create policy boletos_exclusao on public.boletos
        for delete to authenticated using (public.e_socio());
    end if;

    revoke all on public.boletos from anon;
    grant select, insert, update, delete on public.boletos to authenticated;
  else
    create policy acesso_app on public.boletos
      for all to anon, authenticated using (true) with check (true);
    grant select, insert, update, delete on public.boletos to anon, authenticated;
  end if;
end;
$$;

commit;
