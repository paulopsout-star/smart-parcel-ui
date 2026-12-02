import { useState, useEffect, useMemo } from "react";
import { useForm, Controller } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { User, Receipt, Banknote, Calculator, CreditCard, QrCode, AlertCircle, Building2 } from "lucide-react";
import { Link, useNavigate, useLocation } from "react-router-dom";
import { boletoValueCents } from "@/lib/boleto";
import { recalcularPrefill, type SemJurosPrefill } from "@/lib/sem-juros";
import { useRetencaoEmpresa } from "@/features/sem-juros/useRetencaoEmpresa";
import { mensagemErroSemJuros, type ComJurosPrefill } from "@/features/sem-juros";
import { BoletoValidity } from "@/components/BoletoValidity";
import { formatCurrency as formatBRL } from "@/lib/utils";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/integrations/supabase/client";
import { useToast } from "@/hooks/use-toast";
import { z } from "zod";
import { CheckoutSuccessModal } from '@/components/CheckoutSuccessModal';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { useCompanySettings } from '@/hooks/useCompanySettings';
import { formatPhone, formatDocument, formatCurrencyInput, unformatPhone, unformatDocument, currencyToCents } from '@/lib/input-masks';
import { cn } from '@/lib/utils';
import { SimulatorModal } from '@/components/SimulatorModal';
import { DashboardShell } from '@/components/dashboard/DashboardShell';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { OPEN_CHARGE_STATUSES, PAYMENT_METHOD_LABELS, validatePayerName } from '@/lib/charge-rules';
import type { PaymentMethod } from '@/lib/charge-rules';

/** Cobrança em aberto encontrada para o mesmo CPF/CNPJ na mesma empresa. */
interface OpenCharge {
  id: string;
  payer_name: string;
  amount: number;
  payment_method: string | null;
  status: string;
  created_at: string;
}

interface Company {
  id: string;
  name: string;
}

