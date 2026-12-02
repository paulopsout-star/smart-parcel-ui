-- Sem juros: escada de parcelas COM juros (3x/6x/9x/12x) — decisão do negócio, 02/12/2026
--
-- Regra (mesma de src/lib/sem-juros.ts):
--   desconto = (dívida − à vista) / dívida; ≥10% entra na modalidade.
--   faixa SEM juros (inalterada): ≥20% → 3x · ≥25% → 6x · ≥27% → 9x · ≥30% → 12x; entre 10% e 20% → 0.
--   Para cada degrau da tabela ACIMA da faixa sem juros existe a opção COM juros: o cliente completa o que falta
--   para o desconto mínimo daquele degrau. juros_Nx = round(pct_N × dívida) − desconto, com pct_3x = 20%,
--   pct_6x = 25%, pct_9x = 27%, pct_12x = 30%. Sempre sobre a dívida (mesmo com PIX); cartão em Nx = cartão + juros_Nx;
--   parcela mínima R$ 20,00. As parcelas sem juros da faixa continuam valendo.
--   Ex.: dívida 1.000, à vista 800 (20%) → 3x de 333,33 sem juros; 6x de 175,00 (+50); 9x de 118,89 (+70); 12x de 91,67 (+100).
--        15% → 3x +50 · 6x +100 · 9x +120 · 12x +150.
--   Antes (20261202120000) só existia a 12x com juros; a 12x continua idêntica.
--
-- O que muda aqui: sem_juros_regras() ganha juros_3x_cents, juros_6x_cents e juros_9x_cents (precisa de DROP: o tipo de
-- retorno muda); o gatilho aceita 3/6/9/12 parcelas quando a opção com juros correspondente existe e grava
-- metadata.sem_juros.opcoes_com_juros = [{parcelas, juros_cents, cartao_cents}, ...]. juros_12x_cents e cartao_12x_cents
-- continuam gravados (compatibilidade com as funções e cobranças anteriores). charges.amount continua sendo a dívida.
-- Preserva a retenção máxima por empresa (20261128211704).
-- Reversão: docs/rollback/20261202180000_sem_juros_escada_com_juros.down.sql (volta a 20261202120000, só 12x com juros).

-- ---------------------------------------------------------------------------
-- 1. Regras
-- ---------------------------------------------------------------------------
drop function if exists public.sem_juros_regras(integer, integer);
drop function if exists public.sem_juros_regras(integer, integer, numeric);

create function public.sem_juros_regras(p_divida_cents integer, p_a_vista_cents integer, p_retencao_maxima numeric)
returns table (
  elegivel              boolean,
  parcelas_maximas      integer,
  desconto_cents        integer,
  desconto_pct          numeric,
  desconto_retido_cents integer,
  total_cliente_cents   integer,
  abatimento_cents      integer,
  juros_12x_cents       integer,
  juros_3x_cents        integer,
  juros_6x_cents        integer,
  juros_9x_cents        integer
)
language plpgsql immutable
as $$
declare
  v_desconto integer;
  v_pct      numeric;
  v_retido   integer;
  -- retenção máxima da empresa (0.30 a 0.35 da dívida); fora do intervalo ou nula → 0.35
  v_ret      numeric := least(greatest(coalesce(p_retencao_maxima, 0.35), 0.30), 0.35);
begin
  if coalesce(p_divida_cents, 0) <= 0 or coalesce(p_a_vista_cents, 0) <= 0 or p_a_vista_cents > p_divida_cents then
    return query select false, 0, 0, 0::numeric, 0, 0, 0, 0, 0, 0, 0;
    return;
  end if;

  v_desconto := p_divida_cents - p_a_vista_cents;
  v_pct := v_desconto::numeric / p_divida_cents;

  -- faixa SEM juros (inalterada)
  parcelas_maximas := case
    when v_pct + 1e-9 >= 0.30 then 12
    when v_pct + 1e-9 >= 0.27 then 9
    when v_pct + 1e-9 >= 0.25 then 6
    when v_pct + 1e-9 >= 0.20 then 3
    else 0 end;

  -- piso da modalidade: 10%
  elegivel := v_pct + 1e-9 >= 0.10;

  -- até 30%: retém tudo; acima: retém no máximo a retenção da empresa (padrão 35% da dívida; MODO_LIMITE_RETIDO = 'sobre_a_divida')
  if v_pct <= 0.30 then
    v_retido := v_desconto;
  else
    v_retido := least(v_desconto, round(p_divida_cents * v_ret)::integer);
  end if;

  -- escada COM juros: só nos degraus acima da faixa sem juros; juros = o que falta para o desconto mínimo do degrau
  juros_3x_cents  := case when elegivel and parcelas_maximas < 3  then greatest(0, round(p_divida_cents * 0.20)::integer - v_desconto) else 0 end;
  juros_6x_cents  := case when elegivel and parcelas_maximas < 6  then greatest(0, round(p_divida_cents * 0.25)::integer - v_desconto) else 0 end;
  juros_9x_cents  := case when elegivel and parcelas_maximas < 9  then greatest(0, round(p_divida_cents * 0.27)::integer - v_desconto) else 0 end;
  juros_12x_cents := case when elegivel and parcelas_maximas < 12 then greatest(0, round(p_divida_cents * 0.30)::integer - v_desconto) else 0 end;

  desconto_cents        := v_desconto;
  desconto_pct          := v_pct;
  desconto_retido_cents := v_retido;
  total_cliente_cents   := p_a_vista_cents + v_retido;
  abatimento_cents      := p_divida_cents - total_cliente_cents;
  return next;
