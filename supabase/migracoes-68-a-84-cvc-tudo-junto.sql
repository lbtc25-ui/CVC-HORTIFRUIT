-- CVC Hortifruit: migrações 68 a 84 da Carvalho Cruz, todas juntas e na ordem.
-- Cole tudo no SQL Editor do Supabase da CVC e clique em Run. Rode UMA vez só.
-- (Não inclui reclassificar-outros-2026-11.sql, que é só da Carvalho Cruz.)


-- ════════════ migracao-68-sacos-por-caixa.sql ════════════

-- ============================================================================
--  Migração 68 — sacos por caixa
--
--  Produto vendido em saco pode ter caixa própria: Saco 2,5 kg = 8 sacos por
--  caixa (20 kg), e não os 25 kg da caixa da fruta. Quando preenchido, o app
--  conta as caixas do produto por sacos ÷ sacos por caixa.
--
--    produtos.sacos_por_caixa   numeric, null = usa o peso da caixa da fruta
--
--  Já preenche os sacos de 2,5 kg com 8, só onde estiver vazio.
--  Rode ANTES de publicar a versão do app. Idempotente. Nada é apagado.
-- ============================================================================

begin;

alter table public.produtos add column if not exists sacos_por_caixa numeric;

update public.produtos set sacos_por_caixa = 8
 where sacos_por_caixa is null
   and unidade_venda = 'saco'
   and kg_por_unidade = 2.5;

commit;


-- ════════════ migracao-69-configuracoes.sql ════════════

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


-- ════════════ migracao-70-fechamento-cds.sql ════════════

-- ============================================================================
--  Migração 70 — fechamento semanal dos CDs
--
--  Algumas redes não recebem boleto: o pedido entra como «à vista», mas o
--  acerto é semanal, no CD. Toda segunda a aba Fechamento CDs lista os
--  pedidos da semana anterior dessas redes (e todo pedido em caixas IFCO),
--  por carrada, e compara o que foi vendido (menos o custo das caixas IFCO)
--  com o que a rede pagou de verdade — a diferença é o desconto que ela tirou.
--
--    redes.fechamento_semanal      boolean  a rede fecha semanal no CD
--    vendas.recebido_fechamento    numeric  o que entrou de fato pelo pedido.
--                                           Vazio = ninguém conferiu.
--    vendas.fechamento_conferido_em date    dia em que alguém conferiu.
--
--  Rode ANTES de publicar a versão do app que traz o fechamento — o app
--  passa a enviar as colunas em toda gravação de rede e de venda; sem elas,
--  as gravações ficam presas na fila de Sincronização.
--  Depois da migracao-63. Idempotente. Nada é apagado.
-- ============================================================================

begin;

alter table public.redes  add column if not exists fechamento_semanal boolean not null default false;
alter table public.vendas add column if not exists recebido_fechamento numeric(12, 2);
alter table public.vendas add column if not exists fechamento_conferido_em date;

commit;


-- ════════════ migracao-71-abastecimento-motorista.sql ════════════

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


-- ════════════ migracao-72-confirmar-abastecimento.sql ════════════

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


-- ════════════ migracao-73-preco-pedido-geral.sql ════════════

-- ============================================================================
--  Migração 73 — no link de pedido GERAL a equipe digita o preço
--
--  Até aqui todo pedido pelo link (loja, rede e geral) gravava o preço da
--  última venda do produto para a loja (ou para a rede). No link GERAL isso
--  não serve: quem lança é a equipe, que negocia o preço na hora. Agora, só
--  no link geral, cada item chega com `precoUnitario` (por saco ou por kg,
--  como o produto é vendido) e é esse preço que vai para a venda — sem
--  preço, o pedido não entra.
--
--  Os links da loja e da rede NÃO mudam: continuam com o preço da última
--  venda (o cliente não vê nem digita preço).
--
--  Como: `pedido_geral_enviar` já liga a marca `app.pedido_geral` só dentro
--  da transação (migração 53); `pedido_cliente_gravar` passa a olhar essa
--  marca. O resto (kg, prazo, número, freio contra abuso) segue igual.
--
--  Rode ANTES de publicar a versão do app com o campo de preço. Depois da
--  migracao-53. Idempotente. Nada é apagado.
-- ============================================================================

begin;

create or replace function public.pedido_cliente_gravar(loja uuid, itens jsonb, observacao text, nome text)
returns jsonb
language plpgsql
volatile
set search_path = public
as $$
declare
  l record;
  item jsonb;
  p record;
  qty numeric;
  preco numeric;
  lista jsonb := '[]'::jsonb;
  total numeric := 0;
  kg_total numeric := 0;
  prazo integer;
  proximo integer;
  hoje date := (now() at time zone 'America/Maceio')::date;
  nova uuid := gen_random_uuid();
  permitidos uuid[] := public.pedido_cliente_permitidos(pedido_cliente_gravar.loja);
  geral boolean := coalesce(current_setting('app.pedido_geral', true), '') = 'on';
  quem text := left(regexp_replace(trim(coalesce(pedido_cliente_gravar.nome, '')), '\s+', ' ', 'g'), 80);
begin
  if char_length(quem) < 2 then
    raise exception 'Informe o seu nome para enviar o pedido.';
  end if;

  select lj.id, lj.rede_id, lj.nome into l
    from public.lojas lj
   where lj.id = pedido_cliente_gravar.loja;

  if jsonb_typeof(itens) is distinct from 'array' or jsonb_array_length(itens) = 0 then
    raise exception 'O pedido da loja % está vazio.', l.nome;
  end if;
  if jsonb_array_length(itens) > 50 then
    raise exception 'Itens demais num pedido só.';
  end if;

  if (select count(*) from public.vendas v
       where v.loja_id = l.id and v.origem = 'cliente'
         and v.criado_em > now() - interval '1 hour') >= 10 then
    raise exception 'Muitos pedidos em pouco tempo para a loja %. Aguarde um pouco ou fale com a distribuidora.', l.nome;
  end if;

  for item in select * from jsonb_array_elements(itens) loop
    begin
      qty := round((item ->> 'qty')::numeric, 2);
    exception when others then
      raise exception 'Quantidade inválida.';
    end;
    if qty is null or qty <= 0 then
      continue;
    end if;
    if qty > 100000 then
      raise exception 'Quantidade grande demais.';
    end if;

    select pr.id, pr.unidade_venda, pr.kg_por_unidade
      into p
      from public.produtos pr
     where pr.id::text = item ->> 'produtoId'
       and (permitidos is null or pr.id = any (permitidos));
    if not found then
      raise exception 'Produto não encontrado — recarregue a página.';
    end if;
    if lista @> jsonb_build_array(jsonb_build_object('produtoId', p.id)) then
      raise exception 'Produto repetido no pedido.';
    end if;

    -- Link geral: o preço é o que a equipe digitou no pedido — não puxa o
    -- da última venda.
    if geral then
      begin
        preco := round((item ->> 'precoUnitario')::numeric, 4);
      exception when others then
        raise exception 'Preço inválido.';
      end;
      if preco is null or preco <= 0 then
        raise exception 'Informe o preço de todos os produtos do pedido.';
      end if;
      if preco > 100000 then
        raise exception 'Preço grande demais.';
      end if;
    else
      -- Preço da última venda deste produto para a loja; senão, para a rede.
      select (i ->> 'precoUnitario')::numeric
        into preco
        from public.vendas v
        join public.lojas lj on lj.id = v.loja_id
        cross join lateral jsonb_array_elements(v.itens) i
       where lj.rede_id = l.rede_id
         and v.status <> 'cancelado'
         and i ->> 'produtoId' = p.id::text
         and coalesce(i ->> 'natureza', 'venda') = 'venda'
         and coalesce(i ->> 'unidade', '') <> 'un'
         and (i ->> 'precoUnitario')::numeric > 0
       order by (v.loja_id = l.id) desc, v.data desc, v.criado_em desc
       limit 1;
      preco := coalesce(preco, 0);
    end if;

    lista := lista || jsonb_build_array(jsonb_build_object(
      'produtoId', p.id,
      'qty', qty,
      'precoUnitario', preco,
      'kgPorUnidade', p.kg_por_unidade,
      'kgTotal', round(qty * p.kg_por_unidade, 3),
      'natureza', 'venda'
    ));
    total := total + round(qty * preco, 2);
    kg_total := kg_total + round(qty * p.kg_por_unidade, 3);
  end loop;

  if jsonb_array_length(lista) = 0 then
    raise exception 'O pedido da loja % está vazio.', l.nome;
  end if;

  -- O prazo de sempre desta loja; loja nova começa com 30 dias, como no app.
  select v.prazo_dias into prazo
    from public.vendas v
   where v.loja_id = l.id and v.status <> 'cancelado'
   order by v.data desc, v.criado_em desc
   limit 1;
  prazo := coalesce(prazo, 30);

  -- Dois clientes enviando no mesmo instante não pegam o mesmo número.
  perform pg_advisory_xact_lock(hashtext('vendas.numero'));
  select coalesce(max(v.numero), 0) + 1 into proximo from public.vendas v;

  insert into public.vendas (id, numero, loja_id, data, prazo_dias, itens, total, kg_total, status,
                             origem, observacao, aguardando_conferencia, pedido_por)
  values (nova, proximo, l.id, hoje, prazo, lista, total, kg_total, 'pendente',
          'cliente', nullif(left(trim(coalesce(observacao, '')), 500), ''), true, quem);

  return jsonb_build_object('id', nova, 'numero', proximo, 'lojaId', l.id, 'loja', l.nome);
end;
$$;

commit;


-- ════════════ migracao-74-unidade-pedido-geral.sql ════════════

-- ============================================================================
--  Migração 74 — no link de pedido GERAL a equipe escolhe a unidade
--
--  No link geral, cada produto pode ser pedido em quilo, saco, caixa ou
--  unidade — não só na unidade do cadastro. Na venda o item continua na
--  unidade do cadastro (o resto do app — nota, romaneio, estoque, metas —
--  não muda); o banco converte:
--
--    kg     → 1 kg
--    saco   → kg do saco (só produto vendido em saco)
--    cx     → sacos por caixa × kg do saco, ou o kg da caixa da fruta
--    un     → agranel por unidade, com o peso médio da unidade do cadastro
--             (0,2 kg se não tiver); em produto de saco, unidade = saco
--
--  O preço digitado é por unidade pedida e é convertido junto: o total da
--  venda é exatamente quantidade × preço que a equipe digitou. A venda leva
--  na observação como foi pedido (ex.: «Pedido em: 3 cx de Laranja Pera»).
--
--  `pedido_cliente_produtos` passa a mandar também o peso da caixa, os sacos
--  por caixa e o peso médio da unidade, para a página mostrar só as
--  unidades possíveis e o total em kg.
--
--  Os links da loja e da rede NÃO mudam. Rode ANTES de publicar a versão
--  do app. Depois da migracao-73. Idempotente. Nada é apagado.
-- ============================================================================

begin;

create or replace function public.pedido_cliente_produtos(permitidos uuid[])
returns jsonb
language sql
stable
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', p.id,
           'nome', p.nome,
           'fruta', p.fruta,
           'unidadeVenda', p.unidade_venda,
           'kgPorUnidade', p.kg_por_unidade,
           'kgPorCaixa', p.kg_por_caixa,
           'sacosPorCaixa', p.sacos_por_caixa,
           'pesoMedioUnidade', p.peso_medio_unidade
         ) order by p.fruta, p.nome), '[]'::jsonb)
    from public.produtos p
   where permitidos is null or p.id = any (permitidos);
$$;

create or replace function public.pedido_cliente_gravar(loja uuid, itens jsonb, observacao text, nome text)
returns jsonb
language plpgsql
volatile
set search_path = public
as $$
declare
  l record;
  item jsonb;
  p record;
  qty numeric;
  preco numeric;
  unidade text;
  fator numeric;
  qty_venda numeric;
  preco_venda numeric;
  obs_unidades text := '';
  lista jsonb := '[]'::jsonb;
  total numeric := 0;
  kg_total numeric := 0;
  prazo integer;
  proximo integer;
  hoje date := (now() at time zone 'America/Maceio')::date;
  nova uuid := gen_random_uuid();
  permitidos uuid[] := public.pedido_cliente_permitidos(pedido_cliente_gravar.loja);
  geral boolean := coalesce(current_setting('app.pedido_geral', true), '') = 'on';
  quem text := left(regexp_replace(trim(coalesce(pedido_cliente_gravar.nome, '')), '\s+', ' ', 'g'), 80);
begin
  if char_length(quem) < 2 then
    raise exception 'Informe o seu nome para enviar o pedido.';
  end if;

  select lj.id, lj.rede_id, lj.nome into l
    from public.lojas lj
   where lj.id = pedido_cliente_gravar.loja;

  if jsonb_typeof(itens) is distinct from 'array' or jsonb_array_length(itens) = 0 then
    raise exception 'O pedido da loja % está vazio.', l.nome;
  end if;
  if jsonb_array_length(itens) > 50 then
    raise exception 'Itens demais num pedido só.';
  end if;

  if (select count(*) from public.vendas v
       where v.loja_id = l.id and v.origem = 'cliente'
         and v.criado_em > now() - interval '1 hour') >= 10 then
    raise exception 'Muitos pedidos em pouco tempo para a loja %. Aguarde um pouco ou fale com a distribuidora.', l.nome;
  end if;

  for item in select * from jsonb_array_elements(itens) loop
    begin
      qty := round((item ->> 'qty')::numeric, 2);
    exception when others then
      raise exception 'Quantidade inválida.';
    end;
    if qty is null or qty <= 0 then
      continue;
    end if;
    if qty > 100000 then
      raise exception 'Quantidade grande demais.';
    end if;

    select pr.id, pr.nome, pr.unidade_venda, pr.kg_por_unidade, pr.kg_por_caixa, pr.sacos_por_caixa, pr.peso_medio_unidade
      into p
      from public.produtos pr
     where pr.id::text = item ->> 'produtoId'
       and (permitidos is null or pr.id = any (permitidos));
    if not found then
      raise exception 'Produto não encontrado — recarregue a página.';
    end if;
    if lista @> jsonb_build_array(jsonb_build_object('produtoId', p.id)) then
      raise exception 'Produto repetido no pedido.';
    end if;

    -- Link geral: o preço é o que a equipe digitou no pedido — não puxa o
    -- da última venda.
    if geral then
      begin
        preco := round((item ->> 'precoUnitario')::numeric, 4);
      exception when others then
        raise exception 'Preço inválido.';
      end;
      if preco is null or preco <= 0 then
        raise exception 'Informe o preço de todos os produtos do pedido.';
      end if;
      if preco > 100000 then
        raise exception 'Preço grande demais.';
      end if;
    else
      -- Preço da última venda deste produto para a loja; senão, para a rede.
      select (i ->> 'precoUnitario')::numeric
        into preco
        from public.vendas v
        join public.lojas lj on lj.id = v.loja_id
        cross join lateral jsonb_array_elements(v.itens) i
       where lj.rede_id = l.rede_id
         and v.status <> 'cancelado'
         and i ->> 'produtoId' = p.id::text
         and coalesce(i ->> 'natureza', 'venda') = 'venda'
         and coalesce(i ->> 'unidade', '') <> 'un'
         and (i ->> 'precoUnitario')::numeric > 0
       order by (v.loja_id = l.id) desc, v.data desc, v.criado_em desc
       limit 1;
      preco := coalesce(preco, 0);
    end if;

    -- Unidade do pedido: só o link geral escolhe (kg, saco, cx, un); os
    -- outros pedem sempre na unidade do cadastro. `fator` = kg de 1 unidade.
    unidade := case when geral then coalesce(nullif(item ->> 'unidade', ''), p.unidade_venda) else p.unidade_venda end;
    if unidade = 'un' and p.unidade_venda = 'saco' then
      unidade := 'saco';
    end if;
    fator := case unidade
      when 'kg'   then 1
      when 'saco' then case when p.unidade_venda = 'saco' then p.kg_por_unidade end
      when 'cx'   then case when p.unidade_venda = 'saco' and coalesce(p.sacos_por_caixa, 0) > 0
                            then p.sacos_por_caixa * p.kg_por_unidade
                            else nullif(p.kg_por_caixa, 0) end
      when 'un'   then coalesce(nullif(p.peso_medio_unidade, 0), 0.2)
    end;
    if fator is null or fator <= 0 then
      raise exception 'Unidade inválida para %.', p.nome;
    end if;

    -- Na venda o item fica na unidade do cadastro (sacos ou kg), menos o
    -- agranel por unidade, que já existe no app (unidade 'un'). O total é o
    -- mesmo que a equipe viu: quantidade × preço na unidade pedida.
    if unidade = 'un' then
      qty_venda := qty;
      preco_venda := preco;
    elsif p.unidade_venda = 'saco' then
      qty_venda := round(qty * fator / p.kg_por_unidade, 3);
      preco_venda := round(preco * p.kg_por_unidade / fator, 4);
    else
      qty_venda := round(qty * fator, 3);
      preco_venda := round(preco / fator, 4);
    end if;

    if unidade <> p.unidade_venda then
      obs_unidades := obs_unidades || case when obs_unidades = '' then 'Pedido em: ' else '; ' end
        || replace(rtrim(rtrim(qty::text, '0'), '.'), '.', ',') || ' '
        || case unidade when 'kg' then 'kg' when 'saco' then 'saco(s)' when 'cx' then 'cx' else 'unid.' end
        || ' de ' || p.nome;
    end if;

    lista := lista || jsonb_build_array(jsonb_build_object(
      'produtoId', p.id,
      'qty', qty_venda,
      'precoUnitario', preco_venda,
      'kgPorUnidade', case when unidade = 'un' then fator else p.kg_por_unidade end,
      'kgTotal', round(qty * fator, 3),
      'natureza', 'venda'
    ) || case when unidade = 'un' then jsonb_build_object('unidade', 'un') else '{}'::jsonb end);
    total := total + round(qty * preco, 2);
    kg_total := kg_total + round(qty * fator, 3);
  end loop;

  if jsonb_array_length(lista) = 0 then
    raise exception 'O pedido da loja % está vazio.', l.nome;
  end if;

  -- O prazo de sempre desta loja; loja nova começa com 30 dias, como no app.
  select v.prazo_dias into prazo
    from public.vendas v
   where v.loja_id = l.id and v.status <> 'cancelado'
   order by v.data desc, v.criado_em desc
   limit 1;
  prazo := coalesce(prazo, 30);

  -- Dois clientes enviando no mesmo instante não pegam o mesmo número.
  perform pg_advisory_xact_lock(hashtext('vendas.numero'));
  select coalesce(max(v.numero), 0) + 1 into proximo from public.vendas v;

  insert into public.vendas (id, numero, loja_id, data, prazo_dias, itens, total, kg_total, status,
                             origem, observacao, aguardando_conferencia, pedido_por)
  values (nova, proximo, l.id, hoje, prazo, lista, total, kg_total, 'pendente',
          'cliente', nullif(left(trim(concat_ws(E'\n', nullif(trim(coalesce(observacao, '')), ''), nullif(obs_unidades, ''))), 500), ''), true, quem);

  return jsonb_build_object('id', nova, 'numero', proximo, 'lojaId', l.id, 'loja', l.nome);
