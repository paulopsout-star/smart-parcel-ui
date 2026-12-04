-- Limpeza da telemetria de erros: guarda 90 dias (pg_cron já está no projeto).
-- Agendamento pelo MCP foi recusado em 04/12/2026; rodar no SQL Editor. Idempotente.
do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') and not exists (select 1 from cron.job where jobname = 'client_errors_limpeza') then
    perform cron.schedule('client_errors_limpeza', '30 3 * * *', $cron$delete from public.client_errors where created_at < now() - interval '90 days'$cron$);
  end if;
end $$;
