-- Telemetria de erros do front (04/12/2026): o checkout público não tinha nenhum registro de erro do navegador;
-- só sabíamos de tela em branco pelo relato do cliente. A função client-error-report grava aqui (service role);
-- o admin consulta pelo painel/SQL. Nada de dado de cartão passa por aqui (só mensagem, pilha, URL e navegador).
-- Aplicada em produção pelo MCP em 04/12/2026 exatamente com estas instruções. Limpeza: 20261204120100.

create table if not exists public.client_errors (
  id              uuid primary key default gen_random_uuid(),
  created_at      timestamptz not null default now(),
  message         text not null,
  stack           text,
  component_stack text,
  url             text,
  user_agent      text,
  source          text not null default 'window',   -- 'boundary' | 'window' | 'unhandledrejection'
  context         jsonb not null default '{}'::jsonb,
  ip              inet
);
create index if not exists client_errors_created_at_idx on public.client_errors (created_at desc);

alter table public.client_errors enable row level security;

-- Só admin lê; ninguém grava pela Data API (a função usa service role, que ignora RLS)
create policy "client_errors: admin le" on public.client_errors
  for select to authenticated
  using (public.has_role(auth.uid(), 'admin'));

grant select on table public.client_errors to authenticated;
