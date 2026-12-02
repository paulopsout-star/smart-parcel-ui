/**
 * Parcelamento sem juros financiado pelo desconto do credor.
 *
 * Regra de negócio (out/2026):
 *  - O credor concede um desconto d = (dívida − valor à vista) / dívida.
 *  - A tabela de referência diz até quantas parcelas sem juros esse desconto financia.
 *  - Até 30% de desconto, o cliente paga o valor integral da dívida, parcelado sem juros.
 *  - Acima de 30%, a operação retém no máximo 35% de desconto (30% financiam as 12x e
 *    5% são margem extra). O desconto que passar disso é repassado ao cliente, reduzindo
 *    o total parcelado.
 *  - Abaixo de 30% (dez/2026): além das parcelas sem juros da faixa, existe a opção de 12x COM juros:
 *    o cliente completa o que falta para 30% da dívida (juros = 30% × dívida − desconto) e esse
 *    acréscimo entra no valor do cartão. Ex.: dívida 1.000, à vista 800 (20%) → 3x de 333,33 sem
 *    juros OU 12x de 91,67 (1.100). Os juros são calculados sempre sobre a dívida, mesmo com PIX.
 *  - Entre 10% e 20% só existe a opção de 12x com juros (não há faixa sem juros).
 *  - Abaixo de 10% não há modalidade sem juros: cai no fluxo atual, com juros do Quita+.
 *  - Pagamento combinado: o operador informa o PIX; o restante do total do cliente vai
 *    para o cartão. Não há taxa de PIX neste fluxo.
 *  - Parcela mínima de R$ 20,00.
 *
 * Tudo em centavos inteiros; percentuais como fração (0,30 = 30%).
 */

export interface FaixaSemJuros {
  /** Desconto mínimo do credor (fração) para liberar a faixa. */
  descontoMinimo: number;
  parcelasMaximas: number;
}

/** Tabela de referência: "desconto do credor a partir de" → parcelas sem juros. Ordem decrescente. */
export const TABELA_SEM_JUROS: readonly FaixaSemJuros[] = [
  { descontoMinimo: 0.30, parcelasMaximas: 12 },
  { descontoMinimo: 0.27, parcelasMaximas: 9 },
  { descontoMinimo: 0.25, parcelasMaximas: 6 },
  { descontoMinimo: 0.20, parcelasMaximas: 3 },
];

/** Desconto mínimo que habilita a modalidade (piso de dez/2026: 10%, só com a opção de 12x com juros). */
export const DESCONTO_MINIMO_SEM_JUROS = 0.10;

/** Menor desconto que libera alguma parcela SEM juros (primeira faixa da tabela). */
export const DESCONTO_MINIMO_FAIXA_SEM_JUROS = TABELA_SEM_JUROS[TABELA_SEM_JUROS.length - 1].descontoMinimo;

/** Retenção que financia 12x; abaixo disso o cliente completa a diferença como juros na opção de 12x. */
export const DESCONTO_ALVO_12X = 0.30;
export const PARCELAS_COM_JUROS = 12;

/** Desconto máximo que a operação retém (padrão); o excedente volta para o cliente. */
export const DESCONTO_MAXIMO_RETIDO = 0.35;
/** Menor retenção que uma empresa pode ter (companies.sem_juros_retencao_maxima vai de 0.30 a 0.35). */
export const RETENCAO_MINIMA = 0.30;

/**
 * Retenção máxima da empresa (companies.sem_juros_retencao_maxima), limitada ao intervalo aceito pelo banco;
 * nula/inválida → padrão 0.35. É o mesmo tratamento de public.sem_juros_regras(..., p_retencao_maxima).
 */
export function normalizarRetencao(valor?: number | null): number {
  const v = Number(valor);
  if (!Number.isFinite(v)) return DESCONTO_MAXIMO_RETIDO;
  return Math.min(DESCONTO_MAXIMO_RETIDO, Math.max(RETENCAO_MINIMA, v));
}

