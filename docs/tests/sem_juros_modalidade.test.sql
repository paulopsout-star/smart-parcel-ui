\pset format unaligned
\pset tuples_only on
-- Dados de apoio
insert into public.user_roles values ('11111111-1111-1111-1111-111111111111','admin'), ('22222222-2222-2222-2222-222222222222','operador'), ('33333333-3333-3333-3333-333333333333','operador');
insert into public.profiles (id, full_name) values ('11111111-1111-1111-1111-111111111111','Admin'), ('22222222-2222-2222-2222-222222222222','Operador habilitado'), ('33333333-3333-3333-3333-333333333333','Operador comum');

-- 1. Regras SQL x TS (valores esperados do TypeScript: elegivel, parcelas_maximas, desconto_retido, total_cliente, abatimento, juros_12x, juros_3x, juros_6x, juros_9x)
--    escada com juros (02/12/2026): juros_Nx = round(pct_N × dívida) − desconto só nos degraus acima da faixa (20/25/27/30%).
--    piso 10% (dez/2026): 81000 (19%) e 90000 (10%) agora elegíveis só com 12x com juros; 91000 (9%) fora.
select 'T01 caso ' || d || '/' || a || ' ' || case when concat_ws(',', r.elegivel, r.parcelas_maximas, r.desconto_retido_cents, r.total_cliente_cents, r.abatimento_cents, r.juros_12x_cents, r.juros_3x_cents, r.juros_6x_cents, r.juros_9x_cents) = esperado then 'OK' else 'FALHOU ' || concat_ws(',', r.elegivel, r.parcelas_maximas, r.desconto_retido_cents, r.total_cliente_cents, r.abatimento_cents, r.juros_12x_cents, r.juros_3x_cents, r.juros_6x_cents, r.juros_9x_cents) end
from (values
  (100000,80000,'t,3,20000,100000,0,10000,0,5000,7000'),
  (100000,75000,'t,6,25000,100000,0,5000,0,0,2000'),
  (100000,73000,'t,9,27000,100000,0,3000,0,0,0'),
  (100000,70000,'t,12,30000,100000,0,0,0,0,0'),
  (100000,65000,'t,12,35000,100000,0,0,0,0,0'),
  (100000,60000,'t,12,35000,95000,5000,0,0,0,0'),
  (100000,81000,'t,0,19000,100000,0,11000,1000,6000,8000'),
  (100000,90000,'t,0,10000,100000,0,20000,10000,15000,17000'),
  (100000,91000,'f,0,9000,100000,0,0,0,0,0'),
  (333333,233333,'t,12,100000,333333,0,0,0,0,0'),
  (333333,266667,'t,0,66666,333333,0,33334,1,16667,23334')
) v(d,a,esperado), lateral public.sem_juros_regras(v.d, v.a) r;

-- 2. Interruptor desligado: cobrança comum passa, com_juros
insert into public.charges (created_by, amount, payment_method, installments) values ('33333333-3333-3333-3333-333333333333', 10000, 'cartao', 3) returning 'T02 com_juros ' || case when modalidade='com_juros' then 'OK' else 'FALHOU' end;

-- 3. Interruptor desligado: cobrança sem juros é recusada
do $$ begin
  insert into public.charges (created_by, amount, payment_method, installments, metadata) values ('22222222-2222-2222-2222-222222222222', 100000, 'cartao', 3, '{"sem_juros":{"divida_cents":100000,"a_vista_cents":80000,"pix_cents":0}}');
  raise notice 'T03 FALHOU: aceitou com interruptor desligado';
exception when others then raise notice 'T03 OK: %', sqlerrm; end $$;

-- liga o interruptor (como service role: auth.uid() nulo)
update public.app_settings set value='true'::jsonb where key='sem_juros_ativo';
select 'T04 ativo ' || case when public.sem_juros_ativo() then 'OK' else 'FALHOU' end;

-- 4. Usuário não habilitado é recusado
do $$ begin
  insert into public.charges (created_by, amount, payment_method, installments, metadata) values ('33333333-3333-3333-3333-333333333333', 100000, 'cartao', 3, '{"sem_juros":{"divida_cents":100000,"a_vista_cents":80000,"pix_cents":0}}');
  raise notice 'T05 FALHOU: aceitou usuário não habilitado';
