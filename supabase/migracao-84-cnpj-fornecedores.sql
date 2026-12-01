-- ============================================================================
--  Migração 84 — CNPJ / CPF dos fornecedores
--
--  O documento do fornecedor é o que aparece no extrato do banco (PIX, TED,
--  boleto). Guardado aqui, a conciliação bancária casa o lançamento com o
--  fornecedor certo, e a nota fiscal recebida já sugere o fornecedor pelo
--  CNPJ do emitente.
--
--  Guardado como digitado (com máscara); a comparação é feita só pelos
--  dígitos. Idempotente: pode rodar de novo.
-- ============================================================================

begin;

alter table public.fornecedores add column if not exists cnpj_cpf text;

create index if not exists fornecedores_cnpj_cpf_idx
  on public.fornecedores ((regexp_replace(cnpj_cpf, '\D', '', 'g')))
  where cnpj_cpf is not null;

commit;