end;
$$;
grant execute on function public.sem_juros_regras(integer, integer, numeric) to anon, authenticated, service_role;

-- Atalho com a retenção padrão (0.35): mesma assinatura usada pelos testes e por quem não conhece a empresa
create function public.sem_juros_regras(p_divida_cents integer, p_a_vista_cents integer)
returns table (
  elegivel              boolean,
  parcelas_maximas      integer,
  desconto_cents        integer,
  desconto_pct          numeric,
  desconto_retido_cents integer,
  total_cliente_cents   integer,
  abatimento_cents      integer,
  juros_12x_cents       integer,
  juros_3x_cents        integer,
  juros_6x_cents        integer,
  juros_9x_cents        integer
)
language sql immutable
as $$
  select * from public.sem_juros_regras(p_divida_cents, p_a_vista_cents, 0.35::numeric)
$$;
grant execute on function public.sem_juros_regras(integer, integer) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. Gatilho (mesmo nome; muda a validação de parcelas e o metadata normalizado)
-- ---------------------------------------------------------------------------
create or replace function public.charges_definir_modalidade()
returns trigger
language plpgsql security definer set search_path = public
as $$
declare
  sj           jsonb;
  r            record;
  v_pix        integer;
  v_cartao     integer;
  v_cartao_12x integer;
  v_parcelas   integer;
  v_habilitado boolean;
  v_com_cartao boolean;
  v_retencao   numeric;
  v_opcoes     jsonb := '[]'::jsonb;   -- escada com juros: [{parcelas, juros_cents, cartao_cents}]
  v_n          integer;
  v_juros      integer;
  v_lista      text;
