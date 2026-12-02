import { Badge } from '@/components/ui/badge';
import { formatCents } from '@/lib/currency-utils';
import { formatarPct } from '@/lib/sem-juros';
import { lerOpcoesComJuros, type QuitaplusSjMetadata, type SemJurosMetadata } from './index';

/** Selo curto para listas e cabeçalhos. */
export function SemJurosBadge({ className = '' }: { className?: string }) {
  return (
    <Badge variant="outline" className={`border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 ${className}`}>
      Sem juros
    </Badge>
  );
}

/**
 * Linhas que só o administrador vê no detalhe da cobrança: a "taxa" desta modalidade é o
 * desconto que a operação retém do credor, conforme a tabela de faixas.
 */
export function SemJurosResumoAdmin({ dados, parcelas, uso }: { dados: SemJurosMetadata; parcelas?: number | null; uso?: QuitaplusSjMetadata | null }) {
  const retido = dados.desconto_retido_cents ?? (dados.total_cliente_cents - dados.a_vista_cents);
  const pctDivida = dados.divida_cents > 0 ? retido / dados.divida_cents : 0;
  const pctAVista = dados.a_vista_cents > 0 ? retido / dados.a_vista_cents : 0;
  const n = parcelas ?? dados.parcelas_selecionadas ?? null;
  const escada = lerOpcoesComJuros(dados);
  const degrauDe = (parcelas: number | null | undefined) => escada.find((o) => o.parcelas === parcelas) ?? null;
  // Juros efetivamente cobrados: o que foi autorizado no Quita+ (uso) ou, antes do pagamento, a escolha do operador
  const jurosCobrados = uso?.aprovado && uso.com_juros ? (uso.juros_cents ?? degrauDe(uso.parcelas)?.jurosCents ?? 0)
    : !uso?.aprovado && dados.parcelas_com_juros ? (degrauDe(n)?.jurosCents ?? 0) : 0;
  const parcelasComJuros = uso?.aprovado && uso.com_juros ? (uso.parcelas ?? n) : n;
  const totalComJuros = dados.total_cliente_cents + jurosCobrados;
  const faixa = [
    dados.parcelas_maximas > 0 ? `até ${dados.parcelas_maximas}x sem juros` : null,
    escada.length ? `${escada.map((o) => `${o.parcelas}x`).join(', ')} com juros` : null,
  ].filter(Boolean).join(' · ');

  return (
    <div className="space-y-1.5 text-sm rounded-md border border-emerald-500/20 bg-emerald-500/5 p-3">
      <div className="flex items-center justify-between">
        <span className="font-medium text-emerald-800 dark:text-emerald-200">
          Sem juros{n && n > 1 ? ` (${n}x${jurosCobrados > 0 ? ' com juros' : ''})` : ''} · {faixa}
        </span>
        <SemJurosBadge />
      </div>
      <div className="flex justify-between text-ds-text-muted">
        <span>Dívida original:</span><span>{formatCents(dados.divida_cents)}</span>
      </div>
      <div className="flex justify-between text-ds-text-muted">
        <span>Boleto do credor (à vista):</span><span>{formatCents(dados.a_vista_cents)}</span>
      </div>
      <div className="flex justify-between text-ds-text-muted">
        <span>Desconto do credor:</span>
        <span>{formatCents(dados.desconto_cents)} ({formatarPct(dados.desconto_pct ?? (dados.divida_cents ? dados.desconto_cents / dados.divida_cents : 0))})</span>
      </div>
      <div className="flex justify-between text-emerald-700 dark:text-emerald-300 font-medium">
        <span>Retido pela operação:</span>
        <span>{formatCents(retido)} ({formatarPct(pctDivida)} da dívida · {formatarPct(pctAVista)} sobre o à vista)</span>
      </div>
      {dados.abatimento_cents > 0 && (
        <div className="flex justify-between text-ds-text-muted">
          <span>Repassado ao cliente:</span><span>{formatCents(dados.abatimento_cents)}</span>
        </div>
      )}
      {escada.map((o) => (
        <div key={o.parcelas} className="flex justify-between text-ds-text-muted">
          <span>Opção {o.parcelas}x com juros:</span>
          <span>{formatCents(o.jurosCents)} de juros ({formatarPct(dados.divida_cents ? o.jurosCents / dados.divida_cents : 0)} da dívida) · cartão {formatCents(o.cartaoCents)}</span>
        </div>
      ))}
      {jurosCobrados > 0 && (
        <div className="flex justify-between text-emerald-700 dark:text-emerald-300 font-medium">
          <span>Juros cobrados do cliente{parcelasComJuros ? ` (${parcelasComJuros}x)` : ''}:</span>
          <span>+ {formatCents(jurosCobrados)} (retenção total {formatarPct(dados.divida_cents ? (retido + jurosCobrados) / dados.divida_cents : 0)} da dívida)</span>
        </div>
      )}
      <div className="flex justify-between border-t border-emerald-500/20 pt-1.5 mt-1.5">
        <span>Total do cliente{dados.pix_cents > 0 ? ' (PIX + cartão)' : ''}{jurosCobrados > 0 ? ' com juros' : ''}:</span>
        <span className="font-semibold">{formatCents(totalComJuros)}</span>
      </div>
    </div>
  );
}
