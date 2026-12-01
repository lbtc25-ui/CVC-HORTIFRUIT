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