/** Acima deste desconto começa o repasse ao cliente. */
export const DESCONTO_INICIO_REPASSE = 0.30;

export const PARCELA_MINIMA_CENTS = 2000;

/**
 * Como interpretar o limite de 35% quando o desconto passa de 30%:
 *  - 'sobre_a_divida': a operação retém até 35% DA DÍVIDA (total do cliente = à vista + 35% × dívida).
 *  - 'sobre_o_desconto': a operação retém 35% DO VALOR DO DESCONTO (total = à vista + 35% × desconto).
 * Pendente de confirmação com o negócio; o restante do código não muda ao trocar aqui.
 */
export const MODO_LIMITE_RETIDO: 'sobre_a_divida' | 'sobre_o_desconto' = 'sobre_a_divida';

export interface EntradaSemJuros {
  dividaCents: number;
  aVistaCents: number;
  /** Quanto o cliente paga no PIX (pagamento combinado). Padrão 0. */
  pixCents?: number;
  /** Retenção máxima da empresa da cobrança (0.30 a 0.35 da dívida). Padrão DESCONTO_MAXIMO_RETIDO. */
  retencaoMaxima?: number;
}

export interface OpcaoParcela {
  parcelas: number;
  /** Valor das parcelas 1..n-1 (a última absorve o resto de centavos). */
  valorParcelaCents: number;
  ultimaParcelaCents: number;
  totalCents: number;
  /** true só na opção de 12x com juros (total = cartão + juros). */
  comJuros?: boolean;
  /** Juros embutidos no total (0 nas opções sem juros). */
  jurosCents?: number;
}

export interface ResultadoSemJuros {
  valido: boolean;
  erro?: string;

  dividaCents: number;
  aVistaCents: number;
  /** Desconto concedido pelo credor (dívida − à vista). */
  descontoCents: number;
  /** Fração 0..1. */
  descontoPct: number;

  /** Desconto ≥ 10%: a cobrança entra na modalidade (sem juros e/ou 12x com juros). */
  elegivel: boolean;
  /** Parcelas SEM juros da faixa; 0 entre 10% e 20% (só existe a opção de 12x com juros). */
  parcelasMaximas: number;
  /** Juros da opção de 12x = 30% × dívida − desconto; 0 quando o desconto já é ≥ 30% ou não elegível. */
  jurosCents: number;
  /** Valor do cartão na opção de 12x com juros (cartão + juros); 0 quando não existe essa opção. */
  cartao12xCents: number;

  /** Retenção máxima usada no cálculo (a da empresa; 0.35 por padrão). */
  retencaoMaxima: number;
  /** Fração do desconto retida pela operação (≤ retencaoMaxima). */
  descontoRetidoPct: number;
  descontoRetidoCents: number;
  /** Total que o cliente paga (PIX + cartão). */
  totalClienteCents: number;
  /** Parte do desconto repassada ao cliente (dívida − total do cliente). */
  abatimentoCents: number;

  pixCents: number;
  cartaoCents: number;
  /** Total do cliente − valor à vista: cobre a taxa do Quita+ e a margem. */
  margemOperacaoCents: number;

  /** Opções de parcelamento sem juros para o valor do cartão (vazio se não elegível ou cartão = 0). */
  opcoes: OpcaoParcela[];
  /** Opção de 12x com juros (desconto < 30%); null se não existe ou a parcela ficaria abaixo do mínimo. */
  opcao12x: OpcaoParcela | null;
}

function faixaPara(descontoPct: number): number {
  for (const faixa of TABELA_SEM_JUROS) {
    if (descontoPct + 1e-9 >= faixa.descontoMinimo) return faixa.parcelasMaximas;
  }
  return 0;
}

/** Divide `totalCents` em `n` parcelas; a última absorve a diferença de centavos. */
export function dividirParcelas(totalCents: number, n: number): OpcaoParcela {
  const base = Math.floor(totalCents / n);
  const ultima = totalCents - base * (n - 1);
  return { parcelas: n, valorParcelaCents: base, ultimaParcelaCents: ultima, totalCents };
}

