-- ============================================================================
--  Reclassificação — despesas lançadas em "Outros" que são Alimentação ou
--  Custos fixos. Rode DEPOIS da migracao-76.
--
--  Só mexe em despesas que estão em "Outros"; escolhe pela descrição:
--    Alimentação   almoço / almoco, lanche, água mineral, marmita, refeição
--    Custos fixos  aluguel, internet, energia
--  O resto (limpeza, diárias…) continua em "Outros".
--
--  Pode rodar de novo sem problema: o que já foi movido não é tocado.
-- ============================================================================

-- 1) CONFERIR antes: o que vai mudar (rode só este SELECT para ver a lista)
select data, descricao, valor,
       case
         when descricao ~* '(almo[cç]o|lanche|[aá]gua mineral|marmita|refei[cç])' then 'Alimentação'
         when descricao ~* '(aluguel|internet|energia)'                          then 'Custos fixos'
       end as nova_categoria
from public.despesas
where categoria = 'Outros'
  and descricao ~* '(almo[cç]o|lanche|[aá]gua mineral|marmita|refei[cç]|aluguel|internet|energia)'
order by data desc;

-- 2) MOVER
begin;

update public.despesas
   set categoria = 'Alimentação', atualizado_em = now()
 where categoria = 'Outros'
   and descricao ~* '(almo[cç]o|lanche|[aá]gua mineral|marmita|refei[cç])';

update public.despesas
   set categoria = 'Custos fixos', atualizado_em = now()
 where categoria = 'Outros'
   and descricao ~* '(aluguel|internet|energia)';

commit;
