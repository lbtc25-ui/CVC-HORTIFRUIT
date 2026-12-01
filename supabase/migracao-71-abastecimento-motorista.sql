-- ============================================================================
--  Migração 71 — o motorista lança o próprio abastecimento
--
--  No app do motorista entra a aba "Abastecimento": ele escolhe o veículo e
--  quem dirigia, informa o km do painel, os litros, o valor pago e o tipo de
--  combustível, e manda a foto do cupom do posto. O lançamento cai direto na
--  tabela `abastecimentos` — aparece na aba Combustível do escritório como
--  qualquer outro, entra no DRE e na conta do posto ("em aberto").
--
--  A foto do cupom NÃO usa `comprovante_path`: essa coluna é o comprovante do
--  PAGAMENTO do posto, que quita a quinzena inteira (migração 57). O cupom de
--  cada abastecimento vai em colunas próprias:
--
--    abastecimentos.cupom_path    caminho no bucket "despesas-comprovantes",
--                                 pasta abastecimentos/<conta do motorista>/
--    abastecimentos.cupom_nome    nome original do arquivo
--    abastecimentos.lancado_por   conta (auth.uid) que lançou pelo app do
--                                 motorista — vazio = lançado no escritório
--
--  Como na migração 19, o motorista não ganha leitura nem escrita nas tabelas
--  do negócio. Tudo passa por funções SECURITY DEFINER:
--
--    opcoes_abastecimento()      veículos ativos (com o último km), motoristas
--                                ativos da Folha e o nome do próprio motorista
--    registrar_abastecimento()   grava o abastecimento
--    meus_abastecimentos(dias)   o que esta conta lançou nos últimos dias
--
--  No bucket, o motorista só sobe e lê arquivos da própria pasta.
--
--  Rode DEPOIS da 19, da 54 e da 57. Idempotente.
-- ============================================================================

begin;

alter table public.abastecimentos add column if not exists cupom_path  text;
alter table public.abastecimentos add column if not exists cupom_nome  text;
alter table public.abastecimentos add column if not exists lancado_por uuid;

-- ─── O que o formulário oferece ─────────────────────────────────────────────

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
               'ultimo_km', (select max(a.km_atual) from public.abastecimentos a where a.veiculo_id = v.id)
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

-- ─── Gravar ─────────────────────────────────────────────────────────────────
--
--  O motorista digita o VALOR pago (é o que o cupom mostra em destaque); o
--  preço do litro sai dele. `valor` é coluna gerada (litros × preço), então
--  pode diferir um centavo do cupom pelo arredondamento do preço.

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
  -- A foto tem de estar na pasta desta conta (a policy do bucket garante que
  -- só ele sobe ali) — não dá para apontar para o arquivo de outra pessoa.
  if cupom_path is null or cupom_path not like 'abastecimentos/' || auth.uid()::text || '/%' then
    raise exception 'Envie a foto do cupom do posto.';
  end if;

  insert into public.abastecimentos
    (data, veiculo_id, motorista, tipo_combustivel, km_atual, litros, preco_litro, cupom_path, cupom_nome, lancado_por)
  values
    (dia, veiculo, nullif(trim(motorista), ''), coalesce(nullif(combustivel, ''), 'Diesel'), km, litros,
     round(valor_pago / litros, 4), cupom_path, cupom_nome, auth.uid())
  returning id into novo;

  return novo;
end;
$$;

-- ─── O que eu lancei ────────────────────────────────────────────────────────

create or replace function public.meus_abastecimentos(dias integer default 30)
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
  criado_em        timestamptz
)
language sql
stable
security definer
set search_path = public
as $$
  select a.id, a.data, v.nome, a.motorista, a.tipo_combustivel, a.km_atual, a.litros, a.valor, a.cupom_path, a.criado_em
    from public.abastecimentos a
    left join public.veiculos v on v.id = a.veiculo_id
   where a.lancado_por = auth.uid()
     and public.papel_atual() = 'motorista'
     and a.data >= current_date - dias
   order by a.data desc, a.criado_em desc;
$$;

revoke all on function public.opcoes_abastecimento() from public, anon;
revoke all on function public.registrar_abastecimento(date, uuid, text, text, numeric, numeric, numeric, text, text) from public, anon;
revoke all on function public.meus_abastecimentos(integer) from public, anon;
grant execute on function public.opcoes_abastecimento() to authenticated;
grant execute on function public.registrar_abastecimento(date, uuid, text, text, numeric, numeric, numeric, text, text) to authenticated;
grant execute on function public.meus_abastecimentos(integer) to authenticated;

-- ─── Foto do cupom no bucket ────────────────────────────────────────────────
--
--  Gestor já lê tudo do bucket (migração 54). O motorista sobe e lê só a
--  pasta abastecimentos/<a conta dele>/.

drop policy if exists abastecimento_cupom_insercao on storage.objects;
drop policy if exists abastecimento_cupom_leitura  on storage.objects;

create policy abastecimento_cupom_insercao on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'despesas-comprovantes'
    and (storage.foldername(name))[1] = 'abastecimentos'
    and (storage.foldername(name))[2] = auth.uid()::text
    and public.papel_atual() = 'motorista'
  );

create policy abastecimento_cupom_leitura on storage.objects
  for select to authenticated
  using (
    bucket_id = 'despesas-comprovantes'
    and (storage.foldername(name))[1] = 'abastecimentos'
    and (storage.foldername(name))[2] = auth.uid()::text
  );

commit;
