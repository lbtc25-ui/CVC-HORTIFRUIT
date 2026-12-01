-- ============================================================================
--  Migração 72 — o escritório confirma o abastecimento lançado pelo motorista
--
--  O que o motorista lança pelo app (migração 71) chega como «pendente» e só
--  conta no resultado, no km/l e na conta do posto depois que um sócio master
--  ou assistente administrativo confere a foto do cupom e confirma. Se não
--  bater, recusa com um motivo, que o motorista vê no app dele.
--
--    abastecimentos.confirmacao     vazio = lançado no escritório (vale direto)
--                                   'pendente' | 'confirmado' | 'recusado'
--    abastecimentos.confirmado_em   quando foi confirmado ou recusado
--    abastecimentos.confirmado_por  conta de quem confirmou ou recusou
--    abastecimentos.recusa_motivo   por que foi recusado
--
--  O que o motorista já lançou antes desta migração fica «pendente».
--
--  Recria registrar_abastecimento (grava «pendente»), meus_abastecimentos
--  (devolve a situação) e opcoes_abastecimento (último km sem os recusados).
--
--  Rode DEPOIS da 71. Idempotente.
-- ============================================================================

begin;

alter table public.abastecimentos add column if not exists confirmacao    text;
alter table public.abastecimentos add column if not exists confirmado_em  timestamptz;
alter table public.abastecimentos add column if not exists confirmado_por uuid;
alter table public.abastecimentos add column if not exists recusa_motivo  text;

alter table public.abastecimentos drop constraint if exists abastecimentos_confirmacao_check;
alter table public.abastecimentos
  add constraint abastecimentos_confirmacao_check
  check (confirmacao is null or confirmacao in ('pendente', 'confirmado', 'recusado'));

update public.abastecimentos set confirmacao = 'pendente'
 where lancado_por is not null and confirmacao is null;

-- ─── Opções do formulário: último km sem os recusados ───────────────────────

create or replace function public.opcoes_abastecimento()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if public.papel_atual() is distinct from 'motorista' then
    raise exception 'Só o motorista usa esta tela.';
  end if;

  return jsonb_build_object(
    'veiculos', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', v.id, 'nome', v.nome, 'placa', v.placa,
               'ultimo_km', (select max(a.km_atual) from public.abastecimentos a
                              where a.veiculo_id = v.id and a.confirmacao is distinct from 'recusado')
             ) order by v.nome)
        from public.veiculos v
       where v.status = 'ativo'
    ), '[]'::jsonb),
    'motoristas', coalesce((
      select jsonb_agg(f.nome order by f.nome)
        from public.funcionarios f
       where f.status = 'ativo' and f.funcao = 'Motorista'
    ), '[]'::jsonb),
    'eu', (select f.nome from public.funcionarios f where f.usuario_id = auth.uid() order by f.status limit 1)
  );
end;
$$;

-- ─── Gravar: chega como «pendente» ──────────────────────────────────────────

create or replace function public.registrar_abastecimento(
  dia          date,
  veiculo      uuid,
  motorista    text,
  combustivel  text,
  km           numeric,
  litros       numeric,
  valor_pago   numeric,
  cupom_path   text,
  cupom_nome   text
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  novo uuid;
begin
  if public.papel_atual() is distinct from 'motorista' then
    raise exception 'Só o motorista lança abastecimento por aqui.';
  end if;
  if not exists (select 1 from public.veiculos v where v.id = veiculo and v.status = 'ativo') then
    raise exception 'Veículo não encontrado ou inativo.';
  end if;
  if coalesce(km, -1) < 0 then raise exception 'Informe o km do painel.'; end if;
  if coalesce(litros, 0) <= 0 then raise exception 'Informe os litros abastecidos.'; end if;
  if coalesce(valor_pago, 0) <= 0 then raise exception 'Informe o valor pago.'; end if;
  if dia is null or dia > current_date + 1 or dia < current_date - 7 then
    raise exception 'A data do abastecimento precisa ser dos últimos 7 dias.';
  end if;
  if cupom_path is null or cupom_path not like 'abastecimentos/' || auth.uid()::text || '/%' then
    raise exception 'Envie a foto do cupom do posto.';
  end if;

  insert into public.abastecimentos
    (data, veiculo_id, motorista, tipo_combustivel, km_atual, litros, preco_litro, cupom_path, cupom_nome, lancado_por, confirmacao)
  values
    (dia, veiculo, nullif(trim(motorista), ''), coalesce(nullif(combustivel, ''), 'Diesel'), km, litros,
     round(valor_pago / litros, 4), cupom_path, cupom_nome, auth.uid(), 'pendente')
  returning id into novo;

  return novo;
end;
$$;

-- ─── O que eu lancei, com a situação ────────────────────────────────────────
--
--  O retorno mudou (entram confirmacao e recusa_motivo): o Postgres só troca
--  as colunas de uma função recriando-a.

drop function if exists public.meus_abastecimentos(integer);

create function public.meus_abastecimentos(dias integer default 30)
returns table (
  id               uuid,
  data             date,
  veiculo          text,
  motorista        text,
  tipo_combustivel text,
  km_atual         numeric,
  litros           numeric,
  valor            numeric,
  cupom_path       text,
  confirmacao      text,
  recusa_motivo    text,
  criado_em        timestamptz
)
language sql
stable
security definer
set search_path = public
as $$
  select a.id, a.data, v.nome, a.motorista, a.tipo_combustivel, a.km_atual, a.litros, a.valor, a.cupom_path,
         coalesce(a.confirmacao, 'confirmado'), a.recusa_motivo, a.criado_em
    from public.abastecimentos a
    left join public.veiculos v on v.id = a.veiculo_id
   where a.lancado_por = auth.uid()
     and public.papel_atual() = 'motorista'
     and a.data >= current_date - dias
   order by a.data desc, a.criado_em desc;
$$;

revoke all on function public.meus_abastecimentos(integer) from public, anon;
grant execute on function public.meus_abastecimentos(integer) to authenticated;

commit;