export function calcularSemJuros(entrada: EntradaSemJuros): ResultadoSemJuros {
  const dividaCents = Math.round(entrada.dividaCents || 0);
  const aVistaCents = Math.round(entrada.aVistaCents || 0);
  const pixCents = Math.max(0, Math.round(entrada.pixCents || 0));
  const retencaoMaxima = normalizarRetencao(entrada.retencaoMaxima);

  const vazio: ResultadoSemJuros = {
    valido: false,
    dividaCents, aVistaCents, descontoCents: 0, descontoPct: 0,
    elegivel: false, parcelasMaximas: 0, jurosCents: 0, cartao12xCents: 0,
    retencaoMaxima, descontoRetidoPct: 0, descontoRetidoCents: 0, totalClienteCents: 0, abatimentoCents: 0,
    pixCents, cartaoCents: 0, margemOperacaoCents: 0, opcoes: [], opcao12x: null,
  };

  if (dividaCents <= 0) return { ...vazio, erro: 'Informe o valor da dívida.' };
  if (aVistaCents <= 0) return { ...vazio, erro: 'Informe o valor à vista.' };
  if (aVistaCents > dividaCents) return { ...vazio, erro: 'O valor à vista não pode ser maior que a dívida.' };

  const descontoCents = dividaCents - aVistaCents;
  const descontoPct = descontoCents / dividaCents;
  const parcelasMaximas = faixaPara(descontoPct);
  const elegivel = descontoPct + 1e-9 >= DESCONTO_MINIMO_SEM_JUROS;
  // 12x com juros: só quando a faixa não chega a 12x. Juros = o que falta para 30% da dívida (inteiro em centavos).
  const jurosCents = elegivel && parcelasMaximas < PARCELAS_COM_JUROS
    ? Math.max(0, Math.round(dividaCents * DESCONTO_ALVO_12X) - descontoCents)
    : 0;

  // Quanto do desconto a operação retém e quanto volta para o cliente
  let descontoRetidoCents: number;
  if (descontoPct <= DESCONTO_INICIO_REPASSE) {
    descontoRetidoCents = descontoCents; // cliente paga a dívida integral
  } else if (MODO_LIMITE_RETIDO === 'sobre_a_divida') {
    descontoRetidoCents = Math.min(descontoCents, Math.round(dividaCents * retencaoMaxima));
  } else {
    descontoRetidoCents = Math.round(descontoCents * retencaoMaxima);
  }
  const descontoRetidoPct = descontoRetidoCents / dividaCents;
  const totalClienteCents = aVistaCents + descontoRetidoCents;
  const abatimentoCents = dividaCents - totalClienteCents;

  if (pixCents > totalClienteCents) {
    return {
      ...vazio,
      descontoCents, descontoPct, elegivel, parcelasMaximas, jurosCents,
      descontoRetidoPct, descontoRetidoCents, totalClienteCents, abatimentoCents,
      erro: 'O valor do PIX não pode ser maior que o total a pagar pelo cliente.',
    };
  }

  const cartaoCents = totalClienteCents - pixCents;
  const margemOperacaoCents = totalClienteCents - aVistaCents;

  const opcoes: OpcaoParcela[] = [];
  if (elegivel && cartaoCents > 0) {
    for (let n = 1; n <= parcelasMaximas; n++) {
      const opcao = dividirParcelas(cartaoCents, n);
      if (n > 1 && opcao.valorParcelaCents < PARCELA_MINIMA_CENTS) break; // parcelas só diminuem daqui em diante
      opcoes.push(opcao);
    }
  }

  // Opção de 12x com juros: cartão + juros, respeitando a parcela mínima
  let opcao12x: OpcaoParcela | null = null;
  let cartao12xCents = 0;
  if (elegivel && cartaoCents > 0 && jurosCents > 0) {
    cartao12xCents = cartaoCents + jurosCents;
    const o = dividirParcelas(cartao12xCents, PARCELAS_COM_JUROS);
    if (o.valorParcelaCents >= PARCELA_MINIMA_CENTS) opcao12x = { ...o, comJuros: true, jurosCents };
    else cartao12xCents = 0;
  }

  return {
    valido: true,
    dividaCents, aVistaCents, descontoCents, descontoPct,
    elegivel, parcelasMaximas, jurosCents, cartao12xCents,
    retencaoMaxima, descontoRetidoPct, descontoRetidoCents, totalClienteCents, abatimentoCents,
    pixCents, cartaoCents, margemOperacaoCents, opcoes, opcao12x,
  };
}

