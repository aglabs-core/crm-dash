/** Display labels only; the stored product key remains stable for integrations. */
const labels: Record<string, string> = {
  localsite: 'Desenvolvimento web',
  'local-site': 'Desenvolvimento web',
  desenvolvimento_web: 'Desenvolvimento web',
  'desenvolvimento-web': 'Desenvolvimento web',
  'desenvolvimento web': 'Desenvolvimento web',
  barberias: 'Barberias',
  barberpro: 'Barberias',
  aglabs: 'AG LABS institucional',
  'aglabs-app': 'AG LABS App',
  mecard: 'MeCard',
  viajeki: 'Viajeki',
  members: 'Members',
  vibekit: 'VibeKit',
  atendente_ia: 'Atendente de IA',
  'sem produto': 'Produto a definir',
};

export function productLabel(product: string): string {
  const key = product.trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(labels, key) ? labels[key] : product;
}

// Chaves históricas podem ter a mesma apresentação, mas o filtro da tela
// compara o valor literal. Preservar a diferença sem escolher uma delas.
export function productOptionLabel(product: string) {
  const label = productLabel(product);
  return label === product ? label : label + ' (' + product + ')';
}
