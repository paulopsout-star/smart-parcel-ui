# Modalidade "sem juros" (Quita+)

Parcelamento sem juros financiado pelo desconto do credor. Tabela: ≥20% → 3x · ≥25% → 6x · ≥27% → 9x · ≥30% → 12x
(acima de 30% a operação retém no máximo 35% da dívida; o excedente volta ao cliente). Parcela mínima R$ 20,00. Sem taxa de PIX.

**Piso de 10% e 12x com juros (02/12/2026, migração `20261202120000`):** a modalidade entra a partir de 10% de desconto.
Com desconto < 30%, além das parcelas sem juros da faixa, o cliente tem a opção de **12x com juros**: ele completa o
que falta para 30% da dívida (juros = 30% × dívida − desconto, sempre sobre a dívida, mesmo com PIX) e esse valor entra
no cartão. Ex.: dívida 1.000, à vista 800 (20%) → 3x de 333,33 sem juros **ou** 12x de 91,67 (total 1.100). Entre 10% e
20% só existe a 12x com juros. Em 6x/9x vale só a faixa (não há escada de juros). `charges.amount` continua sendo a
dívida; os juros entram só no valor autorizado no Quita+ (`metadata.quitaplus_sj.valor_cents`, `com_juros`), no
`display_amount_cents` do split e no boleto do Inter. Para o cliente, a opção aparece só como "12x com juros" (sem
explicar a origem). A tabela sem juros do Quita+ zera o acréscimo dele para qualquer valor até 12x, por isso a 12x é
autorizada na mesma credencial com `AmountInCents = cartão + juros`.

**Fato comprovado em 07/11/2026:** a tabela sem juros na autorização do Quita+ só vale com a combinação
credencial nova + `MerchantId` + `CreditorDocument` = CNPJ sem juros (54329414000502). Qualquer outra combinação cobra com juros.

## Isolamento (nada do fluxo atual muda)

| Camada | O que é novo | Como desliga |
|---|---|---|
| Banco | `app_settings.sem_juros_ativo` (interruptor), `profiles.sem_juros_habilitado` (só admin altera), `charges.modalidade`, `sem_juros_regras()`, gatilho `charges_definir_modalidade` | `update app_settings set value='false' where key='sem_juros_ativo'`; reversão total em `docs/rollback/` |
| Edge functions | `_shared/quitaplus-sj.ts`, `quitaplus-sj-simulation`, `quitaplus-sj-prepayment`, `quitaplus-sj-link-boleto`, `quitaplus-sj-status`, `quitaplus-sj-boleto-inter`, `public-charge-modalidade` | ficam ociosas: só são chamadas para cobrança com `modalidade = 'sem_juros'` |
| Front | `src/features/sem-juros/` + pontos de inserção condicionados a `semJurosHabilitado` (AuthContext) e à modalidade da cobrança | interruptor desligado devolve as telas como hoje |

As funções atuais (`quitaplus-token`, `quitaplus-prepayment`, `quitaplus-link-boleto`, `quitaplus-prepayment-status`,
`quitaplus-simulation`, `inter-boleto-issue`, `admin-link-boleto`) **não foram alteradas**.

## Fluxo

1. Admin liga o interruptor (app_settings) e o parâmetro do usuário (Usuários → "Sem juros").
2. Usuário habilitado clica em Nova Cobrança → o simulador abre. "Continuar" (≥10%) preenche a cobrança sem juros
   (parcelas da faixa ou 12x com juros); "Continuar com juros" (<10%) preenche a cobrança no fluxo atual com o
   carimbo `metadata.simulacao`.
   Cobrança com cartão sem simulação é recusada pelo gatilho do banco.
3. O gatilho recalcula a regra, valida valores/parcelas/split, zera a taxa de PIX e grava `modalidade = 'sem_juros'`.
4. Checkout: `public-charge-modalidade` diz a modalidade; sem juros usa `quitaplus-sj-simulation` (parcelas da faixa
   sem juros + condição de 12x `comJuros` quando existe; acréscimo zero do Quita+ obrigatório em ambas as simulações)
   e `quitaplus-sj-prepayment` (credencial/lojista/credor fixos, trava de acréscimo zero, tentativa única; na 12x com
   juros autoriza cartão + juros). PIX sem taxa.
