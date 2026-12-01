-- ============================================================================
--  Migração 68 — sacos por caixa
--
--  Produto vendido em saco pode ter caixa própria: Saco 2,5 kg = 8 sacos por
--  caixa (20 kg), e não os 25 kg da caixa da fruta. Quando preenchido, o app
--  conta as caixas do produto por sacos ÷ sacos por caixa.
--
--    produtos.sacos_por_caixa   numeric, null = usa o peso da caixa da fruta
--
--  Já preenche os sacos de 2,5 kg com 8, só onde estiver vazio.
--  Rode ANTES de publicar a versão do app. Idempotente. Nada é apagado.
-- ============================================================================

begin;

alter table public.produtos add column if not exists sacos_por_caixa numeric;

update public.produtos set sacos_por_caixa = 8
 where sacos_por_caixa is null
   and unidade_venda = 'saco'
   and kg_por_unidade = 2.5;

commit;
