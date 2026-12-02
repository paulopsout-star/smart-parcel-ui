-- Sem juros por empresa (aplicada em produção em 28/11/2026 via MCP; este arquivo é a cópia fiel das
-- statements registradas em supabase_migrations.schema_migrations, trazida ao repositório em 02/12/2026).
--
--   companies.sem_juros_credencial     → perfil de credencial Quita+ (secrets QUITAPLUS_SEMJUROS_<PERFIL>_*); null = padrão
--   companies.sem_juros_retencao_maxima → teto do desconto retido acima de 30% (fração da dívida): 0.35 padrão, 0.30 = sem margem
--   sem_juros_regras(int, int, numeric) → regra com a retenção da empresa; a assinatura (int, int) vira atalho com 0.35
--   charges_definir_modalidade()        → lê a retenção da empresa da cobrança e grava metadata.sem_juros.retencao_maxima
--   empresa 'MIDWAY USER' (perfil MIDWAY, retenção 0.30)

alter table public.companies
  add column if not exists sem_juros_credencial text
    check (sem_juros_credencial is null or sem_juros_credencial ~ '^[A-Z0-9_]{1,30}$');

alter table public.companies
  add column if not exists sem_juros_retencao_maxima numeric(5,4) not null default 0.35
    check (sem_juros_retencao_maxima between 0.30 and 0.35);

comment on column public.companies.sem_juros_credencial is
  'Perfil de credencial Quita+ sem juros (secrets QUITAPLUS_SEMJUROS_<PERFIL>_*). null = credencial padrão.';
comment on column public.companies.sem_juros_retencao_maxima is
  'Desconto máximo retido pela operação acima de 30% de desconto (fração da dívida). 0.35 = padrão; 0.30 = sem margem.';

create or replace function public.sem_juros_regras(p_divida_cents integer, p_a_vista_cents integer, p_retencao_maxima numeric)
returns table (
  elegivel              boolean,
  parcelas_maximas      integer,
  desconto_cents        integer,
  desconto_pct          numeric,
  desconto_retido_cents integer,
  total_cliente_cents   integer,
  abatimento_cents      integer
)
language plpgsql immutable
as $$
declare
  v_desconto integer;
  v_pct      numeric;
  v_retido   integer;
  v_ret      numeric := least(greatest(coalesce(p_retencao_maxima, 0.35), 0.30), 0.35);
begin
  if coalesce(p_divida_cents, 0) <= 0 or coalesce(p_a_vista_cents, 0) <= 0 or p_a_vista_cents > p_divida_cents then
    return query select false, 0, 0, 0::numeric, 0, 0, 0;
    return;
  end if;

  v_desconto := p_divida_cents - p_a_vista_cents;
  v_pct := v_desconto::numeric / p_divida_cents;

  parcelas_maximas := case
    when v_pct + 1e-9 >= 0.30 then 12
    when v_pct + 1e-9 >= 0.27 then 9
    when v_pct + 1e-9 >= 0.25 then 6
    when v_pct + 1e-9 >= 0.20 then 3
    else 0 end;

  if v_pct <= 0.30 then
    v_retido := v_desconto;
  else
    v_retido := least(v_desconto, round(p_divida_cents * v_ret)::integer);
  end if;

  elegivel              := parcelas_maximas > 0;
  desconto_cents        := v_desconto;
  desconto_pct          := v_pct;
  desconto_retido_cents := v_retido;
  total_cliente_cents   := p_a_vista_cents + v_retido;
  abatimento_cents      := p_divida_cents - total_cliente_cents;
  return next;
end;
$$;
grant execute on function public.sem_juros_regras(integer, integer, numeric) to anon, authenticated, service_role;

create or replace function public.sem_juros_regras(p_divida_cents integer, p_a_vista_cents integer)
returns table (
  elegivel              boolean,
  parcelas_maximas      integer,
  desconto_cents        integer,
  desconto_pct          numeric,
  desconto_retido_cents integer,
  total_cliente_cents   integer,
  abatimento_cents      integer
)
language sql immutable
as $$
  select * from public.sem_juros_regras(p_divida_cents, p_a_vista_cents, 0.35::numeric)
$$;
grant execute on function public.sem_juros_regras(integer, integer) to anon, authenticated, service_role;