end;
$$;

commit;


-- ════════════ migracao-75-remessas-ifco.sql ════════════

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


-- ════════════ migracao-76-agente-whatsapp.sql ════════════

-- ============================================================================
--  Migração 76 — Agente de WhatsApp: mensagens automáticas para os clientes
--
--  O agente manda mensagens pelo WhatsApp da distribuidora seguindo REGRAS
--  que se montam na aba "Agente WhatsApp" do app (tabela whatsapp_regras).
--  Cada regra diz:
--
--    QUANDO      o gatilho:
--                  pedido_recebido    o cliente fez o pedido pelo link
--                  pedido_confirmado  pedido lançado, ou o do link conferido
--                  pedido_cancelado   o pedido foi cancelado
--                  saiu_entrega       o romaneio deu "Iniciar rota"
--                  entregue           o motorista leu o QR da nota na loja
--                  promotor_em_loja   o promotor marcou a chegada (Minha Rota)
--                  lembrete_vespera   amanhã é o dia de a loja pedir e não pediu
--                  lembrete_atraso    passou do dia de sempre sem pedido
--                (os dois lembretes são calculados por api/agente-whatsapp.js
--                 com a conta da Previsão de Pedidos, uma vez por dia)
--    PARA QUEM   todas as lojas, só algumas redes ou só algumas lojas (e
--                lojas de fora); o telefone da loja, da rede, os dois ou
--                nenhum; e números da equipe em cópia
--    SE          dias da semana, horário, origem do pedido, valor e quilos
--                mínimos, produtos no pedido, janela de horas (para o que
--                sobe atrasado do offline), ritmo irregular (lembretes)
--    O QUÊ       o texto, com {campos} preenchidos na hora
--
--  Para cada acontecimento vale a PRIMEIRA regra ligada, na ordem da lista,
--  que se encaixar — a regra da PETROX em cima, a geral embaixo.
--
--  Primeiro contato: a primeira mensagem para o número de um cliente é um
--  CONVITE ("Deseja receber atualizações em tempo real…? SIM ou NÃO"). Nada
--  mais sai para ele até responder SIM (ver whatsapp_contatos). Números da
--  equipe em cópia não passam por convite.
--
--  Como funciona: igual ao aviso do ntfy (migracao-20) — tudo no banco. Os
--  gatilhos em `vendas` e `paradas_rota` escolhem a regra, gravam a mensagem
--  em `mensagens_whatsapp` e mandam na hora pelo pg_net. A resposta do
--  provedor é conferida a cada 2 minutos (pg_cron) e fica no histórico. Só o
--  que chega pela API do app (com JWT) dispara: rodar importação ou correção
--  no SQL Editor não manda nada a ninguém.
--
--  Provedor: WhatsApp NÃO oficial — Z-API (z-api.io) ou Evolution API —
--  conectado ao número da distribuidora pelo QR code. Não é a API oficial da
--  Meta: mandar muita mensagem para quem não espera pode fazer o WhatsApp
--  bloquear o número. Por isso o convite, o intervalo entre as mensagens e no
--  máximo uma mensagem por acontecimento e número (a coluna `chave`).
--
--  ─── Como ligar ────────────────────────────────────────────────────────────
--
--  1. Crie a instância na Z-API (ou na sua Evolution) e leia o QR code com o
--     WhatsApp da distribuidora.
--  2. Rode este arquivo no SQL Editor do Supabase (depois da 21, da 37 e da
--     56). Precisa das extensões pg_net e pg_cron — o arquivo tenta ligar as
--     duas. Ele já cria regras iniciais (as mensagens de sempre); mude à vontade.
--  3. Na Vercel: CRON_SECRET, SUPABASE_SERVICE_ROLE_KEY e
--     WHATSAPP_WEBHOOK_TOKEN. No provedor, o webhook de mensagem recebida
--     (api/whatsapp-webhook.js). Ver README.
--  4. No app, aba "Agente WhatsApp" (sócio master): dados da instância, um
--     número em "Modo teste" (TODA mensagem vai para ele), e ligue o agente.
--
--  Os dados da instância ficam no schema `privado` (a API do Supabase não o
--  expõe); o app só sabe se estão preenchidos, nunca lê o token.
--
--  Para desligar tudo: o botão do cabeçalho, ou no SQL Editor:
--      update privado.whatsapp_config set ativo = false where id = 1;
--
--  Idempotente: pode rodar de novo sem quebrar nada nem apagar a configuração
--  nem as regras.
-- ============================================================================

begin;

create extension if not exists pg_net;

create schema if not exists privado;
revoke all on schema privado from public, anon, authenticated;

-- ─── Configuração (uma linha só) ────────────────────────────────────────────