begin
  -- Fluxo atual: sem simulação sem juros → com_juros, sem nenhuma outra verificação.
  if tg_op = 'INSERT' and not (coalesce(new.metadata, '{}'::jsonb) ? 'sem_juros') then
    new.modalidade := 'com_juros';

    -- Simulação obrigatória: usuário habilitado, interruptor ligado e cobrança com cartão
    -- precisa trazer o carimbo da simulação (metadata.simulacao) mesmo quando cai no fluxo com juros.
    v_com_cartao := new.payment_method in ('cartao', 'cartao_pix');
    if v_com_cartao and public.sem_juros_ativo() then
      select p.sem_juros_habilitado into v_habilitado from public.profiles p where p.id = new.created_by;
      if coalesce(v_habilitado, false) and not (coalesce(new.metadata, '{}'::jsonb) ? 'simulacao') then
        raise exception 'Para este usuário a cobrança com cartão precisa começar pela simulação'
          using errcode = 'P0001', hint = 'sem_juros_simulacao_obrigatoria';
      end if;
    end if;
    return new;
  end if;

  if tg_op = 'UPDATE' then
    if new.modalidade is distinct from old.modalidade then
      raise exception 'A modalidade da cobrança não pode ser alterada' using errcode = 'P0001';
    end if;
    return new;
  end if;

  -- INSERT com metadata.sem_juros: só vale com interruptor ligado e usuário habilitado
  if not public.sem_juros_ativo() then
    raise exception 'Modalidade sem juros desativada' using errcode = 'P0001', hint = 'sem_juros_desativado';
  end if;
  select p.sem_juros_habilitado into v_habilitado from public.profiles p where p.id = new.created_by;
  if not coalesce(v_habilitado, false) then
    raise exception 'Usuário não habilitado para a modalidade sem juros' using errcode = 'P0001', hint = 'sem_juros_nao_habilitado';
  end if;

  -- Retenção máxima da empresa da cobrança (20261128211704); sem empresa → 0.35
  select c.sem_juros_retencao_maxima into v_retencao from public.companies c where c.id = new.company_id;

  sj := new.metadata -> 'sem_juros';
  select * into r from public.sem_juros_regras((sj->>'divida_cents')::integer, (sj->>'a_vista_cents')::integer, coalesce(v_retencao, 0.35));
  if not r.elegivel then
    raise exception 'Desconto do credor abaixo de 10%%: a cobrança deve seguir o fluxo com juros' using errcode = 'P0001', hint = 'sem_juros_nao_elegivel';
  end if;

  v_pix    := coalesce((sj->>'pix_cents')::integer, 0);
  v_cartao := r.total_cliente_cents - v_pix;
  if v_pix < 0 or v_cartao < 0 then
    raise exception 'PIX maior que o total do cliente' using errcode = 'P0001';
  end if;

  -- Valores da cobrança têm que ser os da regra, não os informados pela tela (os juros NÃO entram em amount)
  if new.amount <> r.total_cliente_cents then
    raise exception 'Valor da cobrança (%) difere do total sem juros calculado (%)', new.amount, r.total_cliente_cents using errcode = 'P0001', hint = 'sem_juros_valor_divergente';
  end if;
  if new.payment_method = 'cartao_pix' and (coalesce(new.pix_amount, -1) <> v_pix or coalesce(new.card_amount, -1) <> v_cartao) then
    raise exception 'PIX/cartão da cobrança diferem da simulação sem juros' using errcode = 'P0001', hint = 'sem_juros_split_divergente';
  end if;
  if new.payment_method = 'cartao' and v_pix <> 0 then
    raise exception 'Simulação com PIX exige pagamento combinado' using errcode = 'P0001';
  end if;

  -- Escada com juros: cada degrau acima da faixa com juros > 0 e parcela ≥ R$ 20,00 vira uma opção
  v_cartao_12x := 0;
  if v_cartao > 0 then
    foreach v_n in array array[3, 6, 9, 12] loop
      v_juros := case v_n when 3 then r.juros_3x_cents when 6 then r.juros_6x_cents when 9 then r.juros_9x_cents else r.juros_12x_cents end;
      if v_juros > 0 and v_n > r.parcelas_maximas and ((v_cartao + v_juros) / v_n) >= 2000 then
        v_opcoes := v_opcoes || jsonb_build_object('parcelas', v_n, 'juros_cents', v_juros, 'cartao_cents', v_cartao + v_juros);
        if v_n = 12 then v_cartao_12x := v_cartao + v_juros; end if;
      end if;
    end loop;
  end if;

  -- Parcelas: dentro da faixa sem juros (mínimo R$ 20,00) OU um degrau com juros existente
  v_parcelas := coalesce(new.installments, 1);
  if v_cartao > 0 then
    if v_opcoes @> jsonb_build_array(jsonb_build_object('parcelas', v_parcelas)) then
      null; -- parcela com juros válida
    elsif v_parcelas < 1 or v_parcelas > r.parcelas_maximas then
      select string_agg((o->>'parcelas') || 'x', ', ' order by (o->>'parcelas')::integer) into v_lista from jsonb_array_elements(v_opcoes) o;
      raise exception 'Parcelas (%) fora da faixa sem juros (máximo %x sem juros%)', v_parcelas, r.parcelas_maximas,
        case when v_lista is not null then '; com juros: ' || v_lista else '' end using errcode = 'P0001', hint = 'sem_juros_parcelas';
    elsif v_parcelas > 1 and (v_cartao / v_parcelas) < 2000 then
      raise exception 'Parcela abaixo de R$ 20,00' using errcode = 'P0001', hint = 'sem_juros_parcela_minima';
    end if;
  end if;

  -- Normaliza o que a tela gravou com o cálculo do servidor (fonte da verdade)
  new.metadata := jsonb_set(new.metadata, '{sem_juros}', sj || jsonb_build_object(
    'desconto_cents',        r.desconto_cents,
    'desconto_pct',          round(r.desconto_pct, 6),
    'desconto_retido_cents', r.desconto_retido_cents,
    'total_cliente_cents',   r.total_cliente_cents,
    'abatimento_cents',      r.abatimento_cents,
    'cartao_cents',          v_cartao,
    'parcelas_maximas',      r.parcelas_maximas,
    'retencao_maxima',       coalesce(v_retencao, 0.35),
    'opcoes_com_juros',      v_opcoes,
    'juros_12x_cents',       case when v_cartao_12x > 0 then r.juros_12x_cents else 0 end,
    'cartao_12x_cents',      v_cartao_12x,
    'validado_em',           to_jsonb(now())
  ));
  new.modalidade     := 'sem_juros';
  new.fee_percentage := 0;   -- sem taxa de PIX nesta modalidade
  new.fee_amount     := 0;
  return new;
end;
$$;

-- O gatilho trg_charges_definir_modalidade já aponta para esta função (create or replace mantém o vínculo).