exception when others then raise notice 'T05 OK: %', sqlerrm; end $$;

-- habilita o operador 2 (service role)
update public.profiles set sem_juros_habilitado = true where id='22222222-2222-2222-2222-222222222222';

-- 5. Habilitado, válido: 3x em R$ 1.000 → sem_juros, fee 0, metadata normalizado
insert into public.charges (created_by, amount, payment_method, installments, fee_percentage, metadata) values ('22222222-2222-2222-2222-222222222222', 100000, 'cartao', 3, 1.5, '{"sem_juros":{"divida_cents":100000,"a_vista_cents":80000,"pix_cents":0,"parcelas_maximas":99}}')
returning 'T06 valido ' || case when modalidade='sem_juros' and fee_percentage=0 and (metadata->'sem_juros'->>'parcelas_maximas')='3' and (metadata->'sem_juros'->>'cartao_cents')='100000' then 'OK' else 'FALHOU ' || modalidade || ' ' || metadata::text end;

-- 6. Parcelas acima da faixa (4x com 20%)
do $$ begin
  insert into public.charges (created_by, amount, payment_method, installments, metadata) values ('22222222-2222-2222-2222-222222222222', 100000, 'cartao', 4, '{"sem_juros":{"divida_cents":100000,"a_vista_cents":80000,"pix_cents":0}}');
  raise notice 'T07 FALHOU: aceitou 4x';
exception when others then raise notice 'T07 OK: %', sqlerrm; end $$;

-- 7. Valor divergente da regra (tela mandou 95000 em vez de 100000)
do $$ begin
  insert into public.charges (created_by, amount, payment_method, installments, metadata) values ('22222222-2222-2222-2222-222222222222', 95000, 'cartao', 3, '{"sem_juros":{"divida_cents":100000,"a_vista_cents":80000,"pix_cents":0}}');
  raise notice 'T08 FALHOU: aceitou valor divergente';
exception when others then raise notice 'T08 OK: %', sqlerrm; end $$;

-- 8. Parcela mínima: R$ 100 em 6x (25%) → parcela 16,67 < 20
do $$ begin
  insert into public.charges (created_by, amount, payment_method, installments, metadata) values ('22222222-2222-2222-2222-222222222222', 10000, 'cartao', 6, '{"sem_juros":{"divida_cents":10000,"a_vista_cents":7500,"pix_cents":0}}');
  raise notice 'T09 FALHOU: aceitou parcela < 20';
exception when others then raise notice 'T09 OK: %', sqlerrm; end $$;

-- 9. Combinado válido: dívida 1000, à vista 600 (40%) → total 950, pix 150, cartão 800 em 12x (66,67 ≥ 20)
insert into public.charges (created_by, amount, payment_method, installments, pix_amount, card_amount, metadata) values ('22222222-2222-2222-2222-222222222222', 95000, 'cartao_pix', 12, 15000, 80000, '{"sem_juros":{"divida_cents":100000,"a_vista_cents":60000,"pix_cents":15000}}')
returning 'T10 combinado ' || case when modalidade='sem_juros' and (metadata->'sem_juros'->>'abatimento_cents')='5000' then 'OK' else 'FALHOU' end;

-- 10. Combinado com split divergente
do $$ begin
  insert into public.charges (created_by, amount, payment_method, installments, pix_amount, card_amount, metadata) values ('22222222-2222-2222-2222-222222222222', 95000, 'cartao_pix', 12, 10000, 85000, '{"sem_juros":{"divida_cents":100000,"a_vista_cents":60000,"pix_cents":15000}}');
  raise notice 'T11 FALHOU: aceitou split divergente';
exception when others then raise notice 'T11 OK: %', sqlerrm; end $$;

-- 11. Desconto < 10% com metadata sem_juros → recusado
do $$ begin
  insert into public.charges (created_by, amount, payment_method, installments, metadata) values ('22222222-2222-2222-2222-222222222222', 100000, 'cartao', 12, '{"sem_juros":{"divida_cents":100000,"a_vista_cents":91000,"pix_cents":0}}');
  raise notice 'T12 FALHOU: aceitou < 10%%';
