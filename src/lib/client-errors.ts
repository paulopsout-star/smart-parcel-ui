/**
 * Telemetria mínima de erros do navegador → função client-error-report → tabela client_errors (admin consulta).
 *
 * Por que existe: em 04/12/2026 um cliente ficou com a tela em branco no checkout e não havia nenhum registro.
 * Regras: nunca envia dados de formulário (só mensagem, pilha, URL e um contexto curto), no máximo 5 envios por
 * carregamento de página, mesma mensagem não repete, e falha em silêncio (nunca pode quebrar a página).
 */
import { supabase } from '@/integrations/supabase/client';

type Fonte = 'boundary' | 'window' | 'unhandledrejection';

const LIMITE_POR_PAGINA = 5;
let enviados = 0;
const vistos = new Set<string>();

function descrever(err: unknown): { message: string; stack?: string } {
  if (err instanceof Error) return { message: err.message || err.name, stack: err.stack };
  if (typeof err === 'string') return { message: err };
  try { return { message: JSON.stringify(err).slice(0, 500) }; } catch { return { message: String(err) }; }
}

export function reportClientError(err: unknown, source: Fonte, extra?: { componentStack?: string; context?: Record<string, unknown> }) {
  try {
    const { message, stack } = descrever(err);
    if (!message) return;
    // Ruído conhecido que não é erro nosso
    if (/ResizeObserver loop|Script error\.?$/i.test(message)) return;
    const chave = `${source}:${message.slice(0, 200)}`;
    if (vistos.has(chave) || enviados >= LIMITE_POR_PAGINA) return;
    vistos.add(chave);
    enviados += 1;
    const body = {
      message,
      stack,
      componentStack: extra?.componentStack,
      url: window.location.href,
      source,
      context: { ...extra?.context, viewport: `${window.innerWidth}x${window.innerHeight}`, lang: navigator.language, online: navigator.onLine },
    };
    // fire-and-forget; invoke já manda a apikey do projeto
    void supabase.functions.invoke('client-error-report', { body }).catch(() => undefined);
  } catch {
    /* nunca propaga */
  }
}

/** Instala uma vez os ouvintes globais (erros fora do React e promessas rejeitadas). */
let instalado = false;
export function installClientErrorReporting() {
  if (instalado || typeof window === 'undefined') return;
  instalado = true;
  window.addEventListener('error', (ev) => {
    reportClientError(ev.error ?? ev.message, 'window', { context: { file: ev.filename, line: ev.lineno, col: ev.colno } });
  });
  window.addEventListener('unhandledrejection', (ev) => {
    reportClientError(ev.reason, 'unhandledrejection');
  });
}
