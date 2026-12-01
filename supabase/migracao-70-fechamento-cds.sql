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
