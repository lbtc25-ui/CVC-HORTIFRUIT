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
