import { campaignProductKey } from './campaign-preparation';

// A mesma gramática no cadastro e na consulta por produto. Aceitar o formato
// não valida o catálogo e não muda o produto associado a nenhum pagamento.
export function isFilterKey(key: string) {
  return /^[a-z0-9][a-z0-9_-]{1,59}$/.test(key);
}

export function productFieldAdvice(value?: string | null) {
  const key = campaignProductKey(value);
  if (!key) return 'Deixe em branco se o interesse ainda não foi confirmado.';
  if (!isFilterKey(key)) return 'O filtro por código dos agentes não encontra este texto. Você pode mantê-lo. Só troque pelo código se confirmar o produto.';
  if (value?.trim().toLowerCase() === 'barberpro') return 'Os agentes consultam este código antigo como barberias. A ficha mantém o valor original.';
  return 'Formato aceito pelo filtro dos agentes. Confirme se o código corresponde ao interesse informado.';
}