exception when others then raise notice 'T12 OK: %', sqlerrm; end $$;

-- 11b. 12x com juros: 20% (1.000/800) em 12x → aceito; juros 10000, cartão 12x 110000, amount continua 100000
insert into public.charges (created_by, amount, payment_method, installments, metadata) values ('22222222-2222-2222-2222-222222222222', 100000, 'cartao', 12, '{"sem_juros":{"divida_cents":100000,"a_vista_cents":80000,"pix_cents":0,"juros_12x_cents":1}}')
returning 'T22 12x com juros ' || case when modalidade='sem_juros' and amount=100000 and (metadata->'sem_juros'->>'juros_12x_cents')='10000' and (metadata->'sem_juros'->>'cartao_12x_cents')='110000' and (metadata->'sem_juros'->>'parcelas_maximas')='3' then 'OK' else 'FALHOU ' || metadata::text end;

-- 11c. 15% (1.000/850): sem faixa sem juros; escada completa 3x +50 · 6x +100 · 9x +120 · 12x +150
insert into public.charges (created_by, amount, payment_method, installments, metadata) values ('22222222-2222-2222-2222-222222222222', 100000, 'cartao', 12, '{"sem_juros":{"divida_cents":100000,"a_vista_cents":85000,"pix_cents":0}}')
returning 'T23 15%% escada ' || case when modalidade='sem_juros' and (metadata->'sem_juros'->>'parcelas_maximas')='0' and (metadata->'sem_juros'->>'cartao_12x_cents')='115000' and metadata->'sem_juros'->'opcoes_com_juros' = '[{"parcelas":3,"juros_cents":5000,"cartao_cents":105000},{"parcelas":6,"juros_cents":10000,"cartao_cents":110000},{"parcelas":9,"juros_cents":12000,"cartao_cents":112000},{"parcelas":12,"juros_cents":15000,"cartao_cents":115000}]'::jsonb then 'OK' else 'FALHOU ' || metadata::text end;

-- 11d. 15% em 3x → aceito COM juros (degrau 20%: +50 → cartão 105000)
insert into public.charges (created_by, amount, payment_method, installments, metadata) values ('22222222-2222-2222-2222-222222222222', 100000, 'cartao', 3, '{"sem_juros":{"divida_cents":100000,"a_vista_cents":85000,"pix_cents":0}}')
returning 'T24 15%% 3x com juros ' || case when modalidade='sem_juros' and amount=100000 and metadata->'sem_juros'->'opcoes_com_juros' @> '[{"parcelas":3,"juros_cents":5000,"cartao_cents":105000}]'::jsonb then 'OK' else 'FALHOU ' || metadata::text end;

-- 11e. 20% em 6x → aceito COM juros (degrau 25%: +50 → 105000); 9x +70 → 107000; 3x segue sem juros (T06); 4x recusado (T07)
insert into public.charges (created_by, amount, payment_method, installments, metadata) values ('22222222-2222-2222-2222-222222222222', 100000, 'cartao', 6, '{"sem_juros":{"divida_cents":100000,"a_vista_cents":80000,"pix_cents":0}}')
returning 'T25 20%% 6x com juros ' || case when modalidade='sem_juros' and metadata->'sem_juros'->'opcoes_com_juros' = '[{"parcelas":6,"juros_cents":5000,"cartao_cents":105000},{"parcelas":9,"juros_cents":7000,"cartao_cents":107000},{"parcelas":12,"juros_cents":10000,"cartao_cents":110000}]'::jsonb then 'OK' else 'FALHOU ' || metadata::text end;

