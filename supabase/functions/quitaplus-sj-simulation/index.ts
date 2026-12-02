// @ts-nocheck
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.57.4";
import { corsHeaders, json, loadSjCharge, sjCardAmount, sjCondicoes, sjCtxForCharge, sjToken } from "../_shared/quitaplus-sj.ts";

/**
 * quitaplus-sj-simulation — condições de parcelamento SEM JUROS para uma cobrança.
 *
 * Diferenças em relação a quitaplus-simulation (fluxo atual, intacto):
 *   - recebe { chargeId } ou { paymentLinkId }, nunca valor nem lojista: tudo vem da cobrança;
 *   - só atende cobrança com modalidade = 'sem_juros' (senão { code: 'not_sem_juros' });
 *   - devolve as parcelas SEM juros da faixa da cobrança (parcela ≥ R$ 20,00) e, para cada degrau de
 *     metadata.sem_juros.opcoes_com_juros (3x/6x/9x/12x acima da faixa), a condição COM juros daquele degrau
 *     (comJuros: true, total = cartão + juros do degrau, simulada pelo valor com juros);
 *   - se o Quita+ devolver acréscimo para o lojista sem juros, responde { code: 'sem_juros_indisponivel' }
 *     e NÃO devolve condições (trava de segurança: o único "juros" possível é o já embutido nos degraus).
 *
 * Resposta compatível com usePaymentSimulation: { success, simulation: { conditions }, semJuros: {...} }.
 */
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ success: false, error: "Method not allowed" }, 405);

  try {
    const body = await req.json().catch(() => ({}));
    const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

    const loaded = await loadSjCharge(supabase, { chargeId: body?.chargeId, paymentLinkId: body?.paymentLinkId });
    if ("error" in loaded) return json({ success: false, error: loaded.error, code: loaded.code }, 200);
    const { charge } = loaded;

    const ctx = await sjCtxForCharge(supabase, charge);
    if ("error" in ctx) {
      console.error("[quitaplus-sj-simulation] contexto inválido:", ctx.error);
      return json({ success: false, error: "Modalidade sem juros indisponível", code: "sem_juros_config" }, 200);
    }

    if (sjCardAmount(charge) <= 0) return json({ success: false, error: "Cobrança sem valor de cartão", code: "no_card_amount" }, 200);

    const token = await sjToken(ctx);
    const r = await sjCondicoes(ctx, token, charge);
    if (!r.ok) {
      if (r.code === "upstream") {
        console.error("[quitaplus-sj-simulation] Quita+ HTTP", r.status, r.body);
        return json({ success: false, error: "Erro na simulação", code: "upstream", httpStatus: r.status }, 200);
      }
      console.error("[quitaplus-sj-simulation] condições sem juros indisponíveis", { chargeId: charge.id, ...(r.detalhe as object) });
      return json({
        success: false,
        code: "sem_juros_indisponivel",
        error: "Parcelamento sem juros indisponível no momento. Entre em contato com quem enviou a cobrança.",
      }, 200);
    }

    console.log("[quitaplus-sj-simulation]", { chargeId: charge.id, cartaoCents: r.cartaoCents, maxParcelas: r.maxParcelas, opcoesComJuros: r.opcoesComJuros, merchantId: ctx.merchantId });

    return json({
      success: true,
      simulation: { conditions: r.conditions },
      semJuros: { chargeId: charge.id, cartaoCents: r.cartaoCents, parcelasMaximas: r.maxParcelas, juros12x: r.juros12x, opcoesComJuros: r.opcoesComJuros, merchantId: ctx.merchantId },
    });
  } catch (e) {
    console.error("[quitaplus-sj-simulation] erro:", e);
    return json({ success: false, error: e instanceof Error ? e.message : "Erro desconhecido" }, 500);
  }
});