create or replace function public.charges_definir_modalidade()
returns trigger
language plpgsql security definer set search_path = public
as $$
declare
  sj          jsonb;
  r           record;
  v_pix       integer;
  v_cartao    integer;
  v_parcelas  integer;
  v_habilitado boolean;
  v_com_cartao boolean;
  v_retencao  numeric;
begin
  if tg_op = 'INSERT' and not (coalesce(new.metadata, '{}'::jsonb) ? 'sem_juros') then
    new.modalidade := 'com_juros';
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

  if not public.sem_juros_ativo() then
    raise exception 'Modalidade sem juros desativada' using errcode = 'P0001', hint = 'sem_juros_desativado';
  end if;
  select p.sem_juros_habilitado into v_habilitado from public.profiles p where p.id = new.created_by;
  if not coalesce(v_habilitado, false) then
    raise exception 'Usuário não habilitado para a modalidade sem juros' using errcode = 'P0001', hint = 'sem_juros_nao_habilitado';
  end if;

  select c.sem_juros_retencao_maxima into v_retencao from public.companies c where c.id = new.company_id;

  sj := new.metadata -> 'sem_juros';
  select * into r from public.sem_juros_regras((sj->>'divida_cents')::integer, (sj->>'a_vista_cents')::integer, coalesce(v_retencao, 0.35));
  if not r.elegivel then
    raise exception 'Desconto do credor abaixo de 20%%: a cobrança deve seguir o fluxo com juros' using errcode = 'P0001', hint = 'sem_juros_nao_elegivel';
  end if;

  v_pix    := coalesce((sj->>'pix_cents')::integer, 0);
  v_cartao := r.total_cliente_cents - v_pix;
  if v_pix < 0 or v_cartao < 0 then
    raise exception 'PIX maior que o total do cliente' using errcode = 'P0001';
  end if;

  if new.amount <> r.total_cliente_cents then
    raise exception 'Valor da cobrança (%) difere do total sem juros calculado (%)', new.amount, r.total_cliente_cents using errcode = 'P0001', hint = 'sem_juros_valor_divergente';
  end if;
  if new.payment_method = 'cartao_pix' and (coalesce(new.pix_amount, -1) <> v_pix or coalesce(new.card_amount, -1) <> v_cartao) then
    raise exception 'PIX/cartão da cobrança diferem da simulação sem juros' using errcode = 'P0001', hint = 'sem_juros_split_divergente';
  end if;
  if new.payment_method = 'cartao' and v_pix <> 0 then
    raise exception 'Simulação com PIX exige pagamento combinado' using errcode = 'P0001';
  end if;

  v_parcelas := coalesce(new.installments, 1);
  if v_cartao > 0 then
    if v_parcelas < 1 or v_parcelas > r.parcelas_maximas then
      raise exception 'Parcelas (%) fora da faixa sem juros (máximo %)', v_parcelas, r.parcelas_maximas using errcode = 'P0001', hint = 'sem_juros_parcelas';
    end if;
    if v_parcelas > 1 and (v_cartao / v_parcelas) < 2000 then
      raise exception 'Parcela abaixo de R$ 20,00' using errcode = 'P0001', hint = 'sem_juros_parcela_minima';
    end if;
  end if;

  new.metadata := jsonb_set(new.metadata, '{sem_juros}', sj || jsonb_build_object(
    'desconto_cents',        r.desconto_cents,
    'desconto_pct',          round(r.desconto_pct, 6),
    'desconto_retido_cents', r.desconto_retido_cents,
    'total_cliente_cents',   r.total_cliente_cents,
    'abatimento_cents',      r.abatimento_cents,
    'cartao_cents',          v_cartao,
    'parcelas_maximas',      r.parcelas_maximas,
    'retencao_maxima',       coalesce(v_retencao, 0.35),
    'validado_em',           to_jsonb(now())
  ));
  new.modalidade     := 'sem_juros';
  new.fee_percentage := 0;
  new.fee_amount     := 0;
  return new;
end;
$$;

insert into public.companies (name, document, is_active, sem_juros_credencial, sem_juros_retencao_maxima)
select 'MIDWAY USER', '', true, 'MIDWAY', 0.30
where not exists (select 1 from public.companies where name = 'MIDWAY USER');