-- 11e2. 25% em 9x → aceito COM juros (degrau 27%: +20 → 102000); 6x da faixa não aparece como com juros
insert into public.charges (created_by, amount, payment_method, installments, metadata) values ('22222222-2222-2222-2222-222222222222', 100000, 'cartao', 9, '{"sem_juros":{"divida_cents":100000,"a_vista_cents":75000,"pix_cents":0}}')
returning 'T25b 25%% 9x com juros ' || case when modalidade='sem_juros' and metadata->'sem_juros'->'opcoes_com_juros' = '[{"parcelas":9,"juros_cents":2000,"cartao_cents":102000},{"parcelas":12,"juros_cents":5000,"cartao_cents":105000}]'::jsonb then 'OK' else 'FALHOU ' || metadata::text end;

-- 11e3. 20% em 6x com parcela < 20: dívida 100, à vista 80 → (100+5)/6 = 17,50 → recusado (mensagem lista só 9x? não: 9x 107/9 = 11,89 e 12x 9,17 também caem)
do $$ begin
  insert into public.charges (created_by, amount, payment_method, installments, metadata) values ('22222222-2222-2222-2222-222222222222', 10000, 'cartao', 6, '{"sem_juros":{"divida_cents":10000,"a_vista_cents":8000,"pix_cents":0}}');
  raise notice 'T25c FALHOU: aceitou 6x com parcela < 20';
exception when others then raise notice 'T25c OK: %', sqlerrm; end $$;

-- 11e4. 20% em 6x combinado com PIX 300: juros sobre a dívida (+50) → cartão 750 em 6x de 125
insert into public.charges (created_by, amount, payment_method, installments, pix_amount, card_amount, metadata) values ('22222222-2222-2222-2222-222222222222', 100000, 'cartao_pix', 6, 30000, 70000, '{"sem_juros":{"divida_cents":100000,"a_vista_cents":80000,"pix_cents":30000}}')
returning 'T25d combinado 6x ' || case when modalidade='sem_juros' and (metadata->'sem_juros'->>'cartao_cents')='70000' and metadata->'sem_juros'->'opcoes_com_juros' @> '[{"parcelas":6,"juros_cents":5000,"cartao_cents":75000}]'::jsonb then 'OK' else 'FALHOU ' || metadata::text end;

-- 11f. 12x com juros com parcela < 20: dívida 200, à vista 160 (20%) → 220/12 = 18,33 → recusado
do $$ begin
  insert into public.charges (created_by, amount, payment_method, installments, metadata) values ('22222222-2222-2222-2222-222222222222', 20000, 'cartao', 12, '{"sem_juros":{"divida_cents":20000,"a_vista_cents":16000,"pix_cents":0}}');
  raise notice 'T26 FALHOU: aceitou parcela 12x < 20';
exception when others then raise notice 'T26 OK: %', sqlerrm; end $$;

-- 11g. Combinado 20% com PIX 300: cartão 700, juros sobre a dívida (100) → 12x de 80000; split confere
insert into public.charges (created_by, amount, payment_method, installments, pix_amount, card_amount, metadata) values ('22222222-2222-2222-2222-222222222222', 100000, 'cartao_pix', 12, 30000, 70000, '{"sem_juros":{"divida_cents":100000,"a_vista_cents":80000,"pix_cents":30000}}')
returning 'T27 combinado 12x ' || case when modalidade='sem_juros' and (metadata->'sem_juros'->>'cartao_cents')='70000' and (metadata->'sem_juros'->>'cartao_12x_cents')='80000' then 'OK' else 'FALHOU ' || metadata::text end;

-- 11h. 30% em 12x: faixa já é 12x sem juros → juros 0, cartao_12x 0
insert into public.charges (created_by, amount, payment_method, installments, metadata) values ('22222222-2222-2222-2222-222222222222', 100000, 'cartao', 12, '{"sem_juros":{"divida_cents":100000,"a_vista_cents":70000,"pix_cents":0}}')
returning 'T28 30%% sem juros ' || case when (metadata->'sem_juros'->>'juros_12x_cents')='0' and (metadata->'sem_juros'->>'cartao_12x_cents')='0' and metadata->'sem_juros'->'opcoes_com_juros' = '[]'::jsonb then 'OK' else 'FALHOU ' || metadata::text end;

