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