const formSchema = z.object({
  payer_name: z.string().min(1, "Nome é obrigatório").max(200, "Nome deve ter no máximo 200 caracteres")
    .superRefine((v, ctx) => {
      const err = validatePayerName(v);
      if (err) ctx.addIssue({ code: z.ZodIssueCode.custom, message: err });
    }),
  payer_email: z.string().email("Email inválido"),
  payer_phone: z.string()
    .min(1, "Telefone é obrigatório")
    .refine((val) => {
      const digits = val.replace(/\D/g, '');
      return digits.length >= 10 && digits.length <= 11;
    }, {
      message: "Telefone deve ter 10 ou 11 dígitos"
    }),
  payer_document: z.string()
    .min(1, "CPF/CNPJ é obrigatório")
    .refine((val) => {
      const digits = val.replace(/\D/g, '');
      return digits.length === 11 || digits.length === 14;
    }, {
      message: "CPF deve ter 11 dígitos ou CNPJ deve ter 14 dígitos"
    }),
  payment_method: z.enum(["pix", "cartao", "cartao_pix"]).default("cartao"),
  amount: z.string().min(1, "Valor é obrigatório"),
  pix_amount: z.string().optional(),
  card_amount: z.string().optional(),
  description: z.string().optional(),
  installments: z.string(),
  mask_fee: z.boolean(),
  has_boleto: z.boolean(),
  boleto_barcode: z.string().optional(),
  boleto_linha_digitavel: z.string().optional(),
}).superRefine((data, ctx) => {
  // Linha digitável obrigatória (47 dígitos) para cartão e cartao_pix
  if (data.payment_method === 'cartao' || data.payment_method === 'cartao_pix') {
    if (!data.boleto_linha_digitavel) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Linha digitável é obrigatória para pagamento com cartão",
        path: ["boleto_linha_digitavel"],
      });
    } else {
      const digits = data.boleto_linha_digitavel.replace(/\D/g, '');
      if (digits.length !== 47) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Linha digitável deve ter exatamente 47 dígitos",
          path: ["boleto_linha_digitavel"],
        });
      }
    }
  }
  
  // Validar split de valores para cartao_pix
  if (data.payment_method === 'cartao_pix') {
    if (!data.pix_amount) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Valor do PIX é obrigatório",
        path: ["pix_amount"],
      });
    }
    if (!data.card_amount) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Valor do Cartão é obrigatório",
        path: ["card_amount"],
      });
    }
    // Validar soma PIX + Cartão = Total
    if (data.pix_amount && data.card_amount && data.amount) {
      const pixCents = currencyToCents(data.pix_amount);
      const cardCents = currencyToCents(data.card_amount);
      const totalCents = currencyToCents(data.amount);
      if (pixCents + cardCents !== totalCents) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Soma PIX (R$ ${(pixCents/100).toFixed(2)}) + Cartão (R$ ${(cardCents/100).toFixed(2)}) deve ser igual ao total (R$ ${(totalCents/100).toFixed(2)})`,
          path: ["card_amount"],
        });
      }
    }
  }
});

interface FormData {
  payer_name: string;
  payer_email: string;
  payer_phone: string;
  payer_document: string;
  payment_method: "pix" | "cartao" | "cartao_pix";
  amount: string;
  pix_amount?: string;
  card_amount?: string;
  description?: string;
  installments: string;
  mask_fee: boolean;
  has_boleto: boolean;
  boleto_barcode?: string;
  boleto_linha_digitavel?: string;
}

export default function NewCharge() {
  const [isLoading, setIsLoading] = useState(false);
  const [loadingStage, setLoadingStage] = useState<'creating' | 'generating'>('creating');
  const [error, setError] = useState("");
  const [hasPayoutAccount, setHasPayoutAccount] = useState(false);
  const [checkingPayoutAccount, setCheckingPayoutAccount] = useState(false);
  const [showCheckoutModal, setShowCheckoutModal] = useState(false);
  const [showSimulatorModal, setShowSimulatorModal] = useState(false);
  
  // Admin: seleção de empresa
  const [companies, setCompanies] = useState<Company[]>([]);
  const [selectedCompanyId, setSelectedCompanyId] = useState<string>('');
  const [loadingCompanies, setLoadingCompanies] = useState(false);
  
  const { 
    data: creditorSettings, 
    isLoading: settingsLoading, 
    isValid: isSettingsValid 
  } = useCompanySettings();
  const [checkoutData, setCheckoutData] = useState<{
    chargeId: string;
    checkoutUrl: string;
    linkId: string;
    amount: number;
    payerName: string;
    description?: string;
    status: 'PENDENTE' | 'PROCESSANDO' | 'CONCLUIDO' | 'ERRO';
  } | null>(null);
  const { profile, loading: authLoading, isAdmin, isDemo, semJurosHabilitado } = useAuth();
  const location = useLocation();
  // Dados vindos do simulador sem juros (modal ou /simulador)
  const [semJuros, setSemJuros] = useState<SemJurosPrefill | null>(null);
  // Simulação que caiu no fluxo COM juros (desconto < 20%): carimbo exigido para usuário habilitado
  const [simulacao, setSimulacao] = useState<ComJurosPrefill | null>(null);
  const { toast } = useToast();
  const navigate = useNavigate();

  // Duplicidade: aviso quando já existe cobrança em aberto para o mesmo CPF/CNPJ na empresa.
  // O operador pode abrir a existente (editar, se Pendente) ou criar outra mesmo assim (override auditado).
  const [openCharge, setOpenCharge] = useState<OpenCharge | null>(null);
  const [showDuplicateDialog, setShowDuplicateDialog] = useState(false);
  const [duplicateOverrideDoc, setDuplicateOverrideDoc] = useState<string>('');
  const [pendingSubmit, setPendingSubmit] = useState<FormData | null>(null);

  const findOpenCharge = async (docDigits: string): Promise<OpenCharge | null> => {
    if (!profile) return null;
    const companyId = isAdmin && selectedCompanyId ? selectedCompanyId : profile.company_id;
    if (!companyId) return null;
    const { data, error } = await supabase
      .from('charges')
      .select('id, payer_name, amount, payment_method, status, created_at')
      .eq('company_id', companyId)
      .eq('payer_document', docDigits)
      .in('status', [...OPEN_CHARGE_STATUSES])
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) {
      console.warn('[NewCharge] Falha ao verificar duplicidade:', error.message);
      return null;
    }
    return data as OpenCharge | null;
  };

  const checkDuplicateOnBlur = async (rawDoc: string) => {
    const digits = unformatDocument(rawDoc);
    if (digits.length !== 11 && digits.length !== 14) return;
    if (digits === duplicateOverrideDoc) return;
    const found = await findOpenCharge(digits);
    if (found) {
      setOpenCharge(found);
      setShowDuplicateDialog(true);
    }
  };

  const openExistingCharge = () => {
    if (!openCharge) return;
    const editable = openCharge.status === 'pending';
    setShowDuplicateDialog(false);
    navigate(`/charges?charge=${openCharge.id}${editable ? '&edit=1' : ''}`);
  };

  const continueCreating = () => {
    const docDigits = unformatDocument(getValues('payer_document') || '');
    setDuplicateOverrideDoc(docDigits);
    setShowDuplicateDialog(false);
    if (pendingSubmit) {
      const data = pendingSubmit;
      setPendingSubmit(null);
      // Reenvia com o override já registrado para este CPF
      void onSubmit(data, docDigits);
    }
  };

  const {
    register,
    handleSubmit,
    watch,
    control,
    setValue,
    getValues,
    formState: { errors }
  } = useForm<FormData>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      payment_method: "cartao",
      mask_fee: false,
      has_boleto: false,
      installments: "1"
    }
  });

  const watchAmount = watch("amount");
  const watchHasBoleto = watch("has_boleto");
  const watchBoletoLinhaDigitavel = watch("boleto_linha_digitavel");
  const watchPayerName = watch("payer_name");
  const watchPaymentMethod = watch("payment_method");
  const watchPixAmount = watch("pix_amount");
  const watchCardAmount = watch("card_amount");

  // Aplica a simulação sem juros no formulário
  const aplicarSemJuros = (dados: SemJurosPrefill) => {
    setSemJuros(dados);
    setSimulacao(null);
    const metodo = dados.pixCents > 0 && dados.cartaoCents > 0 ? 'cartao_pix' : dados.cartaoCents > 0 ? 'cartao' : 'pix';
    setValue('payment_method', metodo, { shouldValidate: false });
    setValue('amount', formatCurrencyInput(String(dados.totalClienteCents)));
    setValue('pix_amount', metodo === 'cartao_pix' ? formatCurrencyInput(String(dados.pixCents)) : '');
    setValue('card_amount', metodo === 'cartao_pix' ? formatCurrencyInput(String(dados.cartaoCents)) : '');
    setValue('installments', String(dados.parcelasSelecionadas ?? 1));
  };

  // Aplica a simulação que caiu no fluxo com juros: o cliente paga a dívida; os juros do Quita+ entram no checkout
  const aplicarComJuros = (dados: ComJurosPrefill) => {
    setSimulacao(dados);
    setSemJuros(null);
    const metodo = dados.pixCents > 0 && dados.cartaoCents > 0 ? 'cartao_pix' : dados.cartaoCents > 0 ? 'cartao' : 'pix';
    setValue('payment_method', metodo, { shouldValidate: false });
    setValue('amount', formatCurrencyInput(String(dados.dividaCents)));
    setValue('pix_amount', metodo === 'cartao_pix' ? formatCurrencyInput(String(dados.pixCents)) : '');
    setValue('card_amount', metodo === 'cartao_pix' ? formatCurrencyInput(String(dados.cartaoCents)) : '');
    setValue('installments', String(dados.parcelasSelecionadas ?? 1));
  };

  useEffect(() => {
    const state = location.state as { semJuros?: SemJurosPrefill; comJuros?: ComJurosPrefill } | null;
    if (state?.semJuros) aplicarSemJuros(state.semJuros);
    else if (state?.comJuros) aplicarComJuros(state.comJuros);
    if (state?.semJuros || state?.comJuros) {
      // limpa o state para não reaplicar em refresh/voltar
      navigate(location.pathname, { replace: true, state: null });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Empresa da cobrança (admin pode escolher outra) e a retenção máxima dela, que o gatilho usa no sem juros
  const targetCompanyId = isAdmin && selectedCompanyId ? selectedCompanyId : profile?.company_id || null;
  const { retencao: retencaoEmpresa } = useRetencaoEmpresa(targetCompanyId);

  // Admin trocou a empresa depois de simular: refaz o prefill com a retenção da empresa escolhida (mesma dívida,
  // à vista, PIX e parcela). Se a parcela deixou de existir, a simulação é descartada e precisa ser refeita.
  useEffect(() => {
    if (!semJuros || retencaoEmpresa === undefined) return;
    const novo = recalcularPrefill(semJuros, retencaoEmpresa);
    if (novo === semJuros) return;
    if (novo) {
      aplicarSemJuros(novo);
      toast({ title: 'Simulação recalculada', description: 'A empresa selecionada tem outra retenção máxima; os valores foram atualizados.' });
    } else {
      setSemJuros(null);
      toast({ title: 'Refaça a simulação', description: 'A empresa selecionada tem outra retenção máxima e a parcela escolhida não existe mais.', variant: 'destructive' });
      setShowSimulatorModal(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [retencaoEmpresa]);

  // Usuário habilitado ao sem juros: cobrança com cartão só a partir da simulação
  const exigeSimulacao = semJurosHabilitado && !semJuros && !simulacao
    && (watchPaymentMethod === 'cartao' || watchPaymentMethod === 'cartao_pix');

  useEffect(() => {
    // Ao abrir a tela sem dados de simulação, já mostra o simulador para o usuário habilitado
    const state = location.state as { semJuros?: unknown; comJuros?: unknown } | null;
    if (!authLoading && semJurosHabilitado && !state?.semJuros && !state?.comJuros && !semJuros && !simulacao) {
      setShowSimulatorModal(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authLoading, semJurosHabilitado]);

  // Consistência: o valor da linha digitável precisa ser igual ao valor à vista do boleto
  const boletoCheck = useMemo(() => {
    if (!semJuros) return { status: 'na' as const, cents: null as number | null };
    const digits = (watchBoletoLinhaDigitavel ?? '').replace(/\D/g, '');
    if (digits.length !== 47) return { status: 'empty' as const, cents: null as number | null };
    const cents = boletoValueCents(digits);
    if (cents === null) return { status: 'sem_valor' as const, cents };
    return cents === semJuros.aVistaCents ? { status: 'ok' as const, cents } : { status: 'diverge' as const, cents };
  }, [semJuros, watchBoletoLinhaDigitavel]);

  const boletoAlert = semJuros && (boletoCheck.status === 'diverge' || boletoCheck.status === 'sem_valor') ? (
    <Alert variant="destructive">
      <AlertDescription>
        {boletoCheck.status === 'sem_valor'
          ? `A linha digitável não informa valor. O boleto precisa ter o valor à vista da simulação (${formatBRL(semJuros.aVistaCents)}).`
          : `O valor da linha digitável (${formatBRL(boletoCheck.cents as number)}) é diferente do valor à vista do boleto na simulação (${formatBRL(semJuros.aVistaCents)}). Corrija a linha ou refaça a simulação.`}
      </AlertDescription>
    </Alert>
  ) : null;

  // Buscar empresas para admin
  useEffect(() => {
    if (!profile || !isAdmin) return;
    
    const fetchCompanies = async () => {
      setLoadingCompanies(true);
      try {
        const { data, error } = await supabase
          .from('companies')
          .select('id, name')
          .eq('is_active', true)
          .order('name');
        
        if (error) throw error;
        setCompanies(data || []);
        
        // Setar a empresa do usuário como padrão
        if (profile.company_id) {
          setSelectedCompanyId(profile.company_id);
        }
      } catch (error) {
        console.error('[NewCharge] Erro ao carregar empresas:', error);
      } finally {
        setLoadingCompanies(false);
      }
    };
    
    fetchCompanies();
  }, [profile, isAdmin]);

  useEffect(() => {
    if (!profile) return;
    
    const checkPayoutAccount = async () => {
      setCheckingPayoutAccount(true);
      try {
        const { data: payoutData, error: payoutError } = await supabase
          .from('payout_accounts')
          .select('id')
          .eq('user_id', profile.id)
          .eq('is_active', true)
          .limit(1);

        if (payoutError) throw payoutError;
        setHasPayoutAccount((payoutData ?? []).length > 0);
      } catch (error) {
        console.error('[NewCharge] ❌ Erro ao verificar conta de pagamento:', error);
      } finally {
        setCheckingPayoutAccount(false);
      }
    };

    checkPayoutAccount();
  }, [profile]);

  const formatAmount = (value: string) => {
    const numericValue = parseFloat(
      value.replace(/[^\d.,]/g, '')
        .replace(/\./g, '')
        .replace(',', '.')
    );
    return Math.round(numericValue * 100);
  };

  const formatCurrency = (cents: number) => {
    return new Intl.NumberFormat('pt-BR', {
      style: 'currency',
      currency: 'BRL',
    }).format(cents / 100);
  };

  const normalizeBoletoLinhaDigitavel = (linha: string) => {
    return linha.replace(/\D/g, '');
  };

  const onValidationError = (errors: any) => {
    const formValues = getValues();
    console.warn('❌ [NewCharge] Validação Zod FALHOU. Campos inválidos:', Object.keys(errors));
    Object.entries(errors).forEach(([field, err]: [string, any]) => {
      console.warn(`  ❌ ${field}:`, {
        mensagem: err?.message,
        tipo: err?.type,
        valor_atual: formValues[field as keyof FormData],
      });
    });
    console.warn('❌ [NewCharge] Estado completo do form:', {
      payment_method: formValues.payment_method,
      amount: formValues.amount,
      pix_amount: formValues.pix_amount,
      card_amount: formValues.card_amount,
      boleto_linha_digitavel: formValues.boleto_linha_digitavel
        ? `${formValues.boleto_linha_digitavel.replace(/\D/g, '').length} dígitos (${formValues.boleto_linha_digitavel.substring(0, 8)}...)`
        : 'vazio/undefined',
      has_boleto: formValues.has_boleto,
    });

    const camposComErro = Object.entries(errors)
      .map(([field, err]: [string, any]) => `• ${field}: ${err?.message}`)
      .join('\n');

    toast({
      title: 'Erro de validação',
      description: `Corrija os campos abaixo:\n${camposComErro}`,
      variant: 'destructive',
    });

    // Scroll até o primeiro campo com erro para visibilidade
    setTimeout(() => {
      const firstErrorField = Object.keys(errors)[0];
      if (firstErrorField) {
        const el = document.getElementById(firstErrorField) 
          || document.querySelector(`[name="${firstErrorField}"]`);
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
          (el as HTMLElement).focus?.();
        }
      }
    }, 100);
  };

  // 2º argumento: react-hook-form passa o evento; o override explícito só vem de continueCreating
  const onSubmit = async (data: FormData, overrideArg?: unknown) => {
    if (isDemo) {
      toast({
        title: 'Ambiente de demonstração',
        description: 'A criação de cobranças está desabilitada neste acesso.',
        variant: 'destructive',
      });
      return;
    }
    if (exigeSimulacao) {
      toast({
        title: 'Comece pela simulação',
        description: 'Para o seu usuário, a cobrança com cartão precisa ser preenchida a partir da simulação.',
        variant: 'destructive',
      });
      setShowSimulatorModal(true);
      return;
    }
    if (semJuros && boletoCheck.status !== 'ok' && (data.boleto_linha_digitavel || data.payment_method !== 'pix')) {
      toast({
        title: 'Valor do boleto diferente da simulação',
        description: boletoCheck.status === 'empty'
          ? 'Informe a linha digitável do boleto com o valor à vista usado na simulação.'
          : `A linha digitável precisa ter o valor à vista de ${formatBRL(semJuros.aVistaCents)}.`,
        variant: 'destructive',
      });
      return;
    }
    const overrideDoc = typeof overrideArg === 'string' ? overrideArg : duplicateOverrideDoc;
    console.log('✅ Iniciando criação de cobrança:', {
      valor: data.amount,
      pagador: data.payer_name
    });

    // Log detalhado para cobranças combinadas
    if (data.payment_method === 'cartao_pix') {
      const pixCents = formatAmount(data.pix_amount || '0');
      const cardCents = formatAmount(data.card_amount || '0');
      const totalCents = formatAmount(data.amount);
      console.log('🔀 [NewCharge] cartao_pix — diagnóstico split:', {
        pix_amount_raw: data.pix_amount,
        card_amount_raw: data.card_amount,
        amount_raw: data.amount,
        pix_cents: pixCents,
        card_cents: cardCents,
        total_cents: totalCents,
        soma_split: pixCents + cardCents,
        split_bate: (pixCents + cardCents) === totalCents,
        boleto_linha_digitavel: data.boleto_linha_digitavel
          ? `${data.boleto_linha_digitavel.replace(/\D/g, '').length} dígitos`
          : 'vazio/undefined',
      });
    }
    
    if (!profile) return;

    // Revalida a duplicidade na gravação (outro operador pode ter criado nesse meio-tempo)
    const docDigits = unformatDocument(data.payer_document);
    if (docDigits !== overrideDoc) {
      const found = await findOpenCharge(docDigits);
      if (found) {
        setOpenCharge(found);
        setPendingSubmit(data);
        setShowDuplicateDialog(true);
        return;
      }
    }

    setIsLoading(true);
    
    if (!isSettingsValid) {
      toast({
        title: 'Configurações da empresa ausentes',
        description: 'Atualize a página e tente novamente. Se o problema persistir, entre em contato com o suporte.',
        variant: 'destructive'
      });
      setIsLoading(false);
      return;
    }
    
    // Log para debug
    if (data.payment_method === 'cartao' || data.payment_method === 'cartao_pix') {
      console.log('ui.newcharge.cartao.boleto_obrigatorio:', data.boleto_linha_digitavel ? 'preenchido' : 'vazio');
    }
    
    try {
      setLoadingStage('creating');
      setError("");

      let amountInCents = formatAmount(data.amount);
      
      // Validar que o valor é um número válido antes de inserir
      if (isNaN(amountInCents) || amountInCents <= 0) {
        throw new Error('Valor inválido. Verifique o campo de valor e tente novamente.');
      }
      let feeAmount = 0;
      let feePercentage = 0;
      
      if (data.payment_method === 'pix') {
        // Taxa PIX (1.5%) é calculada exclusivamente no checkout (CheckoutPix.tsx)
        // NÃO armazenar fee_amount aqui para evitar dupla subtração no checkout
        feeAmount = 0;
        feePercentage = 0;
      }

      const normalizedLinhaDigitavel = data.boleto_linha_digitavel 
        ? normalizeBoletoLinhaDigitavel(data.boleto_linha_digitavel)
        : null;

      // Linha digitável é obrigatória para cartão e cartao_pix
      const requiresBoleto = data.payment_method === 'cartao' || data.payment_method === 'cartao_pix';
      
      if (requiresBoleto && normalizedLinhaDigitavel) {
        console.log('Backend: boleto_linha_digitavel saved', {
          length: normalizedLinhaDigitavel.length,
          hash_prefix: normalizedLinhaDigitavel.substring(0, 8)
        });
      }

      // Admin pode escolher outra empresa; operador usa sua própria
      const targetCompanyId = isAdmin && selectedCompanyId ? selectedCompanyId : profile.company_id;

      // INSERT direto — sem Promise.race (causa bugs com PostgREST thenables)
      const t0 = performance.now();
      console.log('[NewCharge] ⏳ Iniciando INSERT...', { company_id: targetCompanyId, payment_method: data.payment_method });
      console.log('[NewCharge] 🔑 Verificando sessão antes do INSERT...');
      const { data: sessionCheck } = await supabase.auth.getSession();
      console.log('[NewCharge] 🔑 Sessão:', sessionCheck?.session ? `válida (uid=${sessionCheck.session.user.id})` : 'NULA — INSERT vai falhar');

      console.log('[NewCharge] 📡 Disparando POST /rest/v1/charges...');
      const { data: charge, error: chargeError } = await supabase
        .from('charges')
        .insert({
          company_id: targetCompanyId,
          created_by: profile.id,
          payer_name: data.payer_name,
          payer_email: data.payer_email,
          payer_document: unformatDocument(data.payer_document),
          payer_phone: unformatPhone(data.payer_phone),
          amount: amountInCents,
          description: data.description || null,
          payment_method: data.payment_method,
          installments: parseInt(data.installments),
          mask_fee: data.mask_fee,
          has_boleto: data.payment_method === 'cartao' ? !!normalizedLinhaDigitavel : data.has_boleto,
          boleto_barcode: data.boleto_barcode || null,
          has_boleto_link: requiresBoleto,
          boleto_linha_digitavel: data.payment_method === 'cartao' ? normalizedLinhaDigitavel : null,
          boleto_pix_cartao_linha_digitavel: data.payment_method === 'cartao_pix' ? normalizedLinhaDigitavel : null,
          pix_amount: data.payment_method === 'cartao_pix' ? formatAmount(data.pix_amount || '0') : null,
          card_amount: data.payment_method === 'cartao_pix' ? formatAmount(data.card_amount || '0') : null,
          creditor_document: creditorSettings?.creditor_document || null,
          creditor_name: creditorSettings?.creditor_name || null,
          message_template_id: null,
          message_template_snapshot: null,
          recurrence_type: 'pontual',
          recurrence_interval: 1,
          recurrence_end_date: null,
          next_charge_date: null,
          fee_amount: feeAmount,
          fee_percentage: feePercentage,
          metadata: {
            created_via: 'web_interface',
            // Auditoria: operador optou por criar mesmo havendo cobrança em aberto para o CPF
            ...(docDigits === overrideDoc && openCharge ? { duplicate_override_of: openCharge.id } : {}),
            user_agent: navigator.userAgent,
            original_amount: data.payment_method === 'pix' ? formatAmount(data.amount) : undefined,
            ...(simulacao ? {
              simulacao: {
                divida_cents: simulacao.dividaCents,
                a_vista_cents: simulacao.aVistaCents,
                desconto_pct: Number(simulacao.descontoPct.toFixed(6)),
                pix_cents: simulacao.pixCents,
                cartao_cents: simulacao.cartaoCents,
                modalidade: 'com_juros',
                motivo: 'desconto_abaixo_de_10',
              },
            } : {}),
            ...(semJuros ? {
              sem_juros: {
                divida_cents: semJuros.dividaCents,
                a_vista_cents: semJuros.aVistaCents,
                desconto_cents: semJuros.descontoCents,
                pix_cents: semJuros.pixCents,
                cartao_cents: semJuros.cartaoCents,
                total_cliente_cents: semJuros.totalClienteCents,
                abatimento_cents: semJuros.abatimentoCents,
                parcelas_maximas: semJuros.parcelasMaximas,
                parcelas_selecionadas: semJuros.parcelasSelecionadas,
                parcelas_com_juros: semJuros.comJuros,
                // escada com juros da simulação (o gatilho recalcula e grava a versão oficial)
                opcoes_com_juros: semJuros.opcoesComJuros.map((o) => ({ parcelas: o.parcelas, juros_cents: o.jurosCents, cartao_cents: o.cartaoCents })),
                boleto_valor_cents: boletoCheck.cents,
              },
            } : {})
          }
        })
        .select()
        .single();

      console.log(`[NewCharge] ✅ INSERT concluído em ${(performance.now() - t0).toFixed(0)}ms`);

      if (chargeError) {
        console.error('❌ [NewCharge] Erro no INSERT:', chargeError);
        throw chargeError;
      }

      console.log('[NewCharge] Cobrança criada com sucesso no banco:', charge.id);

      // Log campos combinados salvos no DB
      if (data.payment_method === 'cartao_pix') {
        console.log('🔀 [NewCharge] cartao_pix — campos salvos no DB:', {
          charge_id: charge.id,
          pix_amount: charge.pix_amount,
          card_amount: charge.card_amount,
          boleto_pix_cartao_linha_digitavel: charge.boleto_pix_cartao_linha_digitavel
            ? `${charge.boleto_pix_cartao_linha_digitavel.length} dígitos`
            : 'NULL',
          payment_method: charge.payment_method,
        });
      }

      if (data.payment_method === 'pix') {
        // Sempre usar domínio de produção fixo - NUNCA usar window.location.origin
        const PRODUCTION_DOMAIN = 'https://pay1.autonegocie.com';
        const checkoutUrl = `${PRODUCTION_DOMAIN}/checkout-pix/${charge.id}`;
        
        const fullCheckoutData = {
          chargeId: charge.id,
          checkoutUrl: checkoutUrl,
          linkId: charge.id,
          amount: charge.amount,
          payerName: charge.payer_name,
          description: charge.description || undefined,
          status: 'PENDENTE' as const
        };
        
        toast({
          title: "Cobrança PIX criada!",
          description: "Link de pagamento gerado com sucesso.",
        });
        
        setCheckoutData(fullCheckoutData);
        setShowCheckoutModal(true);
        return;
      }

      if (data.has_boleto) {
        toast({
          title: "Cobrança criada com sucesso!",
          description: "Cobrança com boleto criada. O processamento será realizado quando a integração estiver ativa.",
        });
        navigate('/charges');
        return;
      }

      if (requiresBoleto && normalizedLinhaDigitavel) {
        console.log('[NewCharge] ℹ️ Cobrança com boleto criada:', {
          chargeId: charge.id,
          temLinhaDigitavel: true,
          comprimentoLinha: normalizedLinhaDigitavel.length,
          creditorDocument: creditorSettings?.creditor_document,
          creditorName: creditorSettings?.creditor_name,
          info: 'O boleto será vinculado automaticamente no backend após autorização do cartão (quitaplus-prepayment)'
        });
      }

      // Fire-and-forget: gerar link em background sem bloquear o usuário
      if (!data.has_boleto) {
        console.log('[NewCharge] Disparando geração de link em background...');
        
        // Não usa await — o link será gerado em segundo plano
        supabase.functions.invoke('charge-links', {
          body: { chargeId: charge.id, action: 'create' }
        }).then(({ data: linkData }) => {
          if (linkData?.link?.url) {
            console.log('[NewCharge] Link gerado em background:', linkData.link.url);
          }
        }).catch(err => {
          console.warn('[NewCharge] Link será gerado depois:', err?.message);
        });

        const PRODUCTION_DOMAIN = 'https://pay1.autonegocie.com';
        const fullCheckoutData = {
          chargeId: charge.id,
          checkoutUrl: `${PRODUCTION_DOMAIN}/checkout/${charge.id}`,
          linkId: charge.id,
          amount: charge.amount,
          payerName: charge.payer_name,
          description: charge.description || undefined,
          status: 'PENDENTE' as const
        };

        toast({
          title: "Cobrança criada com sucesso!",
          description: "Link de checkout sendo gerado em segundo plano.",
        });

        setCheckoutData(fullCheckoutData);
        setShowCheckoutModal(true);
        return;
      }

      toast({
        title: "Cobrança criada",
        description: "Cobrança registrada com sucesso!",
      });
      navigate('/charges');
      
    } catch (error: any) {
      console.error('[NewCharge] Erro ao criar cobrança:', error);
      const amigavel = mensagemErroSemJuros(error);
      const msg = amigavel || error?.message || 'Erro desconhecido';
      const details = amigavel ? '' : (error?.details || error?.hint || '');
      const fullMsg = `${msg}${details ? ` (${details})` : ''}`;
      setError(fullMsg);
      toast({
        title: "Erro ao criar cobrança",
        description: fullMsg,
        variant: 'destructive'
      });
    } finally {
      setIsLoading(false);
    }
  };

  if (authLoading) {
    return (
      <DashboardShell>
        <div className="flex items-center justify-center min-h-[400px]">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary"></div>
        </div>
      </DashboardShell>
    );
  }

  return (
    <DashboardShell>
      <div className="space-y-6">
        {/* Page Header */}
        <div>
          <h1 className="text-2xl font-bold text-ds-text-strong">Nova Cobrança</h1>
          <p className="text-ds-text-muted">Crie uma nova cobrança para seus clientes</p>
        </div>

        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        <AlertDialog open={showDuplicateDialog} onOpenChange={(v) => { if (!v) { setShowDuplicateDialog(false); setPendingSubmit(null); } }}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>
                {openCharge?.status === 'pending'
                  ? 'Já existe uma cobrança em aberto para este cliente'
                  : 'Este cliente tem uma cobrança em processamento'}
              </AlertDialogTitle>
              <AlertDialogDescription asChild>
                <div className="space-y-2 text-sm">
                  {openCharge && (
                    <div className="rounded-lg border bg-muted/40 p-3 space-y-1">
                      <div className="font-medium text-foreground">{openCharge.payer_name}</div>
                      <div>Valor: <strong>{new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(openCharge.amount / 100)}</strong></div>
                      <div>Tipo: {PAYMENT_METHOD_LABELS[(openCharge.payment_method as PaymentMethod)] ?? openCharge.payment_method ?? '-'}</div>
                      <div>Status: {openCharge.status === 'pending' ? 'Pendente' : 'Em andamento'} · criada em {new Date(openCharge.created_at).toLocaleDateString('pt-BR')}</div>
                    </div>
                  )}
                  <p>
                    {openCharge?.status === 'pending'
                      ? 'Para corrigir valor ou tipo de pagamento, abra e edite a cobrança existente em vez de criar outra.'
                      : 'Essa cobrança já avançou no pagamento e não pode ser editada. Verifique antes de criar uma nova.'}
                  </p>
                </div>
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel onClick={continueCreating}>Criar nova mesmo assim</AlertDialogCancel>
              <AlertDialogAction onClick={openExistingCharge}>
                {openCharge?.status === 'pending' ? 'Abrir e editar' : 'Ver cobrança'}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        <form onSubmit={handleSubmit(onSubmit, onValidationError)} className="space-y-6">
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            {/* Main Form */}
            <div className="lg:col-span-2 space-y-6">
              
              {/* ADMIN: Seletor de Empresa */}
              {isAdmin && companies.length > 0 && (
                <Card className="border-purple-200 dark:border-purple-800 bg-purple-50/30 dark:bg-purple-950/20">
                  <CardHeader>
                    <CardTitle className="flex items-center gap-2 text-lg text-purple-800 dark:text-purple-200">
                      <Building2 className="h-5 w-5" />
                      Empresa Responsável
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    <Select
                      value={selectedCompanyId}
                      onValueChange={setSelectedCompanyId}
                      disabled={loadingCompanies}
                    >
                      <SelectTrigger className="w-full">
                        <SelectValue placeholder="Selecione a empresa" />
                      </SelectTrigger>
                      <SelectContent>
                        {companies.map((company) => (
                          <SelectItem key={company.id} value={company.id}>
                            {company.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <p className="text-xs text-purple-600 dark:text-purple-400 mt-2">
                      Como administrador, você pode criar cobranças para qualquer empresa.
                    </p>
                  </CardContent>
                </Card>
              )}
              
              {/* Dados do Pagador */}
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-lg">
                    <User className="h-5 w-5 text-primary" />
                    Dados do Pagador
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="space-y-2">
                      <Label htmlFor="payer_name">Nome Completo *</Label>
                      <Input
                        id="payer_name"
                        {...register("payer_name")}
                        placeholder="Nome do pagador"
                        className={errors.payer_name ? "border-destructive" : ""}
                      />
                      {errors.payer_name && (
                        <p className="text-sm text-destructive">{errors.payer_name.message}</p>
                      )}
                    </div>
                    
                    <div className="space-y-2">
                      <Label htmlFor="payer_email">Email *</Label>
                      <Input
                        id="payer_email"
                        type="email"
                        {...register("payer_email")}
                        placeholder="email@exemplo.com"
                        className={errors.payer_email ? "border-destructive" : ""}
                      />
                      {errors.payer_email && (
                        <p className="text-sm text-destructive">{errors.payer_email.message}</p>
                      )}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="space-y-2">
                      <Label htmlFor="payer_phone">Telefone *</Label>
                      <Controller
                        name="payer_phone"
                        control={control}
                        render={({ field }) => (
                          <Input
                            {...field}
                            onChange={(e) => field.onChange(formatPhone(e.target.value))}
                            placeholder="(11) 99999-9999"
                            className={errors.payer_phone ? "border-destructive" : ""}
                          />
                        )}
                      />
                      {errors.payer_phone && (
                        <p className="text-sm text-destructive">{errors.payer_phone.message}</p>
                      )}
                    </div>
                    
                    <div className="space-y-2">
                      <Label htmlFor="payer_document">CPF/CNPJ *</Label>
                      <Controller
                        name="payer_document"
                        control={control}
                        render={({ field }) => (
                          <Input
                            {...field}
                            onChange={(e) => field.onChange(formatDocument(e.target.value))}
                            onBlur={(e) => { field.onBlur(); void checkDuplicateOnBlur(e.target.value); }}
                            placeholder="000.000.000-00"
                            className={errors.payer_document ? "border-destructive" : ""}
                          />
                        )}
                      />
                      {errors.payer_document && (
                        <p className="text-sm text-destructive">{errors.payer_document.message}</p>
                      )}
                    </div>
                  </div>
                </CardContent>
              </Card>

              {exigeSimulacao && (
                <Alert>
                  <Calculator className="h-4 w-4" />
                  <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                    <span>Para o seu usuário, a cobrança com cartão começa pela simulação (sem juros ou com juros).</span>
                    <Button type="button" size="sm" variant="outline" onClick={() => setShowSimulatorModal(true)}>
                      Abrir simulação
                    </Button>
                  </AlertDescription>
                </Alert>
              )}

              {simulacao && (
                <Card className="border-blue-300 bg-blue-50/60">
                  <CardContent className="pt-4 pb-4 flex flex-wrap items-start justify-between gap-3 text-sm">
                    <div className="space-y-1">
                      <p className="font-semibold text-blue-800">Simulação aplicada: fluxo com juros (Quita+)</p>
                      <p className="text-blue-900">
                        Dívida {formatBRL(simulacao.dividaCents)} · Boleto à vista {formatBRL(simulacao.aVistaCents)} · Desconto {(simulacao.descontoPct * 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}% (abaixo de 10%)
                        {simulacao.pixCents > 0 ? ` · PIX ${formatBRL(simulacao.pixCents)}` : ''}
                      </p>
                      <p className="text-xs text-blue-800">O cliente paga a dívida; os juros do Quita+ são aplicados no checkout.</p>
                    </div>
                    <Button type="button" variant="ghost" size="sm" onClick={() => setSimulacao(null)}>
                      Remover
                    </Button>
                  </CardContent>
                </Card>
              )}

              {semJuros && (
                <Card className="border-green-300 bg-green-50/60">
                  <CardContent className="pt-4 pb-4 flex flex-wrap items-start justify-between gap-3 text-sm">
                    <div className="space-y-1">
                      <p className="font-semibold text-green-800">Simulação sem juros aplicada</p>
                      <p className="text-green-900">
                        Dívida {formatBRL(semJuros.dividaCents)} · Boleto à vista {formatBRL(semJuros.aVistaCents)}
                        {semJuros.parcelasMaximas > 0 ? ` · Até ${semJuros.parcelasMaximas}x sem juros` : ''}
                        {semJuros.opcoesComJuros.length > 0 ? ` · com juros: ${semJuros.opcoesComJuros.map((o) => `${o.parcelas}x (${formatBRL(o.cartaoCents)})`).join(', ')}` : ''}
                        {semJuros.pixCents > 0 ? ` · PIX ${formatBRL(semJuros.pixCents)}` : ''}
                        {semJuros.abatimentoCents > 0 ? ` · Repasse ao cliente ${formatBRL(semJuros.abatimentoCents)}` : ''}
                      </p>
                      <p className="text-xs text-green-800">A linha digitável do boleto deve ter exatamente {formatBRL(semJuros.aVistaCents)}.</p>
                    </div>
                    <Button type="button" variant="ghost" size="sm" onClick={() => setSemJuros(null)}>
                      Remover
                    </Button>
                  </CardContent>
                </Card>
              )}

              {/* Dados da Cobrança */}
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-lg">
                    <Receipt className="h-5 w-5 text-primary" />
                    Dados da Cobrança
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="space-y-2">
                      <Label htmlFor="amount">Valor *</Label>
                      <Controller
                        name="amount"
                        control={control}
                        render={({ field }) => (
                          <Input
                            id="amount"
                            {...field}
                            onChange={(e) => field.onChange(formatCurrencyInput(e.target.value))}
                            placeholder="0,00"
                            className={errors.amount ? "border-destructive" : ""}
                          />
                        )}
                      />
                      {errors.amount && (
                        <p className="text-sm text-destructive">{errors.amount.message}</p>
                      )}
                    </div>

                    <div className="space-y-2">
                      <Label>Método de Pagamento *</Label>
                      <Controller
                        name="payment_method"
                        control={control}
                        render={({ field }) => (
                          <RadioGroup
                            value={field.value}
                            onValueChange={field.onChange}
                            className="flex flex-wrap gap-4"
                          >
                            <div className="flex items-center space-x-2">
                              <RadioGroupItem value="cartao" id="cartao" />
                              <Label htmlFor="cartao" className="flex items-center gap-1.5 cursor-pointer">
                                <CreditCard className="h-4 w-4" />
                                Cartão
                              </Label>
                            </div>
                            <div className="flex items-center space-x-2">
                              <RadioGroupItem value="pix" id="pix" />
                              <Label htmlFor="pix" className="flex items-center gap-1.5 cursor-pointer">
                                <QrCode className="h-4 w-4" />
                                PIX
                              </Label>
                            </div>
                            <div className="flex items-center space-x-2">
                              <RadioGroupItem value="cartao_pix" id="cartao_pix" />
                              <Label htmlFor="cartao_pix" className="flex items-center gap-1.5 cursor-pointer">
                                <CreditCard className="h-4 w-4" />
                                <span>+</span>
                                <QrCode className="h-4 w-4" />
                                Cartão + PIX
                              </Label>
                            </div>
                          </RadioGroup>
                        )}
                      />
                    </div>
                  </div>

                  <div className="space-y-2">
                    <Label htmlFor="description">Descrição</Label>
                    <Textarea
                      id="description"
                      {...register("description")}
                      placeholder="Descrição da cobrança (opcional)"
                      rows={3}
                    />
                  </div>

                  {(watchPaymentMethod === "cartao" || watchPaymentMethod === "cartao_pix") && (
                    <div className="flex items-center space-x-2">
                      <Controller
                        name="mask_fee"
                        control={control}
                        render={({ field }) => (
                          <Checkbox
                            id="mask_fee"
                            checked={field.value}
                            onCheckedChange={field.onChange}
                          />
                        )}
                      />
                      <Label htmlFor="mask_fee" className="text-sm cursor-pointer">
                        Ocultar taxa do pagador
                      </Label>
                    </div>
                  )}

                  {/* Split de valores para Cartão + PIX */}
                  {watchPaymentMethod === "cartao_pix" && (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 p-4 bg-muted/50 rounded-lg">
                      <div className="space-y-2">
                        <Label htmlFor="pix_amount">Valor PIX *</Label>
                        <Controller
                          name="pix_amount"
                          control={control}
                          render={({ field }) => (
                            <Input
                              id="pix_amount"
                              {...field}
                              onChange={(e) => field.onChange(formatCurrencyInput(e.target.value))}
                              placeholder="0,00"
                              className={errors.pix_amount ? "border-destructive" : ""}
                            />
                          )}
                        />
                        {errors.pix_amount && (
                          <p className="text-sm text-destructive">{errors.pix_amount.message}</p>
                        )}
                      </div>
                      <div className="space-y-2">
                        <Label htmlFor="card_amount">Valor Cartão *</Label>
                        <Controller
                          name="card_amount"
                          control={control}
                          render={({ field }) => (
                            <Input
                              id="card_amount"
                              {...field}
                              onChange={(e) => field.onChange(formatCurrencyInput(e.target.value))}
                              placeholder="0,00"
                              className={errors.card_amount ? "border-destructive" : ""}
                            />
                          )}
                        />
                        {errors.card_amount && (
                          <p className="text-sm text-destructive">{errors.card_amount.message}</p>
                        )}
                      </div>
                    </div>
                  )}
                </CardContent>
              </Card>

              {/* Linha Digitável do Boleto - Obrigatória para Cartão e Cartão+PIX */}
              {(watchPaymentMethod === "cartao" || watchPaymentMethod === "cartao_pix") && (
                <Card>
                  <CardHeader>
                    <CardTitle className="flex items-center gap-2 text-lg">
                      <Banknote className="h-5 w-5 text-primary" />
                      Linha Digitável do Boleto *
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    <div className="space-y-2">
                      <Label htmlFor="boleto_linha_digitavel">Linha Digitável (47 dígitos) *</Label>
                      <Input
                        id="boleto_linha_digitavel"
                        {...register("boleto_linha_digitavel")}
                        placeholder="00000.00000 00000.000000 00000.000000 0 00000000000000"
                        className={errors.boleto_linha_digitavel ? "border-destructive" : ""}
                      />
                      {errors.boleto_linha_digitavel && (
                        <p className="text-sm text-destructive">{errors.boleto_linha_digitavel.message}</p>
                      )}
                      {semJuros && <BoletoValidity linha={watchBoletoLinhaDigitavel} expectedCents={semJuros.aVistaCents} />}
                      {boletoAlert}
                      <p className="text-xs text-ds-text-muted">
                        A linha digitável será vinculada automaticamente após a autorização do cartão
                      </p>
                    </div>
                  </CardContent>
                </Card>
              )}

              {/* Linha Digitável para PIX - Opcional (apenas referência para admin) */}
              {watchPaymentMethod === "pix" && (
                <Card>
                  <CardHeader>
                    <CardTitle className="flex items-center gap-2 text-lg">
                      <Banknote className="h-5 w-5 text-primary" />
                      Linha Digitável (Opcional)
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    <div className="space-y-2">
                      <Label htmlFor="boleto_linha_digitavel">Linha Digitável</Label>
                      <Input
                        id="boleto_linha_digitavel"
                        {...register("boleto_linha_digitavel")}
                        placeholder="00000.00000 00000.000000 00000.000000 0 00000000000000"
                      />
                      {semJuros && <BoletoValidity linha={watchBoletoLinhaDigitavel} expectedCents={semJuros.aVistaCents} />}
                      {boletoAlert}
                    </div>
                  </CardContent>
                </Card>
              )}
            </div>

            {/* Sidebar - Summary */}
            <div className="space-y-6">
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-lg">
                    <Calculator className="h-5 w-5 text-primary" />
                    Resumo
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="space-y-2">
                    <div className="flex justify-between text-sm">
                      <span className="text-ds-text-muted">Valor</span>
                      <span className="font-medium">{watchAmount || 'R$ 0,00'}</span>
                    </div>
                    {watchPayerName && (
                      <div className="flex justify-between text-sm">
                        <span className="text-ds-text-muted">Pagador</span>
                        <span className="font-medium truncate ml-2">{watchPayerName}</span>
                      </div>
                    )}
                    <div className="flex justify-between text-sm">
                      <span className="text-ds-text-muted">Método</span>
                      <span className="font-medium">
                        {watchPaymentMethod === 'pix' ? 'PIX' : 
                         watchPaymentMethod === 'cartao_pix' ? 'Cartão + PIX' : 'Cartão'}
                      </span>
                    </div>
                    {watchPaymentMethod === 'cartao_pix' && (
                      <>
                        <div className="flex justify-between text-sm">
                          <span className="text-ds-text-muted">Valor PIX</span>
                          <span className="font-medium">{watchPixAmount || 'R$ 0,00'}</span>
                        </div>
                        <div className="flex justify-between text-sm">
                          <span className="text-ds-text-muted">Valor Cartão</span>
                          <span className="font-medium">{watchCardAmount || 'R$ 0,00'}</span>
                        </div>
                      </>
                    )}
                    <div className="flex justify-between text-sm">
                      <span className="text-ds-text-muted">Tipo</span>
                      <span className="font-medium">Pontual</span>
                    </div>
                  </div>

                  <div className="pt-4 border-t space-y-2">
                    <Button
                      type="submit"
                      className="w-full"
                      disabled={isLoading || settingsLoading}
                    >
                      {isLoading ? (loadingStage === 'generating' ? "Gerando link..." : "Criando cobrança...") : "Criar Cobrança"}
                    </Button>
                    
                    <Button
                      type="button"
                      variant="outline"
                      className="w-full"
                      onClick={() => setShowSimulatorModal(true)}
                    >
                      <Calculator className="h-4 w-4 mr-2" />
                      Simular Pagamento
                    </Button>
                  </div>
                </CardContent>
              </Card>
            </div>
          </div>
        </form>

        {/* Modals */}
        <SimulatorModal
          open={showSimulatorModal}
          onOpenChange={setShowSimulatorModal}
          onSemJurosContinue={aplicarSemJuros}
          onComJurosContinue={aplicarComJuros}
          obrigatorio={exigeSimulacao}
          companyId={targetCompanyId}
        />

        {showCheckoutModal && checkoutData && (
          <CheckoutSuccessModal
            open={showCheckoutModal}
            onOpenChange={(open) => {
              if (!open) {
                setShowCheckoutModal(false);
                navigate('/charges');
              }
            }}
            checkoutData={{
              chargeId: checkoutData.chargeId,
              checkoutUrl: checkoutData.checkoutUrl,
              amount: checkoutData.amount,
              payerName: checkoutData.payerName,
              description: checkoutData.description,
              status: checkoutData.status
            }}
          />
        )}
      </div>
    </DashboardShell>
  );
}