-- 12. Simulação obrigatória: habilitado, interruptor ligado, cartão, sem carimbo → recusado
do $$ begin
  insert into public.charges (created_by, amount, payment_method, installments) values ('22222222-2222-2222-2222-222222222222', 10000, 'cartao', 1);
  raise notice 'T13 FALHOU: aceitou sem simulação';
exception when others then raise notice 'T13 OK: %', sqlerrm; end $$;
-- com carimbo de simulação (caminho com juros) passa
insert into public.charges (created_by, amount, payment_method, installments, metadata) values ('22222222-2222-2222-2222-222222222222', 10000, 'cartao', 1, '{"simulacao":{"divida_cents":10000,"a_vista_cents":9000}}') returning 'T14 carimbo ' || case when modalidade='com_juros' then 'OK' else 'FALHOU' end;
-- PIX puro do habilitado passa sem simulação
insert into public.charges (created_by, amount, payment_method, installments) values ('22222222-2222-2222-2222-222222222222', 10000, 'pix', 1) returning 'T15 pix puro ' || case when modalidade='com_juros' then 'OK' else 'FALHOU' end;
-- usuário comum segue sem simulação
insert into public.charges (created_by, amount, payment_method, installments) values ('33333333-3333-3333-3333-333333333333', 10000, 'cartao', 1) returning 'T16 comum ' || case when modalidade='com_juros' then 'OK' else 'FALHOU' end;

-- 13. Modalidade imutável
do $$ begin
  update public.charges set modalidade='sem_juros' where modalidade='com_juros' and created_by='33333333-3333-3333-3333-333333333333';
  raise notice 'T17 FALHOU: alterou modalidade';
exception when others then raise notice 'T17 OK: %', sqlerrm; end $$;

-- 14. Proteção do parâmetro: operador comum tentando se habilitar
set role authenticated;
select set_config('request.jwt.claim.sub', '33333333-3333-3333-3333-333333333333', true);
do $$ begin
  update public.profiles set sem_juros_habilitado = true where id='33333333-3333-3333-3333-333333333333';
  raise notice 'T18 FALHOU: operador se habilitou';
exception when others then raise notice 'T18 OK: %', sqlerrm; end $$;
reset role;
-- admin pode
set role authenticated;
select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', true);
update public.profiles set sem_juros_habilitado = true where id='33333333-3333-3333-3333-333333333333' returning 'T19 admin habilita OK';
-- função do front para o operador 3 agora habilitado
select set_config('request.jwt.claim.sub', '33333333-3333-3333-3333-333333333333', true);
select 'T20 sem_juros_habilitado() ' || case when public.sem_juros_habilitado() then 'OK' else 'FALHOU' end;
-- app_settings: operador não altera (RLS) — update silencioso afeta 0 linhas
update public.app_settings set value='false'::jsonb where key='sem_juros_ativo';
select 'T21 rls app_settings ' || case when public.sem_juros_ativo() then 'OK (operador não desligou)' else 'FALHOU' end;
reset role;
\pset format unaligned
\pset tuples_only on
-- T03 refeito: interruptor desligado recusa sem juros (mensagem)
update public.app_settings set value='false'::jsonb where key='sem_juros_ativo';
do $$ begin
  insert into public.charges (created_by, amount, payment_method, installments, metadata) values ('22222222-2222-2222-2222-222222222222', 100000, 'cartao', 3, '{"sem_juros":{"divida_cents":100000,"a_vista_cents":80000,"pix_cents":0}}');
  raise notice 'T03 FALHOU: aceitou com interruptor desligado';
exception when others then raise notice 'T03 OK: %', sqlerrm; end $$;
update public.app_settings set value='true'::jsonb where key='sem_juros_ativo';

-- Grants como em produção (baseline) para exercitar o gatilho e não a falta de privilégio
grant all on table public.profiles, public.charges, public.user_roles to authenticated;

-- T18 refeito: operador comum (auth.uid = 3) tenta se habilitar; bypass de RLS como postgres para testar SÓ o gatilho
select set_config('request.jwt.claim.sub', '33333333-3333-3333-3333-333333333333', false);
do $$ begin
  update public.profiles set sem_juros_habilitado = true where id='33333333-3333-3333-3333-333333333333';
  raise notice 'T18 FALHOU: operador se habilitou';
