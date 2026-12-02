// @ts-nocheck
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.57.4";

/**
 * public-charge-modalidade — diz ao checkout público qual é a modalidade de uma cobrança.
 *
 * Só lê o banco (sem Quita+). Entrada: GET ?id=<payment_link.id | charge.id> ou POST { id }.
 * Saída: { modalidade: 'com_juros' | 'sem_juros', chargeId, semJuros?: { parcelasMaximas, cartaoCents,
 *          opcoesComJuros: [{ parcelas, jurosCents, cartaoCents }], juros12x: { jurosCents, cartaoCents } | null }, pixSemTaxa? }.
 * opcoesComJuros = escada com juros (3x/6x/9x/12x acima da faixa; metadata.sem_juros.opcoes_com_juros, ou só a 12x nas
 * cobranças anteriores a 02/12/2026); juros12x é o degrau de 12x, mantido por compatibilidade.
 * pixSemTaxa = true só para cobranças de Links em massa (batch_id preenchido).
 * parcelasMaximas pode ser 0 (desconto entre 10% e 20%: só a escada com juros).
 * Para id desconhecido responde com_juros, que é o comportamento atual do checkout.
 *
 * Existe para o checkout decidir entre as funções atuais e as `quitaplus-sj-*` sem que nenhuma
 * função atual precise mudar.
 */
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": "no-store" } });

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  try {
    let id = new URL(req.url).searchParams.get("id") || "";
    if (!id && req.method === "POST") id = String((await req.json().catch(() => ({})))?.id || "");
    if (!uuid.test(id)) return json({ modalidade: "com_juros", chargeId: null });

    const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

    let chargeId = id;
    const { data: link } = await supabase.from("payment_links").select("charge_id").eq("id", id).maybeSingle();
    if (link?.charge_id) chargeId = link.charge_id;

    const { data: charge } = await supabase.from("charges").select("id, modalidade, metadata, batch_id").eq("id", chargeId).maybeSingle();
    if (!charge) return json({ modalidade: "com_juros", chargeId: null });

    // Cobrança de Links em massa (Combinaí, batch_id preenchido): o PIX não tem taxa. Nas demais o campo não aparece.
    const lote = charge.batch_id ? { pixSemTaxa: true } : {};
    if (charge.modalidade !== "sem_juros") return json({ modalidade: "com_juros", chargeId: charge.id, ...lote });

    const sj = (charge.metadata?.sem_juros ?? {}) as Record<string, unknown>;
    const cartaoCents = Number(sj.cartao_cents) || 0;
    const parcelasMaximas = Math.min(12, Math.max(0, Number(sj.parcelas_maximas) || 0));
    // Escada com juros: só degraus coerentes (3/6/9/12 acima da faixa, juros > 0, cartão = cartão + juros, parcela ≥ R$ 20)
    const brutas: unknown[] = Array.isArray(sj.opcoes_com_juros)
      ? sj.opcoes_com_juros
      : [{ parcelas: 12, juros_cents: sj.juros_12x_cents, cartao_cents: sj.cartao_12x_cents }];
    const vistas = new Set<number>();
    const opcoesComJuros = brutas
      .map((b) => {
        const o = (b ?? {}) as Record<string, unknown>;
        return { parcelas: Math.round(Number(o.parcelas) || 0), jurosCents: Math.round(Number(o.juros_cents) || 0), cartaoCents: Math.round(Number(o.cartao_cents) || 0) };
      })
      .filter((o) => [3, 6, 9, 12].includes(o.parcelas) && o.parcelas > parcelasMaximas && o.jurosCents > 0 && o.cartaoCents === cartaoCents + o.jurosCents && Math.floor(o.cartaoCents / o.parcelas) >= 2000)
      .filter((o) => !vistas.has(o.parcelas) && vistas.add(o.parcelas))
      .sort((a, b) => a.parcelas - b.parcelas);
    const d12 = opcoesComJuros.find((o) => o.parcelas === 12);
    return json({
      modalidade: "sem_juros",
      chargeId: charge.id,
      semJuros: {
        parcelasMaximas,
        cartaoCents,
        opcoesComJuros,
        juros12x: d12 ? { jurosCents: d12.jurosCents, cartaoCents: d12.cartaoCents } : null,
      },
      ...lote,
    });
  } catch (e) {
    console.error("[public-charge-modalidade]", e);
    return json({ modalidade: "com_juros", chargeId: null, error: "erro_interno" });
  }
});
