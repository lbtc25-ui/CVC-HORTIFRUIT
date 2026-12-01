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
