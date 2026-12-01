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