exception when others then raise notice 'T18 OK: %', sqlerrm; end $$;
-- operador altera OUTRO campo do próprio perfil: gatilho não interfere
update public.profiles set full_name='Operador comum 2' where id='33333333-3333-3333-3333-333333333333' returning 'T18b outro campo OK';

-- T19: admin (auth.uid = 1) habilita o operador 3
select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);
update public.profiles set sem_juros_habilitado = true where id='33333333-3333-3333-3333-333333333333' returning 'T19 admin habilita OK';

-- T20: função do front para o operador 3
select set_config('request.jwt.claim.sub', '33333333-3333-3333-3333-333333333333', false);
select 'T20 sem_juros_habilitado() ' || case when public.sem_juros_habilitado() then 'OK' else 'FALHOU' end;
-- e para o admin, que não está habilitado
select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);
select 'T20b admin nao habilitado ' || case when not public.sem_juros_habilitado() then 'OK' else 'FALHOU' end;
-- interruptor desligado → função do front devolve false mesmo habilitado
select set_config('request.jwt.claim.sub', '33333333-3333-3333-3333-333333333333', false);
update public.app_settings set value='false'::jsonb where key='sem_juros_ativo';
select 'T20c interruptor desligado ' || case when not public.sem_juros_habilitado() then 'OK' else 'FALHOU' end;

-- 29. Retenção por empresa (20261128211704): empresa com 0.30 → acima de 30% retém só 30% da dívida
reset role;
update public.app_settings set value='true'::jsonb where key='sem_juros_ativo';
insert into public.companies (id, name, sem_juros_retencao_maxima) values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'Empresa 30', 0.30);
select 'T29 regras 0.30 ' || case when concat_ws(',', r.elegivel, r.parcelas_maximas, r.desconto_retido_cents, r.total_cliente_cents, r.abatimento_cents, r.juros_12x_cents, r.juros_3x_cents, r.juros_6x_cents, r.juros_9x_cents) = 't,12,30000,90000,10000,0,0,0,0' then 'OK' else 'FALHOU ' || concat_ws(',', r.elegivel, r.parcelas_maximas, r.desconto_retido_cents, r.total_cliente_cents, r.abatimento_cents, r.juros_12x_cents, r.juros_3x_cents, r.juros_6x_cents, r.juros_9x_cents) end
from public.sem_juros_regras(100000, 60000, 0.30) r;
insert into public.charges (created_by, company_id, amount, payment_method, installments, metadata) values ('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 90000, 'cartao', 12, '{"sem_juros":{"divida_cents":100000,"a_vista_cents":60000,"pix_cents":0}}')
returning 'T29 empresa 0.30 ' || case when modalidade='sem_juros' and (metadata->'sem_juros'->>'retencao_maxima')::numeric=0.30 and (metadata->'sem_juros'->>'abatimento_cents')='10000' and (metadata->'sem_juros'->>'cartao_cents')='90000' then 'OK' else 'FALHOU ' || metadata::text end;

-- 30. Mesma cobrança com o valor da retenção padrão (0.35 → total 95000) é recusada para a empresa 0.30
do $$ begin
  insert into public.charges (created_by, company_id, amount, payment_method, installments, metadata) values ('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 95000, 'cartao', 12, '{"sem_juros":{"divida_cents":100000,"a_vista_cents":60000,"pix_cents":0}}');
  raise notice 'T30 FALHOU: aceitou total com retenção 0.35 na empresa 0.30';
exception when others then raise notice 'T30 OK: %', sqlerrm; end $$;

-- 31. Sem empresa (company_id nulo) → retenção padrão 0.35 gravada no metadata
insert into public.charges (created_by, amount, payment_method, installments, metadata) values ('22222222-2222-2222-2222-222222222222', 95000, 'cartao', 12, '{"sem_juros":{"divida_cents":100000,"a_vista_cents":60000,"pix_cents":0}}')
returning 'T31 retencao padrao ' || case when (metadata->'sem_juros'->>'retencao_maxima')::numeric=0.35 then 'OK' else 'FALHOU ' || metadata::text end;
