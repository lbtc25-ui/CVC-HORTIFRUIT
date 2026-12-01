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