create table if not exists privado.whatsapp_config (
  id                     integer primary key default 1 check (id = 1),
  ativo                  boolean not null default false,
  provedor               text    not null default 'zapi' check (provedor in ('zapi', 'evolution')),
  -- Z-API: id da instância, token da instância e o "Client-Token" (token de
  -- segurança da conta). Evolution: url_base do servidor, nome da instância
  -- em `instancia` e a apikey em `token`.
  url_base               text,
  instancia              text,
  token                  text,
  client_token           text,
  -- Endereço do app, para o link de pedido do lembrete (https://….vercel.app)
  url_app                text,
  -- Toda mensagem vai para este número (teste). Vazio = vai para o cliente.
  numero_teste           text,
  -- Segundos de espera entre uma mensagem e outra na fila do provedor.
  intervalo_segundos     integer not null default 8 check (intervalo_segundos between 1 and 15),
  -- Textos do convite e das respostas a ele, só o que foi mudado na aba
  -- (o resto vem de privado.whatsapp_padroes()).
  mensagens              jsonb   not null default '{}'::jsonb,
  atualizado_em          timestamptz not null default now()
);

alter table privado.whatsapp_config add column if not exists mensagens jsonb not null default '{}'::jsonb;
alter table privado.whatsapp_config
  drop column if exists avisar_pedido, drop column if exists avisar_saida,
  drop column if exists avisar_entrega, drop column if exists avisar_promotor,
  drop column if exists lembrete_vespera, drop column if exists lembrete_atraso;

insert into privado.whatsapp_config (id) values (1) on conflict (id) do nothing;

alter table privado.whatsapp_config enable row level security;
revoke all on privado.whatsapp_config from public, anon, authenticated;

-- ─── Loja fora dos avisos ───────────────────────────────────────────────────

alter table public.lojas add column if not exists whatsapp_avisos boolean not null default true;

-- ─── Regras de envio ────────────────────────────────────────────────────────
--
--   destinatarios  { modo: 'todas' | 'redes' | 'lojas',
--                    redes: [uuid], lojas: [uuid], excluir: [uuid de loja],
--                    enviar_para: 'loja' | 'rede' | 'ambos' | 'ninguem',
--                    copia: ['79 9…'] }
--                  'loja' = o telefone da loja, ou o da rede se a loja não tem.
--                  `copia`: números da equipe que recebem junto (sem convite).
--   condicoes      { dias_semana: [0..6] (0 = domingo), hora_inicio: 'HH:MM',
--                    hora_fim: 'HH:MM', origem: 'todos' | 'link' | 'equipe',
--                    valor_minimo, kg_minimo, produtos: [uuid],
--                    janela_horas, incluir_irregular }
--                  Vazio = sem restrição. Cada gatilho usa as que fazem
--                  sentido para ele (a aba só mostra essas).

create table if not exists public.whatsapp_regras (
  id             uuid primary key default gen_random_uuid(),
  nome           text not null,
  ativo          boolean not null default true,
  gatilho        text not null check (gatilho in (
                   'pedido_recebido', 'pedido_confirmado', 'pedido_cancelado', 'saiu_entrega',
                   'entregue', 'promotor_em_loja', 'lembrete_vespera', 'lembrete_atraso')),
  ordem          integer not null default 100,
  destinatarios  jsonb not null default '{"modo": "todas", "enviar_para": "loja"}'::jsonb,
  condicoes      jsonb not null default '{}'::jsonb,
  texto          text not null,
  criado_em      timestamptz not null default now(),
  atualizado_em  timestamptz not null default now()
);

create index if not exists whatsapp_regras_gatilho_idx on public.whatsapp_regras (gatilho, ordem) where ativo;

drop trigger if exists whatsapp_regras_atualizado_em on public.whatsapp_regras;
create trigger whatsapp_regras_atualizado_em
  before update on public.whatsapp_regras
  for each row execute function public.tocar_atualizado_em();

alter table public.whatsapp_regras enable row level security;
revoke all on public.whatsapp_regras from anon;
grant select, insert, update, delete on public.whatsapp_regras to authenticated;
drop policy if exists whatsapp_regras_ler on public.whatsapp_regras;
create policy whatsapp_regras_ler on public.whatsapp_regras
  for select to authenticated using (public.e_gestor());
drop policy if exists whatsapp_regras_criar on public.whatsapp_regras;
create policy whatsapp_regras_criar on public.whatsapp_regras
  for insert to authenticated with check (public.e_socio());
drop policy if exists whatsapp_regras_mudar on public.whatsapp_regras;
create policy whatsapp_regras_mudar on public.whatsapp_regras
  for update to authenticated using (public.e_socio()) with check (public.e_socio());
drop policy if exists whatsapp_regras_apagar on public.whatsapp_regras;
create policy whatsapp_regras_apagar on public.whatsapp_regras
  for delete to authenticated using (public.e_socio());

-- Regras iniciais: só na primeira vez (tabela vazia). Depois, é a aba.
insert into public.whatsapp_regras (nome, ativo, gatilho, ordem, condicoes, texto)
select * from (values
  ('Pedido recebido pelo link', false, 'pedido_recebido', 10, '{}'::jsonb,
   E'Olá! Aqui é da *CVC Hortifruit* 🍊\n\nRecebemos o seu pedido {pedido} para *{loja}*. Vamos conferir e já confirmamos.'),
  ('Pedido confirmado', true, 'pedido_confirmado', 20, '{"origem": "todos"}'::jsonb,
   E'Olá! Aqui é da *CVC Hortifruit* 🍊\n\nSeu pedido {pedido} para *{loja}* está confirmado, com entrega {entrega}.\n\n{itens}\n\nQualquer ajuste, é só responder esta mensagem.'),
  ('Pedido cancelado', false, 'pedido_cancelado', 30, '{}'::jsonb,
   E'Olá! Aqui é da *CVC Hortifruit*.\n\nO pedido {pedido} da *{loja}* foi cancelado. Qualquer dúvida, é só responder esta mensagem.'),
  ('Saiu para entrega', true, 'saiu_entrega', 40, '{"janela_horas": 2}'::jsonb,
   E'Olá! Aqui é da *CVC Hortifruit* 🚚\n\nSeu pedido {pedido} saiu para entrega às {hora} e já está a caminho da *{loja}*. Até já!'),
  ('Pedido entregue', true, 'entregue', 50, '{"janela_horas": 2}'::jsonb,
   E'Olá! Aqui é da *CVC Hortifruit* ✅\n\nSeu pedido {pedido} foi entregue na *{loja}* às {hora}.\n\nObrigado pela preferência!'),
  ('Promotor em loja', true, 'promotor_em_loja', 60, '{"janela_horas": 2}'::jsonb,
   E'Olá! Aqui é da *CVC Hortifruit* 🍊\n\nNosso promotor *{promotor}* chegou na *{loja}* às {hora} para arrumar e repor a nossa mercadoria.'),
  ('Lembrete na véspera', true, 'lembrete_vespera', 70, '{"incluir_irregular": false}'::jsonb,
   E'Olá! Aqui é da *CVC Hortifruit* 🍊\n\nAmanhã ({dia}) é dia do pedido da *{loja}*. Para pedir, é só tocar no link:\n{link}\n\nOu, se preferir, responda esta mensagem.'),
  ('Pedido que não veio', true, 'lembrete_atraso', 80, '{"incluir_irregular": false}'::jsonb,
   E'Olá! Aqui é da *CVC Hortifruit* 🍊\n\nNão recebemos o pedido de {dia} da *{loja}*. Vai precisar de mercadoria? Para pedir, é só tocar no link:\n{link}\n\nOu, se preferir, responda esta mensagem.')
) as v(nome, ativo, gatilho, ordem, condicoes, texto)
where not exists (select 1 from public.whatsapp_regras);

-- ─── Histórico (e fila) das mensagens ───────────────────────────────────────
--
--   status   enviando → enviado | erro
--            ignorado: nem foi para o provedor (sem telefone, loja fora dos
--            avisos, aguardando o SIM do convite…) — fica o porquê
--            recebido: resposta do cliente ao convite
--   chave    o que impede mandar duas vezes a mesma coisa ao mesmo número:
--            'pedido_confirmado:<venda>:cliente', 'entregue:<venda>:copia:<nº>'…

create table if not exists public.mensagens_whatsapp (
  id            uuid primary key default gen_random_uuid(),
  chave         text not null,
  tipo          text not null,
  regra_id      uuid references public.whatsapp_regras (id) on delete set null,
  loja_id       uuid references public.lojas (id) on delete set null,
  venda_id      uuid references public.vendas (id) on delete set null,
  destino       text,
  texto         text not null,
  status        text not null default 'enviando',
  detalhe       text,
  requisicao    bigint,
  criado_em     timestamptz not null default now(),
  atualizado_em timestamptz not null default now()
);

alter table public.mensagens_whatsapp add column if not exists regra_id uuid references public.whatsapp_regras (id) on delete set null;
alter table public.mensagens_whatsapp drop constraint if exists mensagens_whatsapp_tipo_check;
alter table public.mensagens_whatsapp add constraint mensagens_whatsapp_tipo_check check (tipo in (
  'pedido_recebido', 'pedido_confirmado', 'pedido_cancelado', 'saiu_entrega', 'entregue', 'promotor_em_loja',
  'lembrete_vespera', 'lembrete_atraso', 'lembrete_pedido', 'teste', 'convite', 'confirmacao', 'resposta'));
alter table public.mensagens_whatsapp drop constraint if exists mensagens_whatsapp_status_check;
alter table public.mensagens_whatsapp add constraint mensagens_whatsapp_status_check
  check (status in ('enviando', 'enviado', 'erro', 'ignorado', 'recebido'));

create unique index if not exists mensagens_whatsapp_chave_idx on public.mensagens_whatsapp (chave);
create index if not exists mensagens_whatsapp_criado_idx on public.mensagens_whatsapp (criado_em desc);
create index if not exists mensagens_whatsapp_enviando_idx
  on public.mensagens_whatsapp (criado_em) where status = 'enviando';

alter table public.mensagens_whatsapp enable row level security;
revoke all on public.mensagens_whatsapp from anon;
grant select on public.mensagens_whatsapp to authenticated;
drop policy if exists mensagens_whatsapp_ler on public.mensagens_whatsapp;
create policy mensagens_whatsapp_ler on public.mensagens_whatsapp
  for select to authenticated using (public.e_gestor());

-- ─── Consentimento: o cliente aceitou receber? ──────────────────────────────
--
-- A PRIMEIRA mensagem para o número de um cliente é sempre o convite, e
-- nenhuma outra sai até ele responder SIM. A resposta chega pelo webhook do
-- provedor (api/whatsapp-webhook.js → agente_whatsapp_resposta). É por
-- NÚMERO: o gerente de três lojas responde uma vez só. SAIR depois para tudo.
--
--   numero     55 + DDD + os 8 últimos dígitos (o WhatsApp às vezes manda o
--              celular sem o 9 da frente)
--   situacao   perguntado → aceito | recusado

create table if not exists public.whatsapp_contatos (
  numero         text primary key,
  telefone       text,
  situacao       text not null check (situacao in ('perguntado', 'aceito', 'recusado')),
  perguntado_em  timestamptz,
  respondido_em  timestamptz,
  atualizado_em  timestamptz not null default now()
);

alter table public.whatsapp_contatos enable row level security;
revoke all on public.whatsapp_contatos from anon;
grant select on public.whatsapp_contatos to authenticated;
drop policy if exists whatsapp_contatos_ler on public.whatsapp_contatos;
create policy whatsapp_contatos_ler on public.whatsapp_contatos
  for select to authenticated using (public.e_gestor());

-- ─── Utilidades ─────────────────────────────────────────────────────────────

-- "79 99999-1234" → "5579999991234"; o que não parece telefone vira null.
create or replace function privado.whatsapp_numero(bruto text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when length(d) in (10, 11) then '55' || d
    when length(d) in (12, 13) and left(d, 2) = '55' then d
    else null
  end
  from (select regexp_replace(coalesce(bruto, ''), '\D', '', 'g') as d) x;
$$;

-- "5579999991234" e "557999991234" (sem o 9) → "557999991234"
create or replace function privado.whatsapp_chave_numero(numero text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when length(numero) = 13 and substr(numero, 5, 1) = '9' then left(numero, 4) || right(numero, 8)
    else numero
  end;
$$;

-- 2026-11-07 → "no sábado, 07/11"; 2026-11-05 → "na quinta, 05/11"
create or replace function privado.whatsapp_dia(d date)
returns text
language sql
immutable
set search_path = ''
as $$
  select (array['no domingo', 'na segunda', 'na terça', 'na quarta', 'na quinta', 'na sexta', 'no sábado'])[extract(dow from d)::int + 1]
      || ', ' || to_char(d, 'DD/MM');
$$;

-- "PETROX — BARRA"
create or replace function privado.whatsapp_nome_loja(loja uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select r.nome || ' — ' || l.nome
    from public.lojas l
    join public.redes r on r.id = l.rede_id
   where l.id = loja;
$$;

-- Hoje em Aracaju (o servidor do Supabase roda em UTC).
create or replace function privado.whatsapp_hoje()
returns date
language sql
stable
set search_path = ''
as $$ select (now() at time zone 'America/Maceio')::date; $$;

-- 1234.5 → "R$ 1.234,50"; 150.5 → "150,5 kg" (sem depender do locale)
create or replace function privado.whatsapp_reais(v numeric)
returns text
language sql
immutable
set search_path = ''
as $$ select 'R$ ' || translate(to_char(coalesce(v, 0), 'FM999,999,990.00'), ',.', '.,'); $$;

create or replace function privado.whatsapp_kg(v numeric)
returns text
language sql
immutable
set search_path = ''
as $$ select translate(rtrim(rtrim(to_char(coalesce(v, 0), 'FM999,999,990.999'), '0'), '.'), ',.', '.,') || ' kg'; $$;

-- Agora em Aracaju.
create or replace function privado.whatsapp_agora()
returns timestamp
language sql
stable
set search_path = ''
as $$ select now() at time zone 'America/Maceio'; $$;

-- ─── Convite e respostas: textos ────────────────────────────────────────────

create or replace function privado.whatsapp_padroes()
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select jsonb_build_object(
    'convite', jsonb_build_object('texto',
      'Olá! Aqui é da *CVC Hortifruit* 🍊' || E'\n\n'
      || 'Deseja receber atualizações em tempo real sobre os seus pedidos na CVC Hortifruit?' || E'\n\n'
      || 'Você fica sabendo quando o pedido for confirmado, quando sair para entrega e quando for entregue, '
      || 'além da visita do nosso promotor e de um lembrete no dia de pedir.' || E'\n\n'
      || 'Responda *SIM* para receber ou *NÃO* para não receber.'),
    'aceite', jsonb_build_object('texto',
      'Pronto! ✅ A partir de agora você recebe aqui as atualizações dos seus pedidos na *CVC Hortifruit*.'
      || E'\n\nSe quiser parar, é só responder *SAIR*.'),
    'recusa', jsonb_build_object('texto',
      'Tudo bem! Não vamos mandar atualizações automáticas por aqui.'
      || E'\n\nSe mudar de ideia, é só responder *SIM*.')
  );
$$;

-- O padrão com o que foi mudado por cima. Texto vazio volta ao padrão.
create or replace function privado.whatsapp_mensagens()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  padroes jsonb := privado.whatsapp_padroes();
  salvo   jsonb;
  saida   jsonb := '{}'::jsonb;
  k       text;
  m       jsonb;
begin
  select coalesce(mensagens, '{}'::jsonb) into salvo from privado.whatsapp_config where id = 1;
  for k in select jsonb_object_keys(padroes) loop
    m := (padroes -> k) || coalesce(salvo -> k, '{}'::jsonb);
    if coalesce(trim(m ->> 'texto'), '') = '' then
      m := padroes -> k;
    end if;
    saida := saida || jsonb_build_object(k, m);
  end loop;
  return saida;
end;
$$;

create or replace function privado.whatsapp_msg(tipo text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$ select privado.whatsapp_mensagens() -> tipo; $$;

-- Troca os {campos} e arruma o que sobrou de campo vazio (linha em branco a
-- mais, "**", espaço duplo).
create or replace function privado.whatsapp_preencher(texto text, campos jsonb)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  t text := coalesce(texto, '');
  k text;
begin
  for k in select jsonb_object_keys(coalesce(campos, '{}'::jsonb)) loop
    t := replace(t, '{' || k || '}', coalesce(campos ->> k, ''));
  end loop;
  t := regexp_replace(t, '\*\s*\*', '', 'g');
  t := regexp_replace(t, '[ \t]{2,}', ' ', 'g');
  t := regexp_replace(t, ' +([.,!?])', '\1', 'g');
  t := regexp_replace(t, '[ \t]+\n', E'\n', 'g');
  t := regexp_replace(t, '\n{3,}', E'\n\n', 'g');
  return trim(both E' \n' from t);
end;
$$;

-- ─── Envio ──────────────────────────────────────────────────────────────────
--
-- Grava a mensagem e, se tudo estiver certo, manda pelo pg_net (assíncrono:
-- não atrasa quem gravou o pedido). Devolve o id da mensagem, ou null se a
-- chave já existia (já foi mandada). Nunca levanta erro.
--
--   p_destino      o número; sem ele, o da loja (ou o da rede)
--   p_sem_convite  número da equipe em cópia: não precisa de convite nem
--                  respeita o "Não enviar" da loja

drop function if exists privado.whatsapp_enviar(text, text, uuid, uuid, text, text);

create or replace function privado.whatsapp_enviar(
  p_chave text, p_tipo text, p_loja uuid, p_venda uuid, p_texto text, p_destino text default null,
  p_sem_convite boolean default false, p_regra uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  cfg      privado.whatsapp_config;
  avisa    boolean := true;
  tel      text := p_destino;
  tel_loja text;
  v_num    text;
  motivo   text;
  msg_id   uuid;
  req      bigint;
  url      text;
  corpo    jsonb;
  cab      jsonb;
  aceite   text;
  convidar boolean := false;
  cliente  boolean := not p_sem_convite and p_tipo not in ('teste', 'convite', 'confirmacao');
begin
  select * into cfg from privado.whatsapp_config where id = 1;

  if p_loja is not null then
    select coalesce(nullif(trim(l.telefone), ''), nullif(trim(r.telefone), '')), l.whatsapp_avisos
      into tel_loja, avisa
      from public.lojas l
      join public.redes r on r.id = l.rede_id
     where l.id = p_loja;
    if p_destino is null then
      tel := tel_loja;
    end if;
  end if;

  v_num := privado.whatsapp_numero(coalesce(nullif(trim(cfg.numero_teste), ''), tel));

  if cfg is null or not cfg.ativo then
    motivo := 'Agente desligado';
  elsif cliente and not coalesce(avisa, true) then
    motivo := 'Loja marcada para não receber avisos';
  elsif v_num is null then
    motivo := case when coalesce(trim(tel), '') = '' then 'Sem telefone no cadastro'
                   else 'Telefone inválido: ' || tel end;
  elsif coalesce(trim(cfg.token), '') = '' or coalesce(trim(cfg.instancia), '') = ''
        or (cfg.provedor = 'evolution' and coalesce(trim(cfg.url_base), '') = '') then
    motivo := 'Provedor não configurado';
  elsif cliente then
    -- Cliente só recebe depois de responder SIM ao convite.
    select c.situacao into aceite from public.whatsapp_contatos c where c.numero = privado.whatsapp_chave_numero(v_num);
    if aceite is null then
      motivo := 'Convite enviado: aguardando o cliente responder SIM';
      convidar := true;
    elsif aceite = 'perguntado' then
      motivo := 'Aguardando o cliente responder o convite';
    elsif aceite = 'recusado' then
      motivo := 'O cliente respondeu que não quer receber';
    end if;
  end if;

  insert into public.mensagens_whatsapp (chave, tipo, regra_id, loja_id, venda_id, destino, texto, status, detalhe)
  values (p_chave, p_tipo, p_regra, p_loja, p_venda, v_num, p_texto,
          case when motivo is null then 'enviando' else 'ignorado' end, motivo)
  on conflict (chave) do nothing
  returning id into msg_id;

  if convidar and msg_id is not null then
    perform privado.whatsapp_convidar(v_num, p_loja);
  end if;

  if msg_id is null or motivo is not null then
    return msg_id;
  end if;

  if cfg.provedor = 'zapi' then
    url  := coalesce(nullif(rtrim(trim(cfg.url_base), '/'), ''), 'https://api.z-api.io')
         || '/instances/' || trim(cfg.instancia) || '/token/' || trim(cfg.token) || '/send-text';
    corpo := jsonb_build_object('phone', v_num, 'message', p_texto, 'delayMessage', cfg.intervalo_segundos);
    cab   := jsonb_build_object('Content-Type', 'application/json')
          || case when coalesce(trim(cfg.client_token), '') <> ''
                  then jsonb_build_object('Client-Token', trim(cfg.client_token)) else '{}'::jsonb end;
  else
    url  := rtrim(trim(cfg.url_base), '/') || '/message/sendText/' || trim(cfg.instancia);
    corpo := jsonb_build_object('number', v_num, 'text', p_texto, 'delay', cfg.intervalo_segundos * 1000);
    cab   := jsonb_build_object('Content-Type', 'application/json', 'apikey', trim(cfg.token));
  end if;

  begin
    req := net.http_post(url := url, body := corpo, headers := cab, timeout_milliseconds := 20000);
    update public.mensagens_whatsapp set requisicao = req where id = msg_id;
  exception when others then
    update public.mensagens_whatsapp
       set status = 'erro', detalhe = 'Falha ao chamar o provedor: ' || sqlerrm, atualizado_em = now()
     where id = msg_id;
  end;

  return msg_id;
exception when others then
  raise warning 'agente whatsapp: %', sqlerrm;
  return null;
end;
$$;

revoke all on function privado.whatsapp_enviar(text, text, uuid, uuid, text, text, boolean, uuid) from public, anon, authenticated;

-- ─── Regras: quem casa com o acontecimento ──────────────────────────────────
--
-- p_ctx traz o que o gatilho sabe: origem, valor, kg, produtos (ids do
-- pedido), quando (o momento do acontecimento), regularidade (lembretes).
-- Condição que o gatilho não informa não barra.

create or replace function privado.whatsapp_regra_casa(r public.whatsapp_regras, p_loja uuid, p_rede uuid, p_ctx jsonb)
returns boolean
language plpgsql
stable
set search_path = ''
as $$
declare
  d      jsonb := coalesce(r.destinatarios, '{}'::jsonb);
  c      jsonb := coalesce(r.condicoes, '{}'::jsonb);
  ctx    jsonb := coalesce(p_ctx, '{}'::jsonb);
  agora  timestamp := privado.whatsapp_agora();
  modo   text := coalesce(d ->> 'modo', 'todas');
begin
  -- Para quem
  if modo = 'redes' and not coalesce(d -> 'redes', '[]'::jsonb) ? p_rede::text then
    return false;
  end if;
  if modo = 'lojas' and not coalesce(d -> 'lojas', '[]'::jsonb) ? p_loja::text then
    return false;
  end if;
  if coalesce(d -> 'excluir', '[]'::jsonb) ? p_loja::text then
    return false;
  end if;

  -- Dia da semana e horário (de Aracaju, na hora de mandar)
  if jsonb_typeof(c -> 'dias_semana') = 'array'
     and not (c -> 'dias_semana') @> to_jsonb(extract(dow from agora)::int) then
    return false;
  end if;
  if coalesce(c ->> 'hora_inicio', '') ~ '^\d{1,2}:\d{2}$' and agora::time < (c ->> 'hora_inicio')::time then
    return false;
  end if;
  if coalesce(c ->> 'hora_fim', '') ~ '^\d{1,2}:\d{2}$' and agora::time > (c ->> 'hora_fim')::time then
    return false;
  end if;

  -- Pedido
  if ctx ? 'origem' then
    if c ->> 'origem' = 'link' and ctx ->> 'origem' <> 'cliente' then return false; end if;
    if c ->> 'origem' = 'equipe' and ctx ->> 'origem' = 'cliente' then return false; end if;
  end if;
  if ctx ? 'valor' and coalesce((c ->> 'valor_minimo')::numeric, 0) > 0
     and (ctx ->> 'valor')::numeric < (c ->> 'valor_minimo')::numeric then
    return false;
  end if;
  if ctx ? 'kg' and coalesce((c ->> 'kg_minimo')::numeric, 0) > 0
     and (ctx ->> 'kg')::numeric < (c ->> 'kg_minimo')::numeric then
    return false;
  end if;
  if ctx ? 'produtos' and jsonb_typeof(c -> 'produtos') = 'array' and jsonb_array_length(c -> 'produtos') > 0
     and not (c -> 'produtos') ?| array(select jsonb_array_elements_text(ctx -> 'produtos')) then
    return false;
  end if;

  -- Freio contra o que sobe atrasado do offline
  if ctx ? 'quando' and coalesce((c ->> 'janela_horas')::numeric, 0) > 0
     and (ctx ->> 'quando')::timestamptz < now() - make_interval(secs => (c ->> 'janela_horas')::numeric * 3600) then
    return false;
  end if;

  -- Lembretes: ritmo irregular só se a regra pedir
  if ctx ->> 'regularidade' = 'baixa' and not coalesce((c ->> 'incluir_irregular')::boolean, false) then
    return false;
  end if;

  return true;
end;
$$;

revoke all on function privado.whatsapp_regra_casa(public.whatsapp_regras, uuid, uuid, jsonb) from public, anon, authenticated;

-- Escolhe a regra (a primeira ligada, na ordem, que casar) e manda para cada
-- destino dela. Com p_simular, só devolve o que mandaria. Devolve
-- [{ regra, nome, para, destino, texto }].

create or replace function privado.whatsapp_disparar(
  p_gatilho text, p_loja uuid, p_venda uuid, p_chave text, p_campos jsonb, p_ctx jsonb, p_simular boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  cfg      privado.whatsapp_config;
  r        public.whatsapp_regras;
  v_rede   uuid;
  nome_loja text;
  nome_rede text;
  tel_loja text;
  tel_rede text;
  campos   jsonb;
  texto    text;
  para     text;
  alvos    jsonb := '[]'::jsonb;
  a        jsonb;
  saida    jsonb := '[]'::jsonb;
  v_copia  text;
begin
  select * into cfg from privado.whatsapp_config where id = 1;
  if not p_simular and (cfg is null or not cfg.ativo) then
    return saida;
  end if;

  select l.rede_id, l.nome, rd.nome, nullif(trim(l.telefone), ''), nullif(trim(rd.telefone), '')
    into v_rede, nome_loja, nome_rede, tel_loja, tel_rede
    from public.lojas l join public.redes rd on rd.id = l.rede_id
   where l.id = p_loja;
  if v_rede is null then
    return saida;
  end if;

  campos := jsonb_build_object('loja', nome_rede || ' — ' || nome_loja, 'rede', nome_rede, 'nome_loja', nome_loja)
         || coalesce(p_campos, '{}'::jsonb);

  for r in
    select * from public.whatsapp_regras
     where ativo and gatilho = p_gatilho
     order by ordem, criado_em
  loop
    continue when not privado.whatsapp_regra_casa(r, p_loja, v_rede, p_ctx);

    texto := privado.whatsapp_preencher(r.texto, campos);
    para  := coalesce(r.destinatarios ->> 'enviar_para', 'loja');

    -- Destinos: (sufixo da chave, número, sem convite?)
    alvos := '[]'::jsonb;
    if para = 'loja' then
      alvos := alvos || jsonb_build_object('chave', 'cliente', 'numero', null, 'para', 'Loja', 'copia', false);
    elsif para in ('rede', 'ambos') then
      if para = 'ambos' then
        alvos := alvos || jsonb_build_object('chave', 'loja', 'numero', coalesce(tel_loja, ''), 'para', 'Loja', 'copia', false);
      end if;
      if para = 'rede' or privado.whatsapp_chave_numero(privado.whatsapp_numero(tel_rede))
                          is distinct from privado.whatsapp_chave_numero(privado.whatsapp_numero(tel_loja)) then
        alvos := alvos || jsonb_build_object('chave', 'rede', 'numero', coalesce(tel_rede, ''), 'para', 'Rede', 'copia', false);
      end if;
    end if;
    for v_copia in select jsonb_array_elements_text(coalesce(r.destinatarios -> 'copia', '[]'::jsonb)) loop
      continue when privado.whatsapp_numero(v_copia) is null;
      alvos := alvos || jsonb_build_object('chave', 'copia:' || privado.whatsapp_numero(v_copia),
                                           'numero', v_copia, 'para', 'Cópia', 'copia', true);
    end loop;

    for a in select * from jsonb_array_elements(alvos) loop
      if p_simular then
        saida := saida || jsonb_build_array(jsonb_build_object(
          'regra', r.id, 'nome', r.nome, 'para', a ->> 'para',
          'destino', coalesce(a ->> 'numero', tel_loja, tel_rede), 'texto', texto));
      else
        perform privado.whatsapp_enviar(
          p_chave || ':' || (a ->> 'chave'), p_gatilho, p_loja, p_venda, texto,
          a ->> 'numero', (a ->> 'copia')::boolean, r.id);
        saida := saida || jsonb_build_array(jsonb_build_object('regra', r.id, 'para', a ->> 'para'));
      end if;
    end loop;
    exit;  -- vale só a primeira regra que casar
  end loop;

  return saida;
exception when others then
  raise warning 'agente whatsapp (disparar %): %', p_gatilho, sqlerrm;
  return '[]'::jsonb;
end;
$$;

revoke all on function privado.whatsapp_disparar(text, uuid, uuid, text, jsonb, jsonb, boolean) from public, anon, authenticated;

drop function if exists privado.whatsapp_texto_convite();
drop function if exists privado.whatsapp_convidar(text, uuid);

-- Manda o convite para o número (já normalizado) e o marca como perguntado.
-- Quem já aceitou não é perguntado de novo.
create or replace function privado.whatsapp_convidar(p_numero text, p_loja uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  chave_num text := privado.whatsapp_chave_numero(p_numero);
begin
  if chave_num is null then
    return null;
  end if;
  if exists (select 1 from public.whatsapp_contatos c where c.numero = chave_num and c.situacao = 'aceito') then
    return null;
  end if;
  insert into public.whatsapp_contatos as c (numero, telefone, situacao, perguntado_em)
  values (chave_num, p_numero, 'perguntado', now())
  on conflict on constraint whatsapp_contatos_pkey do update
    set situacao = 'perguntado', telefone = excluded.telefone, perguntado_em = now(), atualizado_em = now();
  return privado.whatsapp_enviar(
    'convite:' || chave_num || ':' || gen_random_uuid(), 'convite', p_loja, null,
    privado.whatsapp_msg('convite') ->> 'texto', p_numero);
end;
$$;

revoke all on function privado.whatsapp_convidar(text, uuid) from public, anon, authenticated;

-- Uma loja cujo telefone (o dela ou, sem ele, o da rede) é este número.
create or replace function privado.whatsapp_loja_do_numero(chave_num text)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select l.id
    from public.lojas l
    join public.redes r on r.id = l.rede_id
   where privado.whatsapp_chave_numero(privado.whatsapp_numero(
           coalesce(nullif(trim(l.telefone), ''), nullif(trim(r.telefone), '')))) = chave_num
   order by (l.status = 'ativo') desc, l.nome
   limit 1;
$$;

-- Mensagem que o cliente mandou (do webhook, só service_role). Devolve o que
-- fez: 'aceito', 'recusado' ou 'ignorado'.
--
-- Leitura da resposta, sem acento e sem pontuação:
--   aguardando o convite   SIM / S / 1 / QUERO / ACEITO / PODE / OK … → aceito
--                          NÃO / N / 2 / NÃO QUERO / SAIR / PARAR …    → recusado
--   já aceitou             só SAIR / PARAR / PARE / CANCELAR / STOP (a mensagem
--                          inteira) → recusado. Um "não, tudo certo" respondendo
--                          a um pedido NÃO descadastra ninguém.
--   já recusou             só SIM / QUERO (a mensagem inteira) → aceito
-- Qualquer outra coisa fica para a equipe ler no celular.
create or replace function public.agente_whatsapp_resposta(numero text, texto text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  num       text := privado.whatsapp_numero(numero);
  chave_num text := privado.whatsapp_chave_numero(privado.whatsapp_numero(numero));
  c         public.whatsapp_contatos;
  t         text;
  loja      uuid;
  nova      text;
begin
  if chave_num is null then
    return 'ignorado';
  end if;
  loja := privado.whatsapp_loja_do_numero(chave_num);
  select * into c from public.whatsapp_contatos where whatsapp_contatos.numero = chave_num;

  -- Só guarda o que chega de quem já recebeu convite (não é caixa de entrada).
  if c.numero is null then
    return 'ignorado';
  end if;

  insert into public.mensagens_whatsapp (chave, tipo, loja_id, destino, texto, status)
  values ('resposta:' || gen_random_uuid(), 'resposta', loja, num, left(coalesce(texto, ''), 2000), 'recebido');

  t := lower(translate(coalesce(texto, ''), 'ÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇáàâãäéèêëíìîïóòôõöúùûüç',
                                            'AAAAAEEEEIIIIOOOOOUUUUCaaaaaeeeeiiiiooooouuuuc'));
  t := trim(regexp_replace(regexp_replace(t, '[^a-z0-9 ]', ' ', 'g'), '\s+', ' ', 'g'));

  if c.situacao = 'perguntado' then
    if t ~ '^(sim|s|1|quero|aceito|aceitar|pode|ok|claro|positivo|com certeza|sim quero|quero sim|pode sim|sim pode)( |$)' then
      nova := 'aceito';
    elsif t ~ '^(nao|n|2|nao quero|sair|parar|pare|cancelar|stop|negativo)( |$)' then
      nova := 'recusado';
    end if;
  elsif c.situacao = 'aceito' then
    if t ~ '^(sair|parar|pare|cancelar|stop|descadastrar)$' then
      nova := 'recusado';
    end if;
  elsif c.situacao = 'recusado' then
    if t ~ '^(sim|quero|sim quero|quero sim)$' then
      nova := 'aceito';
    end if;
  end if;

  if nova is null then
    return 'ignorado';
  end if;

  update public.whatsapp_contatos
     set situacao = nova, respondido_em = now(), atualizado_em = now()
   where whatsapp_contatos.numero = chave_num;

  perform privado.whatsapp_enviar(
    'confirmacao:' || chave_num || ':' || gen_random_uuid(), 'confirmacao', loja, null,
    privado.whatsapp_msg(case when nova = 'aceito' then 'aceite' else 'recusa' end) ->> 'texto', num);
  return nova;
end;
$$;

-- ─── Conferir a resposta do provedor ────────────────────────────────────────
--
-- O pg_net guarda a resposta em net._http_response por algumas horas. Aqui
-- ela vira o status da mensagem. Sem resposta depois de 10 minutos: erro.

create or replace function privado.whatsapp_conferir()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  n integer := 0;
  m record;
  r record;
  achou boolean;
begin
  for m in
    select id, requisicao, criado_em from public.mensagens_whatsapp
     where status = 'enviando' and criado_em > now() - interval '1 day'
     order by criado_em
     limit 500
  loop
    achou := false;
    if m.requisicao is not null then
      select status_code, content, error_msg into r from net._http_response where id = m.requisicao;
      achou := found;
    end if;
    if achou and r.status_code between 200 and 299 then
      update public.mensagens_whatsapp set status = 'enviado', detalhe = null, atualizado_em = now() where id = m.id;
      n := n + 1;
    elsif achou and (r.status_code is not null or r.error_msg is not null) then
      update public.mensagens_whatsapp
         set status = 'erro', atualizado_em = now(),
             detalhe = left(coalesce('HTTP ' || r.status_code || ': ', '') || coalesce(r.error_msg, r.content, ''), 500)
       where id = m.id;
      n := n + 1;
    elsif m.criado_em < now() - interval '10 minutes' then
      update public.mensagens_whatsapp
         set status = 'erro', detalhe = 'Sem resposta do provedor', atualizado_em = now()
       where id = m.id;
      n := n + 1;
    end if;
  end loop;
  -- O que ficou preso há mais de um dia (pg_net já descartou a resposta).
  update public.mensagens_whatsapp
     set status = 'erro', detalhe = 'Sem resposta do provedor', atualizado_em = now()
   where status = 'enviando' and criado_em <= now() - interval '1 day';
  return n;
end;
$$;

revoke all on function privado.whatsapp_conferir() from public, anon, authenticated;

-- ─── Textos ─────────────────────────────────────────────────────────────────

-- "• 60 sc Laranja Pera 2,5kg" — uma linha por item, sem preço.
create or replace function privado.whatsapp_itens(itens jsonb)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select string_agg(
           '• ' || translate(rtrim(rtrim(to_char(coalesce((i ->> 'qty')::numeric, 0), 'FM999999990.999'), '0'), '.'), '.', ',')
           || case when i ->> 'unidade' = 'un' then ' un'
                   when p.unidade_venda = 'saco' then ' sc'
                   else ' kg' end
           || ' ' || coalesce(p.nome, 'Produto')
           || case when i ->> 'natureza' = 'bonificacao' then ' (bonificação)' else '' end,
           E'\n' order by ord)
    from jsonb_array_elements(coalesce(itens, '[]'::jsonb)) with ordinality as e(i, ord)
    left join public.produtos p on p.id::text = coalesce(i ->> 'produtoId', i ->> 'produto_id');
$$;

-- ─── Gatilho em vendas: pedido recebido, confirmado, cancelado, saiu, entregue

create or replace function privado.whatsapp_avisar_venda()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  cfg       privado.whatsapp_config;
  novo      jsonb := to_jsonb(new);
  antigo    jsonb := case when tg_op = 'UPDATE' then to_jsonb(old) else null end;
  aguarda   boolean := coalesce((novo ->> 'aguardando_conferencia')::boolean, false);
  aguardava boolean := coalesce((antigo ->> 'aguardando_conferencia')::boolean, false);
  origem    text := coalesce(novo ->> 'origem', 'app');
  entrega   text := novo ->> 'status_entrega';
  hoje      date := privado.whatsapp_agora()::date;
  campos    jsonb;
  ctx       jsonb;
  quando    timestamptz;
  motorista text;
begin
  if coalesce(current_setting('request.jwt.claims', true), '') = '' or new.loja_id is null then
    return new;
  end if;
  select * into cfg from privado.whatsapp_config where id = 1;
  if cfg is null or not cfg.ativo then
    return new;
  end if;

  begin
    campos := jsonb_build_object(
      'pedido', coalesce('nº ' || new.numero, ''),
      'entrega', case when new.data = hoje then 'hoje' else privado.whatsapp_dia(new.data) end,
      'valor', privado.whatsapp_reais(new.total),
      'kg', privado.whatsapp_kg(new.kg_total));
    ctx := jsonb_build_object(
      'origem', origem, 'valor', coalesce(new.total, 0), 'kg', coalesce(new.kg_total, 0), 'quando', now(),
      'produtos', coalesce((select jsonb_agg(coalesce(i ->> 'produtoId', i ->> 'produto_id'))
                              from jsonb_array_elements(coalesce(new.itens, '[]'::jsonb)) i), '[]'::jsonb));

    if new.status = 'cancelado' then
      -- Cancelado agora (não um pedido que já entrou cancelado).
      if tg_op = 'UPDATE' and old.status is distinct from 'cancelado' and new.data >= hoje then
        perform privado.whatsapp_disparar('pedido_cancelado', new.loja_id, new.id,
          'pedido_cancelado:' || new.id, campos, ctx);
      end if;
      return new;
    end if;

    -- Pedido feito pelo cliente no link, ainda para conferir.
    if tg_op = 'INSERT' and aguarda and origem = 'cliente' then
      perform privado.whatsapp_disparar('pedido_recebido', new.loja_id, new.id,
        'pedido_recebido:' || new.id, campos || jsonb_build_object('itens', coalesce(privado.whatsapp_itens(new.itens), '')), ctx);
    end if;

    -- Confirmado: entrou já confirmado ou acabou de ser conferido. Só de hoje em diante.
    if ((tg_op = 'INSERT' and not aguarda) or (tg_op = 'UPDATE' and aguardava and not aguarda))
       and new.data >= hoje then
      perform privado.whatsapp_disparar('pedido_confirmado', new.loja_id, new.id,
        'pedido_confirmado:' || new.id, campos || jsonb_build_object('itens', coalesce(privado.whatsapp_itens(new.itens), '')), ctx);
    end if;

    -- Romaneio
    if tg_op = 'UPDATE' and entrega is distinct from (antigo ->> 'status_entrega') and entrega in ('em_rota', 'entregue') then
      quando := coalesce((novo ->> case when entrega = 'em_rota' then 'saida_cd_em' else 'entregue_em' end)::timestamptz, now());
      if novo ? 'motorista_id' and to_regclass('public.funcionarios') is not null then
        execute 'select nullif(trim(split_part(nome, '' '', 1)), '''') from public.funcionarios where id = $1'
           into motorista using (novo ->> 'motorista_id')::uuid;
      end if;
      perform privado.whatsapp_disparar(
        case when entrega = 'em_rota' then 'saiu_entrega' else 'entregue' end, new.loja_id, new.id,
        case when entrega = 'em_rota' then 'saiu_entrega:' else 'entregue:' end || new.id,
        campos || jsonb_build_object('hora', to_char(quando at time zone 'America/Maceio', 'HH24:MI'),
                                     'motorista', coalesce(motorista, '')),
        ctx || jsonb_build_object('quando', quando));
    end if;
  exception when others then
    raise warning 'agente whatsapp (venda): %', sqlerrm;
  end;

  return new;
end;
$$;

revoke all on function privado.whatsapp_avisar_venda() from public, anon, authenticated;

drop trigger if exists vendas_whatsapp_avisar on public.vendas;
create trigger vendas_whatsapp_avisar
  after insert or update on public.vendas
  for each row execute function privado.whatsapp_avisar_venda();

-- ─── Gatilho em paradas_rota: promotor em loja ──────────────────────────────

create or replace function privado.whatsapp_avisar_promotor()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  quem text;
begin
  if coalesce(current_setting('request.jwt.claims', true), '') = ''
     or new.loja_id is null or new.chegada_em is null
     or (tg_op = 'UPDATE' and old.chegada_em is not null) then
    return new;
  end if;

  begin
    select nullif(trim(split_part(p.nome, ' ', 1)), '')
      into quem
      from public.rotas_promotor r
      join public.perfis p on p.id = r.promotor_id
     where r.id = new.rota_id;

    perform privado.whatsapp_disparar('promotor_em_loja', new.loja_id, null, 'promotor_em_loja:' || new.id,
      jsonb_build_object('promotor', coalesce(quem, ''),
                         'hora', to_char(new.chegada_em at time zone 'America/Maceio', 'HH24:MI')),
      jsonb_build_object('quando', new.chegada_em));
  exception when others then
    raise warning 'agente whatsapp (promotor): %', sqlerrm;
  end;

  return new;
end;
$$;

revoke all on function privado.whatsapp_avisar_promotor() from public, anon, authenticated;

drop trigger if exists paradas_rota_whatsapp_avisar on public.paradas_rota;
create trigger paradas_rota_whatsapp_avisar
  after insert or update of chegada_em on public.paradas_rota
  for each row execute function privado.whatsapp_avisar_promotor();

-- ─── Funções para o app (aba "Agente WhatsApp") ─────────────────────────────

-- A configuração, sem os segredos (só se estão preenchidos).
create or replace function public.agente_whatsapp_config()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  c privado.whatsapp_config;
begin
  if not public.e_gestor() then
    raise exception 'Sem permissão';
  end if;
  select * into c from privado.whatsapp_config where id = 1;
  return jsonb_build_object(
    'ativo', c.ativo, 'provedor', c.provedor, 'urlBase', c.url_base, 'instancia', c.instancia,
    'temToken', coalesce(trim(c.token), '') <> '', 'temClientToken', coalesce(trim(c.client_token), '') <> '',
    'urlApp', c.url_app, 'numeroTeste', c.numero_teste, 'intervaloSegundos', c.intervalo_segundos,
    'mensagens', privado.whatsapp_mensagens(), 'padroes', privado.whatsapp_padroes(),
    'podeEditar', public.e_socio());
end;
$$;

-- Salva o que vier. Token e client token: vazio/ausente mantém o atual.
-- `mensagens`: { convite | aceite | recusa: { texto } } — igual ao padrão
-- não é guardado.
create or replace function public.agente_whatsapp_salvar(cfg jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  padroes jsonb := privado.whatsapp_padroes();
  novas   jsonb;
  k       text;
  t       text;
begin
  if not public.e_socio() then
    raise exception 'Só o sócio master altera o agente';
  end if;
  if jsonb_typeof(cfg -> 'mensagens') = 'object' then
    select coalesce(mensagens, '{}'::jsonb) into novas from privado.whatsapp_config where id = 1;
    for k in select jsonb_object_keys(cfg -> 'mensagens') loop
      continue when not padroes ? k;
      t := trim(coalesce(cfg -> 'mensagens' -> k ->> 'texto', ''));
      if t = '' or t = padroes -> k ->> 'texto' then
        novas := novas - k;
      else
        novas := novas || jsonb_build_object(k, jsonb_build_object('texto', t));
      end if;
    end loop;
  end if;
  update privado.whatsapp_config set
    ativo              = coalesce((cfg ->> 'ativo')::boolean, ativo),
    provedor           = coalesce(cfg ->> 'provedor', provedor),
    url_base           = case when cfg ? 'urlBase' then nullif(trim(cfg ->> 'urlBase'), '') else url_base end,
    instancia          = case when cfg ? 'instancia' then nullif(trim(cfg ->> 'instancia'), '') else instancia end,
    token              = coalesce(nullif(trim(cfg ->> 'token'), ''), token),
    client_token       = coalesce(nullif(trim(cfg ->> 'clientToken'), ''), client_token),
    url_app            = case when cfg ? 'urlApp' then nullif(rtrim(trim(cfg ->> 'urlApp'), '/'), '') else url_app end,
    numero_teste       = case when cfg ? 'numeroTeste' then nullif(trim(cfg ->> 'numeroTeste'), '') else numero_teste end,
    intervalo_segundos = coalesce((cfg ->> 'intervaloSegundos')::int, intervalo_segundos),
    mensagens          = coalesce(novas, mensagens),
    atualizado_em      = now()
  where id = 1;
  return public.agente_whatsapp_config();
end;
$$;

-- Prévia de uma regra para uma loja: casa? para quem iria? com que texto?
-- (sem mandar nada). `campos` traz exemplos para o que a loja não tem.
create or replace function public.agente_whatsapp_previa(regra uuid, loja uuid, campos jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  r public.whatsapp_regras;
  v_rede uuid;
begin
  if not public.e_gestor() then
    raise exception 'Sem permissão';
  end if;
  select * into r from public.whatsapp_regras where id = regra;
  select rede_id into v_rede from public.lojas where id = loja;
  return jsonb_build_object(
    'casa', privado.whatsapp_regra_casa(r, loja, v_rede, '{}'::jsonb),
    'envios', (select coalesce(jsonb_agg(e), '[]'::jsonb)
                 from jsonb_array_elements(privado.whatsapp_disparar(r.gatilho, loja, null, 'previa', campos, '{}'::jsonb, true)) e
                where e ->> 'regra' = regra::text));
end;
$$;

-- Mensagem de teste para um número (mesmo com o agente desligado não vai:
-- ligue o agente, com o modo teste, para testar).
create or replace function public.agente_whatsapp_testar(numero text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.e_socio() then
    raise exception 'Só o sócio master testa o agente';
  end if;
  return privado.whatsapp_enviar(
    'teste:' || gen_random_uuid(), 'teste', null, null,
    'Teste do agente de WhatsApp da *CVC Hortifruit* ✅ Se chegou, está funcionando.', numero);
end;
$$;

-- Atualiza os status (o app chama ao abrir a aba; o pg_cron, a cada 2 min).
create or replace function public.agente_whatsapp_conferir()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.e_gestor() then
    raise exception 'Sem permissão';
  end if;
  return privado.whatsapp_conferir();
end;
$$;

-- Liga/desliga os avisos de uma loja.
create or replace function public.agente_whatsapp_loja(loja uuid, recebe boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.e_gestor() then
    raise exception 'Sem permissão';
  end if;
  update public.lojas set whatsapp_avisos = recebe where id = loja;
end;
$$;

-- Lojas com o telefone usado, a chave Enviar/Não enviar e a resposta ao
-- convite. Com `so_loja`, só ela (ficha da loja).
create or replace function public.agente_whatsapp_lojas(so_loja uuid default null)
returns table (id uuid, nome text, telefone text, do_rede boolean, ativa boolean, recebe boolean,
               consentimento text, perguntado_em timestamptz, respondido_em timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.e_gestor() then
    raise exception 'Sem permissão';
  end if;
  return query
    select l.id, r.nome || ' — ' || l.nome,
           coalesce(nullif(trim(l.telefone), ''), nullif(trim(r.telefone), '')),
           nullif(trim(l.telefone), '') is null and nullif(trim(r.telefone), '') is not null,
           l.status = 'ativo' and r.status = 'ativo',
           l.whatsapp_avisos,
           c.situacao, c.perguntado_em, c.respondido_em
      from public.lojas l
      join public.redes r on r.id = l.rede_id
      left join public.whatsapp_contatos c
        on c.numero = privado.whatsapp_chave_numero(privado.whatsapp_numero(
                        coalesce(nullif(trim(l.telefone), ''), nullif(trim(r.telefone), ''))))
     where so_loja is null or l.id = so_loja
     order by 2;
end;
$$;

-- Manda o convite agora para o número da loja (ou de novo, para quem não
-- respondeu ou disse NÃO). Respeita o modo teste e o Não enviar da loja.
create or replace function public.agente_whatsapp_convidar(loja uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  cfg   privado.whatsapp_config;
  tel   text;
  avisa boolean;
  num   text;
  id    uuid;
begin
  if not public.e_gestor() then
    raise exception 'Sem permissão';
  end if;
  select * into cfg from privado.whatsapp_config where whatsapp_config.id = 1;
  if cfg is null or not cfg.ativo then
    raise exception 'Ligue o Agente WhatsApp antes de mandar o convite';
  end if;
  select coalesce(nullif(trim(l.telefone), ''), nullif(trim(r.telefone), '')), l.whatsapp_avisos
    into tel, avisa
    from public.lojas l join public.redes r on r.id = l.rede_id
   where l.id = loja;
  if not coalesce(avisa, true) then
    raise exception 'Esta loja está em Não enviar';
  end if;
  num := privado.whatsapp_numero(coalesce(nullif(trim(cfg.numero_teste), ''), tel));
  if num is null then
    raise exception 'Loja sem telefone válido no cadastro';
  end if;
  id := privado.whatsapp_convidar(num, loja);
  if id is null then
    raise exception 'Este número já aceitou receber as atualizações';
  end if;
  return id;
end;
$$;

-- Usada só por api/agente-whatsapp.js (service_role): o lembrete de pedido.
-- api/agente-whatsapp.js diz QUEM está na véspera ou atrasado (a conta da
-- Previsão de Pedidos); as regras decidem se manda, para quem e o quê. A
-- chave é por loja e dia esperado: o mesmo lembrete não sai duas vezes.
-- Com `simular`, só devolve o que mandaria.
drop function if exists public.agente_whatsapp_lembrete(uuid, date, text, text);

create or replace function public.agente_whatsapp_lembrete(
  loja uuid, esperado date, tipo_lembrete text, campos jsonb, regularidade text, simular boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tipo_lembrete not in ('vespera', 'atraso') then
    return '[]'::jsonb;
  end if;
  return privado.whatsapp_disparar(
    'lembrete_' || tipo_lembrete, loja, null,
    'lembrete_' || tipo_lembrete || ':' || loja || ':' || esperado,
    campos, jsonb_build_object('regularidade', regularidade), simular);
end;
$$;

-- Usada só por api/agente-whatsapp.js: o que o lembrete precisa saber.
create or replace function public.agente_whatsapp_lembrete_config()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object('ativo', ativo, 'urlApp', url_app,
    'gatilhos', (select coalesce(jsonb_agg(distinct gatilho), '[]'::jsonb) from public.whatsapp_regras
                  where ativo and gatilho in ('lembrete_vespera', 'lembrete_atraso')))
    from privado.whatsapp_config where id = 1;
$$;

revoke all on function public.agente_whatsapp_config() from public, anon;
revoke all on function public.agente_whatsapp_salvar(jsonb) from public, anon;
revoke all on function public.agente_whatsapp_previa(uuid, uuid, jsonb) from public, anon;
revoke all on function public.agente_whatsapp_testar(text) from public, anon;
revoke all on function public.agente_whatsapp_conferir() from public, anon;
revoke all on function public.agente_whatsapp_loja(uuid, boolean) from public, anon;
revoke all on function public.agente_whatsapp_lojas(uuid) from public, anon;
revoke all on function public.agente_whatsapp_convidar(uuid) from public, anon;
revoke all on function public.agente_whatsapp_resposta(text, text) from public, anon, authenticated;
revoke all on function public.agente_whatsapp_lembrete(uuid, date, text, jsonb, text, boolean) from public, anon, authenticated;
revoke all on function public.agente_whatsapp_lembrete_config() from public, anon, authenticated;
grant execute on function public.agente_whatsapp_config() to authenticated;
grant execute on function public.agente_whatsapp_salvar(jsonb) to authenticated;
grant execute on function public.agente_whatsapp_previa(uuid, uuid, jsonb) to authenticated;
grant execute on function public.agente_whatsapp_testar(text) to authenticated;
grant execute on function public.agente_whatsapp_conferir() to authenticated;
grant execute on function public.agente_whatsapp_loja(uuid, boolean) to authenticated;
grant execute on function public.agente_whatsapp_lojas(uuid) to authenticated;
grant execute on function public.agente_whatsapp_convidar(uuid) to authenticated;
grant execute on function public.agente_whatsapp_resposta(text, text) to service_role;
grant execute on function public.agente_whatsapp_lembrete(uuid, date, text, jsonb, text, boolean) to service_role;
grant execute on function public.agente_whatsapp_lembrete_config() to service_role;

commit;

-- ─── Conferência automática a cada 2 minutos (pg_cron) ──────────────────────
--
-- Fora da transação: se o pg_cron não estiver disponível, o resto já ficou.

do $$
begin
  begin
    create extension if not exists pg_cron;
  exception when others then
    raise notice 'pg_cron indisponível (%): os status são conferidos quando a aba abre.', sqlerrm;
    return;
  end;
  if exists (select 1 from cron.job where jobname = 'agente-whatsapp-conferir') then
    perform cron.unschedule('agente-whatsapp-conferir');
  end if;
  perform cron.schedule('agente-whatsapp-conferir', '*/2 * * * *', 'select privado.whatsapp_conferir()');
end;
$$;

-- Confira:  select * from public.mensagens_whatsapp order by criado_em desc limit 20;


-- ════════════ migracao-76-categorias-alimentacao-custos-fixos.sql ════════════

-- ============================================================================
--  Migração 76 — categorias de despesa "Alimentação" e "Custos fixos"
--
--    Alimentação   almoço, lanche, água mineral…
--    Custos fixos  aluguel do galpão/CD, contas que se repetem todo mês
--
--  A categoria de despesas é `text` com check: basta trocar a lista.
--  Rode ANTES de publicar a versão do app que traz as categorias novas —
--  sem isso o banco recusa a despesa e ela fica presa na fila de
--  Sincronização. Idempotente.
-- ============================================================================

begin;

alter table public.despesas drop constraint if exists despesas_categoria_check;

alter table public.despesas
  add constraint despesas_categoria_check
  check (categoria in ('Combustíveis', 'Diaristas', 'Funcionários',
                       'Fretes', 'Manutenção', 'Alimentação', 'Custos fixos',
                       'Investimentos', 'Outros', 'Impostos'));

commit;


-- ════════════ migracao-77-agente-whatsapp-meta.sql ════════════

-- ============================================================================
--  Migração 77 — Agente WhatsApp pela API oficial da Meta (Z-API Omni)
--
--  Novo provedor 'omni': o número da distribuidora conectado à API oficial
--  do WhatsApp pelo Z-API Omni (de preferência em Coexistência, que mantém o
--  app WhatsApp Business funcionando no celular).
--
--  O que muda na API oficial: o que a EMPRESA inicia (convite, pedido
--  confirmado, entrega, lembrete…) só sai como MODELO (template) aprovado
--  pela Meta, e a Meta cobra por mensagem entregue. Por isso:
--
--    - o texto de cada regra vira um modelo: os {campos} viram {{1}}, {{2}}…
--      (src/lib/agenteWhatsappTexto.js, modeloMeta). O botão "Enviar modelos
--      para a Meta" da aba (api/agente-whatsapp.js, acao "modelos") cria os
--      que faltam e acompanha o status; o resultado fica em
--      whatsapp_regras.meta_modelo { atual, aprovado };
--    - o envio usa o modelo APROVADO da regra — mudou o texto, até a Meta
--      aprovar o novo continua saindo o anterior; regra sem modelo aprovado
--      não manda (fica no histórico o porquê);
--    - o convite é um modelo com os botões "Sim, quero receber" / "Não quero"
--      (privado.whatsapp_config.meta_convite); a resposta ao SIM/NÃO e o
--      teste vão como texto livre (o cliente acabou de falar: janela de 24h).
--
--  Z-API e Evolution continuam funcionando como antes.
--
--  Rode depois da migracao-76. Idempotente.
-- ============================================================================

begin;

alter table privado.whatsapp_config drop constraint if exists whatsapp_config_provedor_check;
alter table privado.whatsapp_config
  add constraint whatsapp_config_provedor_check check (provedor in ('zapi', 'evolution', 'omni'));
alter table privado.whatsapp_config add column if not exists meta_waba text;
alter table privado.whatsapp_config add column if not exists meta_convite jsonb not null default '{}'::jsonb;
alter table privado.whatsapp_config add column if not exists meta_sincronizado_em timestamptz;

alter table public.whatsapp_regras add column if not exists meta_modelo jsonb not null default '{}'::jsonb;

-- O texto inicial de "Saiu para entrega" (migracao-76) termina com um campo, o
-- que a Meta recusa no modelo. Só muda se ninguém mexeu nele.
update public.whatsapp_regras
   set texto = E'Olá! Aqui é da *CVC Hortifruit* 🚚\n\nSeu pedido {pedido} saiu para entrega às {hora} e já está a caminho da *{loja}*. Até já!'
 where gatilho = 'saiu_entrega'
   and texto = E'Olá! Aqui é da *CVC Hortifruit* 🚚\n\nSeu pedido {pedido} saiu para entrega às {hora} e já está a caminho da *{loja}*.';

-- O valor de um campo como a Meta aceita no modelo: uma linha só (a lista de
-- itens vira "60 sc Laranja; 10 kg Abóbora"), sem tabulação nem vazio.
create or replace function privado.whatsapp_param(v text)
returns text
language sql
immutable
set search_path = ''
as $$
  select coalesce(nullif(trim(
    regexp_replace(
      regexp_replace(
        regexp_replace(coalesce(v, ''), '\s*\n\s*(?:[•·-]\s*)?', '; ', 'g'),
        '^[•·-]\s*', ''),
      '[\t ]{2,}|\t', ' ', 'g')), ''), '-');
$$;

drop function if exists privado.whatsapp_enviar(text, text, uuid, uuid, text, text, boolean, uuid);

create or replace function privado.whatsapp_enviar(
  p_chave text, p_tipo text, p_loja uuid, p_venda uuid, p_texto text, p_destino text default null,
  p_sem_convite boolean default false, p_regra uuid default null, p_modelo jsonb default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  cfg      privado.whatsapp_config;
  avisa    boolean := true;
  tel      text := p_destino;
  tel_loja text;
  v_num    text;
  motivo   text;
  msg_id   uuid;
  req      bigint;
  url      text;
  corpo    jsonb;
  cab      jsonb;
  aceite   text;
  convidar boolean := false;
  cliente  boolean := not p_sem_convite and p_tipo not in ('teste', 'convite', 'confirmacao');
  -- Na API oficial, o que a empresa inicia precisa de modelo aprovado. Só o
  -- teste e a resposta ao SIM/NÃO (o cliente acabou de falar) vão como texto.
  usa_modelo boolean;
  convite_ok boolean;
begin
  select * into cfg from privado.whatsapp_config where id = 1;
  usa_modelo := cfg.provedor = 'omni' and p_tipo not in ('teste', 'confirmacao');
  convite_ok := cfg.provedor <> 'omni'
             or coalesce(cfg.meta_convite -> 'aprovado' ->> 'nome', '') <> '';

  if p_loja is not null then
    select coalesce(nullif(trim(l.telefone), ''), nullif(trim(r.telefone), '')), l.whatsapp_avisos
      into tel_loja, avisa
      from public.lojas l
      join public.redes r on r.id = l.rede_id
     where l.id = p_loja;
    if p_destino is null then
      tel := tel_loja;
    end if;
  end if;

  v_num := privado.whatsapp_numero(coalesce(nullif(trim(cfg.numero_teste), ''), tel));

  if cfg is null or not cfg.ativo then
    motivo := 'Agente desligado';
  elsif cliente and not coalesce(avisa, true) then
    motivo := 'Loja marcada para não receber avisos';
  elsif v_num is null then
    motivo := case when coalesce(trim(tel), '') = '' then 'Sem telefone no cadastro'
                   else 'Telefone inválido: ' || tel end;
  elsif coalesce(trim(cfg.token), '') = '' or coalesce(trim(cfg.instancia), '') = ''
        or (cfg.provedor = 'evolution' and coalesce(trim(cfg.url_base), '') = '') then
    motivo := 'Provedor não configurado';
  elsif cliente then
    -- Cliente só recebe depois de responder SIM ao convite.
    select c.situacao into aceite from public.whatsapp_contatos c where c.numero = privado.whatsapp_chave_numero(v_num);
    if aceite is null and not convite_ok then
      motivo := 'O convite ainda não foi aprovado pela Meta (aba Agente WhatsApp → Modelos da Meta)';
    elsif aceite is null then
      motivo := 'Convite enviado: aguardando o cliente responder SIM';
      convidar := true;
    elsif aceite = 'perguntado' then
      motivo := 'Aguardando o cliente responder o convite';
    elsif aceite = 'recusado' then
      motivo := 'O cliente respondeu que não quer receber';
    end if;
  end if;
  if motivo is null and usa_modelo and coalesce(p_modelo ->> 'nome', '') = '' then
    motivo := 'Modelo da Meta ainda não aprovado para esta regra (aba Agente WhatsApp → Modelos da Meta)';
  end if;

  insert into public.mensagens_whatsapp (chave, tipo, regra_id, loja_id, venda_id, destino, texto, status, detalhe)
  values (p_chave, p_tipo, p_regra, p_loja, p_venda, v_num, p_texto,
          case when motivo is null then 'enviando' else 'ignorado' end, motivo)
  on conflict (chave) do nothing
  returning id into msg_id;

  if convidar and msg_id is not null then
    perform privado.whatsapp_convidar(v_num, p_loja);
  end if;

  if msg_id is null or motivo is not null then
    return msg_id;
  end if;

  if cfg.provedor = 'omni' then
    url := coalesce(nullif(rtrim(trim(cfg.url_base), '/'), ''), 'https://api.omni.z-api.io')
        || '/v1/channels/' || trim(cfg.instancia) || '/messages';
    cab := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || trim(cfg.token));
    if usa_modelo then
      corpo := jsonb_build_object(
        'recipient', jsonb_build_object('identifier', v_num),
        'content', jsonb_build_object('type', 'TEMPLATE', 'attachments', jsonb_build_array(jsonb_build_object(
          'template', jsonb_build_object(
            'name', p_modelo ->> 'nome',
            'language', jsonb_build_object('policy', 'deterministic', 'code', 'pt_BR'),
            'components', jsonb_build_array(jsonb_build_object(
              'type', 'body',
              'parameters', coalesce((select jsonb_agg(jsonb_build_object('type', 'text', 'text', v) order by i)
                                        from jsonb_array_elements_text(coalesce(p_modelo -> 'valores', '[]'::jsonb))
                                             with ordinality as x(v, i)), '[]'::jsonb))))))));
    else
      corpo := jsonb_build_object(
        'recipient', jsonb_build_object('identifier', v_num),
        'content', jsonb_build_object('type', 'TEXT', 'body', jsonb_build_object('message', p_texto)));
    end if;
  elsif cfg.provedor = 'zapi' then
    url  := coalesce(nullif(rtrim(trim(cfg.url_base), '/'), ''), 'https://api.z-api.io')
         || '/instances/' || trim(cfg.instancia) || '/token/' || trim(cfg.token) || '/send-text';
    corpo := jsonb_build_object('phone', v_num, 'message', p_texto, 'delayMessage', cfg.intervalo_segundos);
    cab   := jsonb_build_object('Content-Type', 'application/json')
          || case when coalesce(trim(cfg.client_token), '') <> ''
                  then jsonb_build_object('Client-Token', trim(cfg.client_token)) else '{}'::jsonb end;
  else
    url  := rtrim(trim(cfg.url_base), '/') || '/message/sendText/' || trim(cfg.instancia);
    corpo := jsonb_build_object('number', v_num, 'text', p_texto, 'delay', cfg.intervalo_segundos * 1000);
    cab   := jsonb_build_object('Content-Type', 'application/json', 'apikey', trim(cfg.token));
  end if;

  begin
    req := net.http_post(url := url, body := corpo, headers := cab, timeout_milliseconds := 20000);
    update public.mensagens_whatsapp set requisicao = req where id = msg_id;
  exception when others then
    update public.mensagens_whatsapp
       set status = 'erro', detalhe = 'Falha ao chamar o provedor: ' || sqlerrm, atualizado_em = now()
     where id = msg_id;
  end;

  return msg_id;
exception when others then
  raise warning 'agente whatsapp: %', sqlerrm;
  return null;
end;
$$;

revoke all on function privado.whatsapp_enviar(text, text, uuid, uuid, text, text, boolean, uuid, jsonb) from public, anon, authenticated;

create or replace function privado.whatsapp_disparar(
  p_gatilho text, p_loja uuid, p_venda uuid, p_chave text, p_campos jsonb, p_ctx jsonb, p_simular boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  cfg      privado.whatsapp_config;
  r        public.whatsapp_regras;
  v_rede   uuid;
  nome_loja text;
  nome_rede text;
  tel_loja text;
  tel_rede text;
  campos   jsonb;
  texto    text;
  para     text;
  alvos    jsonb := '[]'::jsonb;
  modelo   jsonb;
  a        jsonb;
  saida    jsonb := '[]'::jsonb;
  v_copia  text;
begin
  select * into cfg from privado.whatsapp_config where id = 1;
  if not p_simular and (cfg is null or not cfg.ativo) then
    return saida;
  end if;

  select l.rede_id, l.nome, rd.nome, nullif(trim(l.telefone), ''), nullif(trim(rd.telefone), '')
    into v_rede, nome_loja, nome_rede, tel_loja, tel_rede
    from public.lojas l join public.redes rd on rd.id = l.rede_id
   where l.id = p_loja;
  if v_rede is null then
    return saida;
  end if;

  campos := jsonb_build_object('loja', nome_rede || ' — ' || nome_loja, 'rede', nome_rede, 'nome_loja', nome_loja)
         || coalesce(p_campos, '{}'::jsonb);

  for r in
    select * from public.whatsapp_regras
     where ativo and gatilho = p_gatilho
     order by ordem, criado_em
  loop
    continue when not privado.whatsapp_regra_casa(r, p_loja, v_rede, p_ctx);

    texto  := privado.whatsapp_preencher(r.texto, campos);
    modelo := null;
    if cfg.provedor = 'omni' and coalesce(r.meta_modelo -> 'aprovado' ->> 'nome', '') <> '' then
      -- Vai o modelo aprovado, com o texto dele (que pode ser o de antes de
      -- uma mudança ainda em análise na Meta).
      modelo := jsonb_build_object(
        'nome', r.meta_modelo -> 'aprovado' ->> 'nome',
        'valores', (select coalesce(jsonb_agg(privado.whatsapp_param(campos ->> p) order by i), '[]'::jsonb)
                      from jsonb_array_elements_text(coalesce(r.meta_modelo -> 'aprovado' -> 'parametros', '[]'::jsonb))
                           with ordinality as x(p, i)));
      texto := privado.whatsapp_preencher(coalesce(r.meta_modelo -> 'aprovado' ->> 'texto', r.texto), campos);
    end if;
    para  := coalesce(r.destinatarios ->> 'enviar_para', 'loja');

    -- Destinos: (sufixo da chave, número, sem convite?)
    alvos := '[]'::jsonb;
    if para = 'loja' then
      alvos := alvos || jsonb_build_object('chave', 'cliente', 'numero', null, 'para', 'Loja', 'copia', false);
    elsif para in ('rede', 'ambos') then
      if para = 'ambos' then
        alvos := alvos || jsonb_build_object('chave', 'loja', 'numero', coalesce(tel_loja, ''), 'para', 'Loja', 'copia', false);
      end if;
      if para = 'rede' or privado.whatsapp_chave_numero(privado.whatsapp_numero(tel_rede))
                          is distinct from privado.whatsapp_chave_numero(privado.whatsapp_numero(tel_loja)) then
        alvos := alvos || jsonb_build_object('chave', 'rede', 'numero', coalesce(tel_rede, ''), 'para', 'Rede', 'copia', false);
      end if;
    end if;
    for v_copia in select jsonb_array_elements_text(coalesce(r.destinatarios -> 'copia', '[]'::jsonb)) loop
      continue when privado.whatsapp_numero(v_copia) is null;
      alvos := alvos || jsonb_build_object('chave', 'copia:' || privado.whatsapp_numero(v_copia),
                                           'numero', v_copia, 'para', 'Cópia', 'copia', true);
    end loop;

    for a in select * from jsonb_array_elements(alvos) loop
      if p_simular then
        saida := saida || jsonb_build_array(jsonb_build_object(
          'regra', r.id, 'nome', r.nome, 'para', a ->> 'para',
          'destino', coalesce(a ->> 'numero', tel_loja, tel_rede), 'texto', texto,
          'sem_modelo', cfg.provedor = 'omni' and modelo is null));
      else
        perform privado.whatsapp_enviar(
          p_chave || ':' || (a ->> 'chave'), p_gatilho, p_loja, p_venda, texto,
          a ->> 'numero', (a ->> 'copia')::boolean, r.id, modelo);
        saida := saida || jsonb_build_array(jsonb_build_object('regra', r.id, 'para', a ->> 'para'));
      end if;
    end loop;
    exit;  -- vale só a primeira regra que casar
  end loop;

  return saida;
exception when others then
  raise warning 'agente whatsapp (disparar %): %', p_gatilho, sqlerrm;
  return '[]'::jsonb;
end;
$$;

create or replace function privado.whatsapp_convidar(p_numero text, p_loja uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  chave_num text := privado.whatsapp_chave_numero(p_numero);
  cfg       privado.whatsapp_config;
  modelo    jsonb;
begin
  if chave_num is null then
    return null;
  end if;
  select * into cfg from privado.whatsapp_config where id = 1;
  if cfg.provedor = 'omni' then
    -- API oficial: o convite é o modelo aprovado (com os botões SIM / Não).
    if coalesce(cfg.meta_convite -> 'aprovado' ->> 'nome', '') = '' then
      return null;
    end if;
    modelo := jsonb_build_object('nome', cfg.meta_convite -> 'aprovado' ->> 'nome', 'valores', '[]'::jsonb);
  end if;
  if exists (select 1 from public.whatsapp_contatos c where c.numero = chave_num and c.situacao = 'aceito') then
    return null;
  end if;
  insert into public.whatsapp_contatos as c (numero, telefone, situacao, perguntado_em)
  values (chave_num, p_numero, 'perguntado', now())
  on conflict on constraint whatsapp_contatos_pkey do update
    set situacao = 'perguntado', telefone = excluded.telefone, perguntado_em = now(), atualizado_em = now();
  return privado.whatsapp_enviar(
    'convite:' || chave_num || ':' || gen_random_uuid(), 'convite', p_loja, null,
    coalesce(cfg.meta_convite -> 'aprovado' ->> 'texto', privado.whatsapp_msg('convite') ->> 'texto'), p_numero,
    false, null, modelo);
end;
$$;

create or replace function public.agente_whatsapp_config()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  c privado.whatsapp_config;
begin
  if not public.e_gestor() then
    raise exception 'Sem permissão';
  end if;
  select * into c from privado.whatsapp_config where id = 1;
  return jsonb_build_object(
    'ativo', c.ativo, 'provedor', c.provedor, 'urlBase', c.url_base, 'instancia', c.instancia,
    'temToken', coalesce(trim(c.token), '') <> '', 'temClientToken', coalesce(trim(c.client_token), '') <> '',
    'urlApp', c.url_app, 'numeroTeste', c.numero_teste, 'intervaloSegundos', c.intervalo_segundos,
    'mensagens', privado.whatsapp_mensagens(), 'padroes', privado.whatsapp_padroes(),
    'meta', jsonb_build_object('waba', c.meta_waba, 'convite', coalesce(c.meta_convite, '{}'::jsonb),
                               'sincronizadoEm', c.meta_sincronizado_em),
    'podeEditar', public.e_socio());
end;
$$;

-- Usada só por api/agente-whatsapp.js (service_role): o que a sincronização
-- dos modelos precisa.
create or replace function public.agente_whatsapp_meta()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'provedor', provedor, 'canal', instancia, 'secretKey', token, 'urlBase', url_base,
    'waba', meta_waba, 'convite', coalesce(meta_convite, '{}'::jsonb),
    'conviteTexto', privado.whatsapp_msg('convite') ->> 'texto')
    from privado.whatsapp_config where id = 1;
$$;

-- Usada só por api/agente-whatsapp.js: grava o resultado da sincronização.
create or replace function public.agente_whatsapp_gravar_modelos(waba text, regras jsonb, convite jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  e jsonb;
begin
  update privado.whatsapp_config
     set meta_waba = coalesce(waba, meta_waba),
         meta_convite = coalesce(convite, meta_convite),
         meta_sincronizado_em = now()
   where id = 1;
  for e in select * from jsonb_array_elements(coalesce(regras, '[]'::jsonb)) loop
    update public.whatsapp_regras set meta_modelo = e -> 'meta_modelo' where id = (e ->> 'id')::uuid;
  end loop;
end;
$$;

revoke all on function public.agente_whatsapp_config() from public, anon;
grant execute on function public.agente_whatsapp_config() to authenticated;
revoke all on function public.agente_whatsapp_meta() from public, anon, authenticated;
revoke all on function public.agente_whatsapp_gravar_modelos(text, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.agente_whatsapp_meta() to service_role;
grant execute on function public.agente_whatsapp_gravar_modelos(text, jsonb, jsonb) to service_role;

commit;


-- ════════════ migracao-78-programacao-pagamentos.sql ════════════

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


-- ════════════ migracao-79-conferencia-com-nfe.sql ════════════

-- ============================================================================
--  Migração 79 — pedido do link com NF-e já emitida não fica "a conferir"
--
--  Um pedido do cliente (migracao-21) que ganhou NF-e sem passar por
--  "Conferir" ficava preso: a NF-e trava a edição (o botão Conferir some) e a
--  marca `aguardando_conferencia` nunca saía. A NF-e já foi com aqueles
--  preços, então o pedido conta como conferido.
--
--  O app já trata assim ao ler os dados; isto só limpa a marca na tabela.
--  Idempotente: pode rodar de novo sem quebrar nada.
-- ============================================================================

update public.vendas
   set aguardando_conferencia = false
 where aguardando_conferencia
   and nfe_status in ('autorizada', 'consolidada');


-- ════════════ migracao-80-avisos-pagamentos-ntfy.sql ════════════

-- ============================================================================
--  Migração 80 — avisos da Programação de pagamentos no celular (ntfy)
--
--  Pelo mesmo tópico ntfy dos pedidos (Sincronização → Avisos no celular):
--    • "Novo pagamento" toda vez que entra conta na Programação de
--      pagamentos. Vários que sobem juntos (pagamento recorrente, fila do
--      offline) viram um aviso só. Editar ou marcar como pago não avisa.
--    • Todo dia às 7h (Aracaju), as contas que vencem no dia e ainda não
--      foram pagas, com o total das que já venceram.
--  O que é rodado no SQL Editor (importações) não avisa, como na migracao-20.
--
--  Para testar sem esperar as 7h:  select privado.avisar_vencimentos_dia(true);
--
--  Depois das migrações 55 e 78. Idempotente: pode rodar de novo.
-- ============================================================================

begin;

alter table privado.notificacao_pedidos add column if not exists ultimo_aviso_vencimentos date;

-- 1234.5 → "R$ 1.234,50" (sem depender do locale do servidor)
create or replace function privado.ntfy_brl(v numeric) returns text
language sql immutable set search_path = '' as $$
  select 'R$ ' || translate(to_char(coalesce(v, 0), 'FM999,999,999,990.00'), ',.', '.,');
$$;

-- 2026-11-19 → "qui 19/11"
create or replace function privado.ntfy_dia(d date) returns text
language sql immutable set search_path = '' as $$
  select (array['dom','seg','ter','qua','qui','sex','sáb'])[extract(dow from d)::int + 1] || ' ' || to_char(d, 'DD/MM');
$$;

-- ─── Pagamento novo ─────────────────────────────────────────────────────────

create or replace function privado.avisar_boleto_novo()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  qtd   int;
  soma  numeric;
  b     record;
  quem  text;
  lista text;
begin
  -- Só o que vem pela API do app: no SQL Editor não há JWT da requisição.
  if coalesce(current_setting('request.jwt.claims', true), '') = '' then
    return null;
  end if;

  begin
    select count(*), sum(valor) into qtd, soma from novos;
    if qtd = 0 then return null; end if;

    if auth.uid() is not null and to_regclass('public.perfis') is not null then
      execute 'select nullif(trim(nome), '''') from public.perfis where id = $1' into quem using auth.uid();
    end if;

    if qtd = 1 then
      select * into b from novos;
      perform privado.enviar_ntfy(
        'Novo pagamento: ' || coalesce(nullif(trim(b.empresa), ''), 'empresa não informada') || ' — ' || privado.ntfy_brl(b.valor),
        concat_ws(E'\n',
          'Vence ' || coalesce(privado.ntfy_dia(b.vencimento), 'sem data') || ' · ' || coalesce(nullif(trim(b.forma_pagamento), ''), 'Boleto'),
          nullif(trim(b.descricao), ''),
          case when b.pago then 'Já lançado como pago' end,
          'Lançado por ' || quem),
        privado.link_do_app('programacao'));
    else
      select string_agg(coalesce(privado.ntfy_dia(x.vencimento), 'sem data') || ' · ' || coalesce(nullif(trim(x.empresa), ''), 'Pagamento')
                        || ' — ' || privado.ntfy_brl(x.valor), E'\n' order by x.vencimento nulls last)
        into lista
        from (select * from novos order by vencimento nulls last limit 8) x;
      perform privado.enviar_ntfy(
        qtd || ' pagamentos novos — ' || privado.ntfy_brl(soma),
        concat_ws(E'\n', lista, case when qtd > 8 then '+ ' || (qtd - 8) || ' outros' end, 'Lançado por ' || quem),
        privado.link_do_app('programacao'));
    end if;
  exception when others then
    -- O aviso nunca pode impedir o pagamento de ser gravado.
    raise warning 'aviso de pagamento novo falhou: %', sqlerrm;
  end;
  return null;
end;
$$;

revoke all on function privado.avisar_boleto_novo() from public, anon, authenticated;

drop trigger if exists boletos_avisar_novo on public.boletos;
create trigger boletos_avisar_novo
  after insert on public.boletos
  referencing new table as novos
  for each statement execute function privado.avisar_boleto_novo();

-- ─── Contas que vencem hoje (7h) ────────────────────────────────────────────

create or replace function privado.avisar_vencimentos_dia(forcar boolean default false)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  hoje       date := (now() at time zone 'America/Maceio')::date;
  qtd        int;
  soma       numeric;
  lista      text;
  atras      int;
  atras_soma numeric;
begin
  if not forcar then
    update privado.notificacao_pedidos set ultimo_aviso_vencimentos = hoje
     where id = 1 and (ultimo_aviso_vencimentos is null or ultimo_aviso_vencimentos < hoje);
    if not found then return 'já avisado hoje'; end if;
  end if;

  select count(*), sum(valor) into qtd, soma
    from public.boletos where not coalesce(pago, false) and vencimento = hoje;
  if qtd = 0 then return 'nada vence hoje'; end if;

  select string_agg(coalesce(nullif(trim(x.empresa), ''), nullif(trim(x.descricao), ''), 'Pagamento')
                    || ' (' || coalesce(nullif(trim(x.forma_pagamento), ''), 'Boleto') || ') — ' || privado.ntfy_brl(x.valor),
                    E'\n' order by x.valor desc)
    into lista
    from (select * from public.boletos where not coalesce(pago, false) and vencimento = hoje order by valor desc limit 10) x;

  select count(*), sum(valor) into atras, atras_soma
    from public.boletos where not coalesce(pago, false) and vencimento < hoje;

  perform privado.enviar_ntfy(
    'Vence hoje: ' || qtd || case when qtd = 1 then ' conta — ' else ' contas — ' end || privado.ntfy_brl(soma),
    concat_ws(E'\n', lista,
      case when qtd > 10 then '+ ' || (qtd - 10) || ' outras' end,
      case when atras > 0 then 'Já vencidas e não pagas: ' || atras || ' — ' || privado.ntfy_brl(atras_soma) end),
    privado.link_do_app('programacao'));
  return 'avisado: ' || qtd;
end;
$$;

revoke all on function privado.avisar_vencimentos_dia(boolean) from public, anon, authenticated;

-- ─── Agendamento (o mesmo "Religar agendamentos" do painel) ─────────────────

create or replace function privado.agendar_avisos()
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  j record;
begin
  begin
    create extension if not exists pg_cron with schema pg_catalog;
  exception when others then
    return 'pg_cron indisponível (' || sqlerrm || '). Ligue em Database → Extensions → pg_cron no painel do Supabase e tente de novo.';
  end;

  for j in
    select * from (values
      ('lembrete-contagem-insumos', '0 19 * * 1',   'select privado.lembrar_contagem_insumos();'),  -- seg 16h
      ('lembrete-contagem-frutas',  '30 19 * * *',  'select privado.lembrar_contagem_frutas();'),   -- todo dia 16h30
      ('lembrete-preco-frutas',     '0 10 * * 1',   'select privado.lembrar_preco_frutas();'),      -- seg 7h
      ('aviso-falta-pedidos',       '45 10 * * *',  'select privado.avisar_falta_pedidos();'),      -- todo dia 7h45
      ('aviso-vencimentos-dia',     '0 10 * * *',   'select privado.avisar_vencimentos_dia();')     -- todo dia 7h
    ) as t(nome, agenda, comando)
  loop
    execute 'select cron.unschedule(jobid) from cron.job where jobname = $1' using j.nome;
    execute 'select cron.schedule($1, $2, $3)' using j.nome, j.agenda, j.comando;
  end loop;

  return 'ok';
end;
$$;

revoke all on function privado.agendar_avisos() from public, anon, authenticated;

-- Painel: igual ao da migracao-55, com o agendamento novo na lista.
create or replace function public.avisos_celular_status()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  cfg      privado.notificacao_pedidos;
  resposta jsonb;
  jobs     jsonb := '[]'::jsonb;
  envios   jsonb := '[]'::jsonb;
  tem_cron boolean := exists (select 1 from pg_extension where extname = 'pg_cron');
  tem_bucket boolean := false;
begin
  if not public.e_socio() then
    raise exception 'Só o sócio master mexe nos avisos do celular.';
  end if;

  select * into cfg from privado.notificacao_pedidos where id = 1;

  if tem_cron then
    begin
      execute $q$
        select coalesce(jsonb_agg(jsonb_build_object(
                 'nome', j.jobname, 'agenda', j.schedule, 'ativo', j.active,
                 'ultima', r.start_time, 'status', r.status, 'erro', r.return_message
               ) order by j.jobname), '[]'::jsonb)
          from cron.job j
          left join lateral (
            select d.start_time, d.status, d.return_message
              from cron.job_run_details d
             where d.jobid = j.jobid
             order by d.start_time desc
             limit 1
          ) r on true
         where j.jobname in ('lembrete-contagem-insumos', 'lembrete-contagem-frutas',
                             'lembrete-preco-frutas', 'aviso-falta-pedidos',
                             'aviso-vencimentos-dia')
      $q$ into jobs;
    exception when others then
      jobs := '[]'::jsonb;
    end;
  end if;

  -- Últimas respostas do ntfy (o pg_net guarda por algumas horas).
  begin
    execute $q$
      select coalesce(jsonb_agg(jsonb_build_object(
               'quando', x.created, 'codigo', x.status_code, 'erro', x.error_msg
             ) order by x.created desc), '[]'::jsonb)
        from (select created, status_code, error_msg from net._http_response order by created desc limit 5) x
    $q$ into envios;
  exception when others then
    envios := '[]'::jsonb;
  end;

  begin
    execute $q$select exists (select 1 from storage.buckets where id = 'promotores-fotos')$q$ into tem_bucket;
  exception when others then
    tem_bucket := false;
  end;

  resposta := jsonb_build_object(
    'gatilho_pedido', exists (select 1 from pg_trigger where tgrelid = 'public.vendas'::regclass and tgname = 'vendas_avisar_pedido_novo' and tgenabled <> 'D'),
    'gatilho_entrega', exists (select 1 from pg_trigger where tgrelid = 'public.vendas'::regclass and tgname = 'vendas_avisar_entrega_motorista' and tgenabled <> 'D'),
    'tempo_real_promotores', (select count(*) = 2 from pg_publication_tables
                               where pubname = 'supabase_realtime' and schemaname = 'public'
                                 and tablename in ('rotas_promotor', 'paradas_rota')),
    'fotos_promotores', tem_bucket,
    'ativo',    coalesce(cfg.ativo, false),
    'servidor', cfg.servidor,
    'topico',   cfg.topico,
    'url_app',  cfg.url_app,
    'pg_net',   exists (select 1 from pg_extension where extname = 'pg_net'),
    'pg_cron',  tem_cron,
    'jobs',     jobs,
    'envios',   envios
  );
  return resposta;
end;
$$;

commit;

do $$
declare r text;
begin
  r := privado.agendar_avisos();
  raise notice 'Agendamentos dos avisos: %', r;
end;
$$;


-- ════════════ migracao-81-pdf-do-boleto.sql ════════════

-- ============================================================================
--  Migração 81 — o arquivo do boleto na programação de pagamentos
--
--  O PDF (ou a foto) do boleto passa a ficar guardado junto do pagamento,
--  para abrir e conferir pela tela "Programação de pagamentos".
--
--    boletos.arquivo_path   caminho do arquivo no bucket
--    boletos.arquivo_nome   nome original do arquivo
--
--  O arquivo vai para o mesmo bucket privado dos comprovantes,
--  "despesas-comprovantes" (migracao-54), na pasta boletos/. As regras de
--  acesso do bucket já valem: só sócio/gestor lê e envia.
--
--  Sem esta migração o app continua funcionando: o pagamento é gravado sem o
--  arquivo. Idempotente.
-- ============================================================================

begin;

alter table public.boletos add column if not exists arquivo_path text;
alter table public.boletos add column if not exists arquivo_nome text;

commit;

notify pgrst, 'reload schema';


-- ════════════ migracao-82-sininho-avisos-pagamentos.sql ════════════

-- ============================================================================
--  Migração 82 — sininho da Programação de pagamentos: escolher quando e
--  como chegam os avisos de pagamento no celular (ntfy)
--
--  O sininho no alto da tela "Programação de pagamentos" grava aqui:
--    • aviso de pagamento novo: ligado ou desligado;
--    • resumo das contas a vencer: ligado ou desligado, em quais dias da
--      semana, a que horas (Aracaju) e com quantos dias de antecedência;
--      se um dia estiver desligado, o que vence nele entra no resumo do dia
--      de aviso anterior (ex.: sábado e domingo desligados → a sexta já
--      avisa o que vence no fim de semana);
--    • incluir ou não as contas já vencidas e não pagas no resumo;
--    • como chega: tópico do ntfy (vazio = o mesmo dos pedidos) e o som
--      (silencioso, normal, alto, urgente).
--
--  O agendamento "aviso-vencimentos-dia" (7h, migracao-80) passa a rodar de
--  hora em hora e só manda o resumo no dia e na hora escolhidos.
--
--  Quem mexe: sócio master e assistente administrativo (quem vê a tela).
--  Para testar sem esperar:  select privado.avisar_vencimentos_dia(true);
--
--  Depois da migracao-80. Idempotente: pode rodar de novo.
-- ============================================================================

begin;

create table if not exists privado.avisos_pagamentos (
  id             integer  primary key default 1 check (id = 1),
  novo_ativo     boolean  not null default true,
  resumo_ativo   boolean  not null default true,
  dias_semana    smallint[] not null default '{0,1,2,3,4,5,6}',  -- 0 = domingo … 6 = sábado
  hora           smallint not null default 7 check (hora between 0 and 23),
  dias_antes     smallint not null default 0 check (dias_antes between 0 and 15),
  incluir_vencidas boolean not null default true,
  topico         text,                                           -- vazio = tópico dos pedidos
  prioridade     smallint not null default 4 check (prioridade between 1 and 5),
  atualizado_em  timestamptz not null default now()
);
insert into privado.avisos_pagamentos (id) values (1) on conflict (id) do nothing;
alter table privado.avisos_pagamentos enable row level security;
revoke all on privado.avisos_pagamentos from public, anon, authenticated;

-- ─── Envio com o tópico e o som escolhidos ──────────────────────────────────

create or replace function privado.enviar_ntfy_pagamento(titulo text, mensagem text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  cfg   privado.notificacao_pedidos;
  pag   privado.avisos_pagamentos;
  corpo jsonb;
  dest  text;
  link  text := privado.link_do_app('programacao');
begin
  select * into cfg from privado.notificacao_pedidos where id = 1;
  select * into pag from privado.avisos_pagamentos where id = 1;
  dest := coalesce(nullif(trim(pag.topico), ''), nullif(trim(cfg.topico), ''));
  if cfg is null or not cfg.ativo or dest is null then
    return;
  end if;

  corpo := jsonb_build_object(
    'topic',    dest,
    'title',    titulo,
    'message',  mensagem,
    'tags',     jsonb_build_array('money_with_wings'),
    'priority', coalesce(pag.prioridade, 4)
  );
  if link is not null then
    corpo := corpo || jsonb_build_object('click', link);
  end if;

  perform net.http_post(
    url     := rtrim(coalesce(nullif(trim(cfg.servidor), ''), 'https://ntfy.sh'), '/') || '/',
    body    := corpo,
    headers := '{"Content-Type": "application/json"}'::jsonb
  );
end;
$$;
revoke all on function privado.enviar_ntfy_pagamento(text, text) from public, anon, authenticated;

-- ─── Pagamento novo (igual à migracao-80, agora respeitando o sininho) ──────

create or replace function privado.avisar_boleto_novo()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  qtd   int;
  soma  numeric;
  b     record;
  quem  text;
  lista text;
begin
  -- Só o que vem pela API do app: no SQL Editor não há JWT da requisição.
  if coalesce(current_setting('request.jwt.claims', true), '') = '' then
    return null;
  end if;

  begin
    if not coalesce((select novo_ativo from privado.avisos_pagamentos where id = 1), true) then
      return null;
    end if;

    select count(*), sum(valor) into qtd, soma from novos;
    if qtd = 0 then return null; end if;

    if auth.uid() is not null and to_regclass('public.perfis') is not null then
      execute 'select nullif(trim(nome), '''') from public.perfis where id = $1' into quem using auth.uid();
    end if;

    if qtd = 1 then
      select * into b from novos;
      perform privado.enviar_ntfy_pagamento(
        'Novo pagamento: ' || coalesce(nullif(trim(b.empresa), ''), 'empresa não informada') || ' — ' || privado.ntfy_brl(b.valor),
        concat_ws(E'\n',
          'Vence ' || coalesce(privado.ntfy_dia(b.vencimento), 'sem data') || ' · ' || coalesce(nullif(trim(b.forma_pagamento), ''), 'Boleto'),
          nullif(trim(b.descricao), ''),
          case when b.pago then 'Já lançado como pago' end,
          'Lançado por ' || quem));
    else
      select string_agg(coalesce(privado.ntfy_dia(x.vencimento), 'sem data') || ' · ' || coalesce(nullif(trim(x.empresa), ''), 'Pagamento')
                        || ' — ' || privado.ntfy_brl(x.valor), E'\n' order by x.vencimento nulls last)
        into lista
        from (select * from novos order by vencimento nulls last limit 8) x;
      perform privado.enviar_ntfy_pagamento(
        qtd || ' pagamentos novos — ' || privado.ntfy_brl(soma),
        concat_ws(E'\n', lista, case when qtd > 8 then '+ ' || (qtd - 8) || ' outros' end, 'Lançado por ' || quem));
    end if;
  exception when others then
    -- O aviso nunca pode impedir o pagamento de ser gravado.
    raise warning 'aviso de pagamento novo falhou: %', sqlerrm;
  end;
  return null;
end;
$$;
revoke all on function privado.avisar_boleto_novo() from public, anon, authenticated;

-- ─── Resumo das contas a vencer (roda de hora em hora) ──────────────────────

create or replace function privado.avisar_vencimentos_dia(forcar boolean default false)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  agora      timestamp := now() at time zone 'America/Maceio';
  hoje       date := agora::date;
  pag        privado.avisos_pagamentos;
  ate        date;
  proximo    date;
  qtd        int;
  soma       numeric;
  qtd_hoje   int;
  lista      text;
  atras      int := 0;
  atras_soma numeric;
  titulo     text;
begin
  select * into pag from privado.avisos_pagamentos where id = 1;

  if not forcar then
    if pag is null or not pag.resumo_ativo then return 'resumo desligado'; end if;
    if not (extract(dow from hoje)::smallint = any (pag.dias_semana)) then return 'hoje não é dia de aviso'; end if;
    if extract(hour from agora)::int <> pag.hora then return 'ainda não é a hora'; end if;
    update privado.notificacao_pedidos set ultimo_aviso_vencimentos = hoje
     where id = 1 and (ultimo_aviso_vencimentos is null or ultimo_aviso_vencimentos < hoje);
    if not found then return 'já avisado hoje'; end if;
  end if;

  -- Até onde olhar: a antecedência escolhida e, se os dias seguintes não
  -- tiverem aviso, até a véspera do próximo dia de aviso.
  ate := hoje + coalesce(pag.dias_antes, 0);
  select min(hoje + n) into proximo
    from generate_series(1, 7) n
   where extract(dow from hoje + n)::smallint = any (coalesce(pag.dias_semana, '{0,1,2,3,4,5,6}'));
  if proximo is not null and proximo - 1 > ate then
    ate := proximo - 1;
  end if;

  select count(*), sum(valor), count(*) filter (where vencimento = hoje) into qtd, soma, qtd_hoje
    from public.boletos where not coalesce(pago, false) and vencimento between hoje and ate;

  if coalesce(pag.incluir_vencidas, true) then
    select count(*), sum(valor) into atras, atras_soma
      from public.boletos where not coalesce(pago, false) and vencimento < hoje;
  end if;

  if qtd = 0 and atras = 0 then
    return case when ate = hoje then 'nada vence hoje' else 'nada vence até ' || to_char(ate, 'DD/MM') end;
  end if;

  select string_agg(
           case when ate > hoje then privado.ntfy_dia(x.vencimento) || ' · ' else '' end
           || coalesce(nullif(trim(x.empresa), ''), nullif(trim(x.descricao), ''), 'Pagamento')
           || ' (' || coalesce(nullif(trim(x.forma_pagamento), ''), 'Boleto') || ') — ' || privado.ntfy_brl(x.valor),
           E'\n' order by x.vencimento, x.valor desc)
    into lista
    from (select * from public.boletos
           where not coalesce(pago, false) and vencimento between hoje and ate
           order by vencimento, valor desc limit 12) x;

  titulo := case
    when qtd = 0 then 'Contas vencidas sem pagar: ' || atras || ' — ' || privado.ntfy_brl(atras_soma)
    when ate = hoje then 'Vence hoje: ' || qtd || case when qtd = 1 then ' conta — ' else ' contas — ' end || privado.ntfy_brl(soma)
    else 'A vencer até ' || privado.ntfy_dia(ate) || ': ' || qtd || case when qtd = 1 then ' conta — ' else ' contas — ' end
         || privado.ntfy_brl(soma)
  end;

  perform privado.enviar_ntfy_pagamento(
    titulo,
    concat_ws(E'\n',
      case when ate > hoje and qtd > 0 then 'Hoje: ' || qtd_hoje || case when qtd_hoje = 1 then ' conta' else ' contas' end end,
      lista,
      case when qtd > 12 then '+ ' || (qtd - 12) || ' outras' end,
      case when qtd > 0 and atras > 0 then 'Já vencidas e não pagas: ' || atras || ' — ' || privado.ntfy_brl(atras_soma) end));
  return 'avisado: ' || qtd;
end;
$$;
revoke all on function privado.avisar_vencimentos_dia(boolean) from public, anon, authenticated;

-- ─── Agendamento: o resumo passa a olhar de hora em hora ────────────────────

create or replace function privado.agendar_avisos()
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  j record;
begin
  begin
    create extension if not exists pg_cron with schema pg_catalog;
  exception when others then
    return 'pg_cron indisponível (' || sqlerrm || '). Ligue em Database → Extensions → pg_cron no painel do Supabase e tente de novo.';
  end;

  for j in
    select * from (values
      ('lembrete-contagem-insumos', '0 19 * * 1',   'select privado.lembrar_contagem_insumos();'),  -- seg 16h
      ('lembrete-contagem-frutas',  '30 19 * * *',  'select privado.lembrar_contagem_frutas();'),   -- todo dia 16h30
      ('lembrete-preco-frutas',     '0 10 * * 1',   'select privado.lembrar_preco_frutas();'),      -- seg 7h
      ('aviso-falta-pedidos',       '45 10 * * *',  'select privado.avisar_falta_pedidos();'),      -- todo dia 7h45
      ('aviso-vencimentos-dia',     '0 * * * *',    'select privado.avisar_vencimentos_dia();')     -- de hora em hora (o sininho escolhe)
    ) as t(nome, agenda, comando)
  loop
    execute 'select cron.unschedule(jobid) from cron.job where jobname = $1' using j.nome;
    execute 'select cron.schedule($1, $2, $3)' using j.nome, j.agenda, j.comando;
  end loop;

  return 'ok';
end;
$$;
revoke all on function privado.agendar_avisos() from public, anon, authenticated;

-- ─── O que o app chama ──────────────────────────────────────────────────────

create or replace function public.avisos_pagamentos_ler()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  cfg privado.notificacao_pedidos;
  pag privado.avisos_pagamentos;
begin
  if not public.e_gestor() then
    raise exception 'Só sócio master e assistente administrativo mexem nos avisos de pagamento.';
  end if;
  select * into cfg from privado.notificacao_pedidos where id = 1;
  select * into pag from privado.avisos_pagamentos where id = 1;
  return jsonb_build_object(
    'novo_ativo',       pag.novo_ativo,
    'resumo_ativo',     pag.resumo_ativo,
    'dias_semana',      to_jsonb(pag.dias_semana),
    'hora',             pag.hora,
    'dias_antes',       pag.dias_antes,
    'incluir_vencidas', pag.incluir_vencidas,
    'topico',           pag.topico,
    'prioridade',       pag.prioridade,
    'topico_geral',     cfg.topico,
    'servidor',         coalesce(nullif(trim(cfg.servidor), ''), 'https://ntfy.sh'),
    'ntfy_ligado',      coalesce(cfg.ativo, false) and coalesce(trim(cfg.topico), '') <> '',
    'pg_net',           exists (select 1 from pg_extension where extname = 'pg_net'),
    'pg_cron',          exists (select 1 from pg_extension where extname = 'pg_cron')
  );
end;
$$;

create or replace function public.avisos_pagamentos_salvar(p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_topico text := nullif(trim(p ->> 'topico'), '');
  v_dias   smallint[];
begin
  if not public.e_gestor() then
    raise exception 'Só sócio master e assistente administrativo mexem nos avisos de pagamento.';
  end if;
  if v_topico is not null and v_topico !~ '^[A-Za-z0-9_-]{1,64}$' then
    raise exception 'Tópico inválido: use só letras, números, - e _ (sem espaço nem acento).';
  end if;
  select coalesce(array_agg(distinct d::smallint order by d::smallint), '{}')
    into v_dias
    from jsonb_array_elements_text(coalesce(p -> 'dias_semana', '[]'::jsonb)) d
   where d ~ '^[0-6]$';

  update privado.avisos_pagamentos
     set novo_ativo       = coalesce((p ->> 'novo_ativo')::boolean, novo_ativo),
         resumo_ativo     = coalesce((p ->> 'resumo_ativo')::boolean, resumo_ativo),
         dias_semana      = case when p ? 'dias_semana' then v_dias else dias_semana end,
         hora             = coalesce((p ->> 'hora')::smallint, hora),
         dias_antes       = coalesce((p ->> 'dias_antes')::smallint, dias_antes),
         incluir_vencidas = coalesce((p ->> 'incluir_vencidas')::boolean, incluir_vencidas),
         topico           = case when p ? 'topico' then v_topico else topico end,
         prioridade       = coalesce((p ->> 'prioridade')::smallint, prioridade),
         atualizado_em    = now()
   where id = 1;

  -- Mudou a hora para mais tarde no mesmo dia: o resumo de hoje ainda sai.
  update privado.notificacao_pedidos set ultimo_aviso_vencimentos = null
   where id = 1 and ultimo_aviso_vencimentos = (now() at time zone 'America/Maceio')::date
     and extract(hour from now() at time zone 'America/Maceio')::int
         < (select hora from privado.avisos_pagamentos where id = 1);

  return public.avisos_pagamentos_ler();
end;
$$;

-- Manda o resumo agora (com o que houver) para conferir como chega.
create or replace function public.avisos_pagamentos_testar()
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  r text;
begin
  if not public.e_gestor() then
    raise exception 'Só sócio master e assistente administrativo mexem nos avisos de pagamento.';
  end if;
  r := privado.avisar_vencimentos_dia(true);
  if r not like 'avisado%' then
    perform privado.enviar_ntfy_pagamento('Teste — avisos de pagamento',
      'Se chegou, os avisos da Programação de pagamentos estão funcionando. (' || r || ')');
  end if;
  return r;
end;
$$;

revoke all on function public.avisos_pagamentos_ler() from public, anon;
revoke all on function public.avisos_pagamentos_salvar(jsonb) from public, anon;
revoke all on function public.avisos_pagamentos_testar() from public, anon;
grant execute on function public.avisos_pagamentos_ler() to authenticated;
grant execute on function public.avisos_pagamentos_salvar(jsonb) to authenticated;
grant execute on function public.avisos_pagamentos_testar() to authenticated;

commit;

notify pgrst, 'reload schema';

do $$
declare r text;
begin
  r := privado.agendar_avisos();
  raise notice 'Agendamentos dos avisos: %', r;
end;
$$;


-- ════════════ migracao-83-varios-avisos-pagamentos.sql ════════════

-- ============================================================================
--  Migração 83 — sininho da Programação de pagamentos: VÁRIOS avisos
--
--  Antes (migracao-82) havia um resumo só. Agora dá para cadastrar quantos
--  avisos quiser, cada um com o seu nome, dias da semana, hora, quais contas
--  (antecedência), se lembra as vencidas, som e tópico do ntfy. Ex.:
--    • "Contas do dia" — todo dia às 7h, só o que vence no dia;
--    • "Contas de amanhã" — seg a sex às 17h, o que vence amanhã;
--    • "Semana" — segunda às 8h, os próximos 7 dias.
--
--  O resumo que já estava configurado vira o primeiro aviso da lista. O
--  aviso de pagamento novo continua um só, com o som e o tópico próprios.
--
--  Para testar sem esperar:  select privado.avisar_vencimentos_dia(true);
--
--  Depois da migracao-82. Idempotente: pode rodar de novo.
-- ============================================================================

begin;

create table if not exists privado.avisos_pagamentos_regras (
  id               uuid     primary key default gen_random_uuid(),
  nome             text,
  ativo            boolean  not null default true,
  dias_semana      smallint[] not null default '{0,1,2,3,4,5,6}',   -- 0 = domingo … 6 = sábado
  hora             smallint not null default 7 check (hora between 0 and 23),
  dias_antes       smallint not null default 0 check (dias_antes between 0 and 31),
  incluir_vencidas boolean  not null default true,
  topico           text,                                            -- vazio = tópico dos pedidos
  prioridade       smallint not null default 4 check (prioridade between 1 and 5),
  ultimo_envio     date,
  criado_em        timestamptz not null default now()
);
alter table privado.avisos_pagamentos_regras enable row level security;
revoke all on privado.avisos_pagamentos_regras from public, anon, authenticated;

-- O resumo da migracao-82 vira o primeiro aviso (só na primeira vez).
insert into privado.avisos_pagamentos_regras (nome, ativo, dias_semana, hora, dias_antes, incluir_vencidas, topico, prioridade, ultimo_envio)
select 'Contas a vencer', a.resumo_ativo, a.dias_semana, a.hora, a.dias_antes, a.incluir_vencidas, a.topico, a.prioridade,
       (select ultimo_aviso_vencimentos from privado.notificacao_pedidos where id = 1)
  from privado.avisos_pagamentos a
 where a.id = 1
   and not exists (select 1 from privado.avisos_pagamentos_regras);

-- ─── Envio para um tópico e som escolhidos ──────────────────────────────────

create or replace function privado.enviar_ntfy_pagamento_para(p_topico text, p_prioridade smallint, titulo text, mensagem text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  cfg   privado.notificacao_pedidos;
  corpo jsonb;
  dest  text;
  link  text := privado.link_do_app('programacao');
begin
  select * into cfg from privado.notificacao_pedidos where id = 1;
  dest := coalesce(nullif(trim(p_topico), ''), nullif(trim(cfg.topico), ''));
  if cfg is null or not cfg.ativo or dest is null then
    return;
  end if;

  corpo := jsonb_build_object(
    'topic',    dest,
    'title',    titulo,
    'message',  mensagem,
    'tags',     jsonb_build_array('money_with_wings'),
    'priority', coalesce(p_prioridade, 4)
  );
  if link is not null then
    corpo := corpo || jsonb_build_object('click', link);
  end if;

  perform net.http_post(
    url     := rtrim(coalesce(nullif(trim(cfg.servidor), ''), 'https://ntfy.sh'), '/') || '/',
    body    := corpo,
    headers := '{"Content-Type": "application/json"}'::jsonb
  );
end;
$$;
revoke all on function privado.enviar_ntfy_pagamento_para(text, smallint, text, text) from public, anon, authenticated;

-- ─── Um aviso (regra): monta e manda o resumo ───────────────────────────────

create or replace function privado.enviar_resumo_pagamentos(p_id uuid, forcar boolean default false)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  agora      timestamp := now() at time zone 'America/Maceio';
  hoje       date := agora::date;
  r          privado.avisos_pagamentos_regras;
  ate        date;
  proximo    date;
  qtd        int;
  soma       numeric;
  qtd_hoje   int;
  lista      text;
  atras      int := 0;
  atras_soma numeric;
  titulo     text;
  nome       text;
begin
  select * into r from privado.avisos_pagamentos_regras where id = p_id;
  if r.id is null then return 'aviso não encontrado'; end if;

  if not forcar then
    if not r.ativo then return 'desligado'; end if;
    if not (extract(dow from hoje)::smallint = any (r.dias_semana)) then return 'hoje não é dia de aviso'; end if;
    if extract(hour from agora)::int <> r.hora then return 'ainda não é a hora'; end if;
    update privado.avisos_pagamentos_regras set ultimo_envio = hoje
     where id = r.id and (ultimo_envio is null or ultimo_envio < hoje);
    if not found then return 'já avisado hoje'; end if;
  end if;

  -- Até onde olhar: a antecedência escolhida e, se os dias seguintes não
  -- tiverem este aviso, até a véspera do próximo dia dele.
  ate := hoje + r.dias_antes;
  select min(hoje + n) into proximo
    from generate_series(1, 7) n
   where extract(dow from hoje + n)::smallint = any (r.dias_semana);
  if proximo is not null and proximo - 1 > ate then
    ate := proximo - 1;
  end if;

  select count(*), sum(valor), count(*) filter (where vencimento = hoje) into qtd, soma, qtd_hoje
    from public.boletos where not coalesce(pago, false) and vencimento between hoje and ate;

  if r.incluir_vencidas then
    select count(*), sum(valor) into atras, atras_soma
      from public.boletos where not coalesce(pago, false) and vencimento < hoje;
  end if;

  if qtd = 0 and atras = 0 then
    return case when ate = hoje then 'nada vence hoje' else 'nada vence até ' || to_char(ate, 'DD/MM') end;
  end if;

  select string_agg(
           case when ate > hoje then privado.ntfy_dia(x.vencimento) || ' · ' else '' end
           || coalesce(nullif(trim(x.empresa), ''), nullif(trim(x.descricao), ''), 'Pagamento')
           || ' (' || coalesce(nullif(trim(x.forma_pagamento), ''), 'Boleto') || ') — ' || privado.ntfy_brl(x.valor),
           E'\n' order by x.vencimento, x.valor desc)
    into lista
    from (select * from public.boletos
           where not coalesce(pago, false) and vencimento between hoje and ate
           order by vencimento, valor desc limit 12) x;

  titulo := case
    when qtd = 0 then 'Contas vencidas sem pagar: ' || atras || ' — ' || privado.ntfy_brl(atras_soma)
    when ate = hoje then 'Vence hoje: ' || qtd || case when qtd = 1 then ' conta — ' else ' contas — ' end || privado.ntfy_brl(soma)
    when ate = hoje + 1 and qtd_hoje = 0 then 'Vence amanhã: ' || qtd || case when qtd = 1 then ' conta — ' else ' contas — ' end || privado.ntfy_brl(soma)
    else 'A vencer até ' || privado.ntfy_dia(ate) || ': ' || qtd || case when qtd = 1 then ' conta — ' else ' contas — ' end
         || privado.ntfy_brl(soma)
  end;
  nome := nullif(trim(r.nome), '');

  perform privado.enviar_ntfy_pagamento_para(
    r.topico, r.prioridade,
    titulo,
    concat_ws(E'\n',
      nome,
      case when ate > hoje and qtd > 0 then 'Hoje: ' || qtd_hoje || case when qtd_hoje = 1 then ' conta' else ' contas' end end,
      lista,
      case when qtd > 12 then '+ ' || (qtd - 12) || ' outras' end,
      case when qtd > 0 and atras > 0 then 'Já vencidas e não pagas: ' || atras || ' — ' || privado.ntfy_brl(atras_soma) end));
  return 'avisado: ' || qtd;
end;
$$;
revoke all on function privado.enviar_resumo_pagamentos(uuid, boolean) from public, anon, authenticated;

-- O agendamento de hora em hora (migracao-82) chama esta: passa por todos.
create or replace function privado.avisar_vencimentos_dia(forcar boolean default false)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  r      record;
  saida  text := '';
begin
  for r in select id, coalesce(nullif(trim(nome), ''), 'aviso') as nome
             from privado.avisos_pagamentos_regras
            where forcar or ativo
            order by hora, criado_em
  loop
    begin
      saida := saida || r.nome || ': ' || privado.enviar_resumo_pagamentos(r.id, forcar) || E'\n';
    exception when others then
      saida := saida || r.nome || ': falhou (' || sqlerrm || E')\n';
    end;
  end loop;
  return coalesce(nullif(rtrim(saida, E'\n'), ''), 'nenhum aviso cadastrado');
end;
$$;
revoke all on function privado.avisar_vencimentos_dia(boolean) from public, anon, authenticated;

-- Pagamento novo: usa o som e o tópico do bloco "pagamento novo".
create or replace function privado.enviar_ntfy_pagamento(titulo text, mensagem text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  pag privado.avisos_pagamentos;
begin
  select * into pag from privado.avisos_pagamentos where id = 1;
  perform privado.enviar_ntfy_pagamento_para(pag.topico, pag.prioridade, titulo, mensagem);
end;
$$;
revoke all on function privado.enviar_ntfy_pagamento(text, text) from public, anon, authenticated;

-- ─── O que o app chama ──────────────────────────────────────────────────────

create or replace function public.avisos_pagamentos_ler()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  cfg privado.notificacao_pedidos;
  pag privado.avisos_pagamentos;
begin
  if not public.e_gestor() then
    raise exception 'Só sócio master e assistente administrativo mexem nos avisos de pagamento.';
  end if;
  select * into cfg from privado.notificacao_pedidos where id = 1;
  select * into pag from privado.avisos_pagamentos where id = 1;
  return jsonb_build_object(
    'novo_ativo',   pag.novo_ativo,
    'topico',       pag.topico,
    'prioridade',   pag.prioridade,
    'regras', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', r.id, 'nome', r.nome, 'ativo', r.ativo, 'dias_semana', to_jsonb(r.dias_semana),
               'hora', r.hora, 'dias_antes', r.dias_antes, 'incluir_vencidas', r.incluir_vencidas,
               'topico', r.topico, 'prioridade', r.prioridade, 'ultimo_envio', r.ultimo_envio
             ) order by r.hora, r.criado_em)
        from privado.avisos_pagamentos_regras r), '[]'::jsonb),
    'topico_geral', cfg.topico,
    'servidor',     coalesce(nullif(trim(cfg.servidor), ''), 'https://ntfy.sh'),
    'ntfy_ligado',  coalesce(cfg.ativo, false) and coalesce(trim(cfg.topico), '') <> '',
    'pg_net',       exists (select 1 from pg_extension where extname = 'pg_net'),
    'pg_cron',      exists (select 1 from pg_extension where extname = 'pg_cron')
  );
end;
$$;

-- Grava um aviso: sem id cria um novo; com id altera o que existe.
create or replace function public.avisos_pagamentos_regra_salvar(p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id     uuid := nullif(p ->> 'id', '')::uuid;
  v_topico text := nullif(trim(p ->> 'topico'), '');
  v_dias   smallint[];
  v_hora   smallint := coalesce((p ->> 'hora')::smallint, 7);
  agora    timestamp := now() at time zone 'America/Maceio';
begin
  if not public.e_gestor() then
    raise exception 'Só sócio master e assistente administrativo mexem nos avisos de pagamento.';
  end if;
  if v_topico is not null and v_topico !~ '^[A-Za-z0-9_-]{1,64}$' then
    raise exception 'Tópico inválido: use só letras, números, - e _ (sem espaço nem acento).';
  end if;
  select coalesce(array_agg(distinct d::smallint order by d::smallint), '{}')
    into v_dias
    from jsonb_array_elements_text(coalesce(p -> 'dias_semana', '[]'::jsonb)) d
   where d ~ '^[0-6]$';

  if v_id is null then
    insert into privado.avisos_pagamentos_regras (nome, ativo, dias_semana, hora, dias_antes, incluir_vencidas, topico, prioridade)
    values (nullif(trim(p ->> 'nome'), ''), coalesce((p ->> 'ativo')::boolean, true), v_dias, v_hora,
            coalesce((p ->> 'dias_antes')::smallint, 0), coalesce((p ->> 'incluir_vencidas')::boolean, true),
            v_topico, coalesce((p ->> 'prioridade')::smallint, 4));
  else
    update privado.avisos_pagamentos_regras
       set nome             = nullif(trim(p ->> 'nome'), ''),
           ativo            = coalesce((p ->> 'ativo')::boolean, ativo),
           dias_semana      = case when p ? 'dias_semana' then v_dias else dias_semana end,
           hora             = v_hora,
           dias_antes       = coalesce((p ->> 'dias_antes')::smallint, dias_antes),
           incluir_vencidas = coalesce((p ->> 'incluir_vencidas')::boolean, incluir_vencidas),
           topico           = v_topico,
           prioridade       = coalesce((p ->> 'prioridade')::smallint, prioridade),
           -- Mudou para uma hora que ainda não passou: o aviso de hoje ainda sai.
           ultimo_envio     = case when ultimo_envio = agora::date and extract(hour from agora)::int < v_hora
                                   then null else ultimo_envio end
     where id = v_id;
    if not found then
      raise exception 'Este aviso não existe mais — feche e abra o sininho de novo.';
    end if;
  end if;

  return public.avisos_pagamentos_ler();
end;
$$;

create or replace function public.avisos_pagamentos_regra_apagar(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.e_gestor() then
    raise exception 'Só sócio master e assistente administrativo mexem nos avisos de pagamento.';
  end if;
  delete from privado.avisos_pagamentos_regras where id = p_id;
  return public.avisos_pagamentos_ler();
end;
$$;

-- Manda agora o resumo de um aviso (ou um teste, se não houver conta).
create or replace function public.avisos_pagamentos_regra_testar(p_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  r   text;
  reg privado.avisos_pagamentos_regras;
begin
  if not public.e_gestor() then
    raise exception 'Só sócio master e assistente administrativo mexem nos avisos de pagamento.';
  end if;
  select * into reg from privado.avisos_pagamentos_regras where id = p_id;
  if reg.id is null then raise exception 'Este aviso não existe mais.'; end if;
  r := privado.enviar_resumo_pagamentos(p_id, true);
  if r not like 'avisado%' then
    perform privado.enviar_ntfy_pagamento_para(reg.topico, reg.prioridade,
      'Teste — ' || coalesce(nullif(trim(reg.nome), ''), 'aviso de pagamento'),
      'Se chegou, este aviso está funcionando. (' || r || ')');
  end if;
  return r;
end;
$$;

revoke all on function public.avisos_pagamentos_regra_salvar(jsonb) from public, anon;
revoke all on function public.avisos_pagamentos_regra_apagar(uuid) from public, anon;
revoke all on function public.avisos_pagamentos_regra_testar(uuid) from public, anon;
grant execute on function public.avisos_pagamentos_regra_salvar(jsonb) to authenticated;
grant execute on function public.avisos_pagamentos_regra_apagar(uuid) to authenticated;
grant execute on function public.avisos_pagamentos_regra_testar(uuid) to authenticated;

commit;

notify pgrst, 'reload schema';


-- ════════════ migracao-84-cnpj-fornecedores.sql ════════════

-- ============================================================================
--  Migração 84 — CNPJ / CPF dos fornecedores
--
--  O documento do fornecedor é o que aparece no extrato do banco (PIX, TED,
--  boleto). Guardado aqui, a conciliação bancária casa o lançamento com o
--  fornecedor certo, e a nota fiscal recebida já sugere o fornecedor pelo
--  CNPJ do emitente.
--
--  Guardado como digitado (com máscara); a comparação é feita só pelos
--  dígitos. Idempotente: pode rodar de novo.
-- ============================================================================

begin;

alter table public.fornecedores add column if not exists cnpj_cpf text;

create index if not exists fornecedores_cnpj_cpf_idx
  on public.fornecedores ((regexp_replace(cnpj_cpf, '\D', '', 'g')))
  where cnpj_cpf is not null;

commit;


-- ════════════ migracao-84-inventario-bens.sql ════════════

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
