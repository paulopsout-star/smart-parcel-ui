// @ts-nocheck
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.57.4";

/**
 * client-error-report — recebe erros do navegador (ErrorBoundary, window.onerror, unhandledrejection) e grava em
 * public.client_errors. Pública (verify_jwt = false): o checkout roda sem login. Defesas: corpo limitado, campos
 * truncados, 1 erro por requisição, sem eco do que foi gravado. Nunca recebe dado de cartão: o front só manda
 * mensagem, pilha, URL e contexto curto.
 */
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

const cut = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : v == null ? null : String(v).slice(0, max));
const MAX_BODY = 32_000;
const FONTES = new Set(["boundary", "window", "unhandledrejection"]);

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ ok: false }, 405);
  try {
    const raw = await req.text();
    if (raw.length > MAX_BODY) return json({ ok: false, error: "too_large" }, 413);
    let body: Record<string, unknown> = {};
    try { body = JSON.parse(raw); } catch { return json({ ok: false, error: "bad_json" }, 400); }

    const message = cut(body.message, 1000);
    if (!message) return json({ ok: false, error: "no_message" }, 400);

    let context: Record<string, unknown> = {};
    if (body.context && typeof body.context === "object" && !Array.isArray(body.context)) {
      for (const [k, v] of Object.entries(body.context as Record<string, unknown>).slice(0, 20)) {
        context[cut(k, 40)!] = typeof v === "number" || typeof v === "boolean" ? v : cut(v, 300);
      }
    }
    const row = {
      message,
      stack: cut(body.stack, 8000),
      component_stack: cut(body.componentStack, 8000),
      url: cut(body.url, 1000),
      user_agent: cut(req.headers.get("user-agent"), 500),
      source: FONTES.has(String(body.source)) ? String(body.source) : "window",
      context,
      ip: (req.headers.get("cf-connecting-ip") || req.headers.get("x-real-ip") || "").split(",")[0].trim() || null,
    };

    const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const { error } = await supabase.from("client_errors").insert(row);
    if (error) {
      console.error("[client-error-report] insert:", error.message);
      return json({ ok: false }, 500);
    }
    console.log("[client-error-report]", { source: row.source, message: message.slice(0, 120), url: row.url });
    return json({ ok: true });
  } catch (e) {
    console.error("[client-error-report]", e);
    return json({ ok: false }, 500);
  }
});
