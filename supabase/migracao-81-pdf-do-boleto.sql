-- ============================================================================
--  Migração 81 — o arquivo do boleto na programação de pagamentos
--
--  O PDF (ou a foto) do boleto passa a ficar guardado junto do pagamento,
--  para abrir e conferir pela tela "Programação de pagamentos".
--
--    boletos.arquivo_path   caminho do arquivo no bucket
--    boletos.arquivo_nome   nome original do arquivo
--
--  O arquivo vai para o mesmo bucket privado dos comprovantes,
--  "despesas-comprovantes" (migracao-54), na pasta boletos/. As regras de
--  acesso do bucket já valem: só sócio/gestor lê e envia.
--
--  Sem esta migração o app continua funcionando: o pagamento é gravado sem o
--  arquivo. Idempotente.
-- ============================================================================

begin;

alter table public.boletos add column if not exists arquivo_path text;
alter table public.boletos add column if not exists arquivo_nome text;

commit;

notify pgrst, 'reload schema';
