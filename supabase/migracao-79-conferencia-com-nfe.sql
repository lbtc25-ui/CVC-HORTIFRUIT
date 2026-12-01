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
