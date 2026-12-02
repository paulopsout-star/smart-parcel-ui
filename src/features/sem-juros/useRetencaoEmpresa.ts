import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/contexts/AuthContext';
import { DESCONTO_MAXIMO_RETIDO, normalizarRetencao } from '@/lib/sem-juros';

/**
 * Retenção máxima da modalidade sem juros da empresa (companies.sem_juros_retencao_maxima, 0.30 a 0.35).
 * É o mesmo valor que o gatilho charges_definir_modalidade usa: o simulador precisa calcular com ele, senão a
 * cobrança é recusada por `sem_juros_valor_divergente` quando o desconto passa de 30%.
 *
 * `companyId` ausente → empresa do usuário logado. Enquanto carrega, `retencao` é undefined (o simulador segura o
 * "Continuar"); erro de leitura ou empresa sem valor → padrão 0.35.
 */
export function useRetencaoEmpresa(companyId?: string | null) {
  const { profile } = useAuth();
  const id = companyId || profile?.company_id || null;
  const query = useQuery({
    queryKey: ['sem-juros-retencao', id],
    queryFn: async (): Promise<number> => {
      const { data, error } = await supabase.from('companies').select('sem_juros_retencao_maxima').eq('id', id as string).maybeSingle();
      if (error) {
        console.warn('[useRetencaoEmpresa] falha ao ler a retenção da empresa; usando 0.35', error.message);
        return DESCONTO_MAXIMO_RETIDO;
      }
      return normalizarRetencao(data?.sem_juros_retencao_maxima);
    },
    enabled: !!id,
    staleTime: 5 * 60_000,
    retry: 1,
  });
  // Sem empresa conhecida (ex.: sessão ainda carregando) não há o que esperar: padrão
  const retencao = id ? query.data : DESCONTO_MAXIMO_RETIDO;
  return { retencao, carregando: !!id && query.isLoading, companyId: id };
}
