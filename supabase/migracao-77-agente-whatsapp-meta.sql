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
