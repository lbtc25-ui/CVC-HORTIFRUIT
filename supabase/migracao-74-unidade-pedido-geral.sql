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