5. Boleto do Quita+: **sempre o do Inter com o valor autorizado** (cartão, ou cartão + juros na 12x), emitido **automaticamente** logo após a
   autorização (`quitaplus-sj-boleto-inter`; o botão do histórico serve para reemitir se falhar). O boleto do
   credor (valor à vista) nunca é vinculado: o cartão vale mais que ele (inclui o desconto retido). A linha
   digitável informada pelo operador aparece só para o admin, como referência.
6. Histórico: selo "Sem juros"; admin vê dívida, boleto do credor, desconto retido (R$ e %), repasse ao cliente e,
   na 12x com juros, os juros cobrados e a retenção total (30% da dívida).

## Secrets

`QUITAPLUS_SEMJUROS_CLIENT_ID`, `QUITAPLUS_SEMJUROS_CLIENT_SECRET` (obrigatórios), `QUITAPLUS_SEMJUROS_MERCHANT_ID`
(opcional, padrão 54329414000502), `QUITAPLUS_SEMJUROS_CREDITOR_NAME` (razão social do CNPJ sem juros; opcional).

## Ordem de implantação

1. Migração `20261107180000_sem_juros_modalidade.sql` (inerte: interruptor desligado). **Antes do front**: o histórico
   seleciona `charges.modalidade`.
2. Deploy das 7 funções novas.
3. Front (Vercel).
4. Piloto: ligar interruptor + parâmetro de 1 usuário; cobrança real de R$ 20,00 ponta a ponta.

Testes SQL: `docs/tests/README.md`. Reversão: `docs/rollback/20261107180000_sem_juros_modalidade.down.sql` e
`docs/rollback/20261202120000_sem_juros_piso_10_12x.down.sql` (volta ao piso de 20% sem a opção de 12x).

### Implantação do piso 10% / 12x com juros
1. Migração `20261202120000_sem_juros_piso_10_12x.sql` (recria `sem_juros_regras` com `juros_12x_cents` e o gatilho).
2. Deploy: `quitaplus-sj-simulation`, `quitaplus-sj-prepayment`, `quitaplus-sj-boleto-inter`, `public-charge-modalidade`
   (todas importam `_shared/quitaplus-sj.ts`).
3. Front (Vercel). Antes do front, as funções novas continuam servindo as cobranças antigas sem mudança.
4. Teste real pela bancada: autorização de 12x na tabela sem juros (ex.: R$ 240,00 em 12x) antes de liberar aos usuários.
## Sem juros por empresa (28/11/2026, trazido ao repositório em 02/12/2026)

Migração `20261128211704_sem_juros_por_empresa.sql` (já aplicada em produção): `companies.sem_juros_credencial`
(perfil de credencial Quita+; secrets `QUITAPLUS_SEMJUROS_<PERFIL>_CLIENT_ID/_CLIENT_SECRET/_MERCHANT_ID/_CREDITOR_NAME`,
ex.: `MIDWAY`) e `companies.sem_juros_retencao_maxima` (0.30 a 0.35 da dívida; padrão 0.35). As funções `quitaplus-sj-*`
escolhem a credencial pela empresa da cobrança (`sjCtxForCharge`). O gatilho grava `metadata.sem_juros.retencao_maxima`.
`public-charge-modalidade` devolve `pixSemTaxa: true` para cobranças de Links em massa (`charges.batch_id`).
O front lê a retenção da empresa (`useRetencaoEmpresa`, em `src/features/sem-juros/`) e passa `retencaoMaxima` a
`calcularSemJuros`; o prefill guarda `retencaoMaxima` e `NewCharge` o recalcula (`recalcularPrefill`) se o admin trocar a
empresa depois de simular.