export function formatarPct(fracao: number, casas = 1): string {
  return `${(fracao * 100).toLocaleString('pt-BR', { minimumFractionDigits: casas, maximumFractionDigits: casas })}%`;
}

/** Dados levados do simulador para a tela de nova cobrança. */
export interface SemJurosPrefill {
  dividaCents: number;
  aVistaCents: number;
  descontoCents: number;
  pixCents: number;
  cartaoCents: number;
  totalClienteCents: number;
  abatimentoCents: number;
  parcelasMaximas: number;
  /** Juros da opção de 12x (0 quando não existe). */
  jurosCents: number;
  /** Cartão + juros na opção de 12x (0 quando não existe). */
  cartao12xCents: number;
  /** Parcela escolhida no simulador (1 = à vista); null quando o PIX cobre tudo. */
  parcelasSelecionadas: number | null;
  /** true quando a escolha foi a opção de 12x com juros. */
  comJuros: boolean;
  /** Retenção máxima da empresa usada no cálculo (0.30 a 0.35). Ausente em prefills antigos = 0.35. */
  retencaoMaxima?: number;
}

export function montarPrefill(resultado: ResultadoSemJuros, opcao: OpcaoParcela | null): SemJurosPrefill {
  return {
    dividaCents: resultado.dividaCents,
    aVistaCents: resultado.aVistaCents,
    descontoCents: resultado.descontoCents,
    pixCents: resultado.pixCents,
    cartaoCents: resultado.cartaoCents,
    totalClienteCents: resultado.totalClienteCents,
    abatimentoCents: resultado.abatimentoCents,
    parcelasMaximas: resultado.parcelasMaximas,
    jurosCents: resultado.opcao12x ? resultado.jurosCents : 0,
    cartao12xCents: resultado.cartao12xCents,
    parcelasSelecionadas: opcao?.parcelas ?? null,
    comJuros: !!opcao?.comJuros,
    retencaoMaxima: resultado.retencaoMaxima,
  };
}

/**
 * Refaz o prefill com a retenção de outra empresa (admin trocou a empresa depois de simular). Mantém dívida,
 * à vista, PIX e a parcela escolhida; devolve null se a parcela escolhida deixou de existir (parcela mínima).
 * Sem mudança de retenção, devolve o próprio prefill.
 */
export function recalcularPrefill(prefill: SemJurosPrefill, retencaoMaxima: number): SemJurosPrefill | null {
  const alvo = normalizarRetencao(retencaoMaxima);
  if (Math.abs(normalizarRetencao(prefill.retencaoMaxima) - alvo) < 1e-9) return prefill;
  const resultado = calcularSemJuros({ dividaCents: prefill.dividaCents, aVistaCents: prefill.aVistaCents, pixCents: prefill.pixCents, retencaoMaxima: alvo });
  if (!resultado.valido || !resultado.elegivel) return null;
  if (prefill.parcelasSelecionadas === null) return resultado.cartaoCents === 0 ? montarPrefill(resultado, null) : null;
  const opcoes = resultado.opcao12x ? [...resultado.opcoes, resultado.opcao12x] : resultado.opcoes;
  const opcao = opcoes.find((o) => o.parcelas === prefill.parcelasSelecionadas && !!o.comJuros === prefill.comJuros) ?? null;
  return opcao ? montarPrefill(resultado, opcao) : null;
}
