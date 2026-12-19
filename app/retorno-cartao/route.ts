export function GET() {
  return new Response('AG LABS • Consulte o comprovante na Stripe. Você já pode fechar esta janela.', {
    headers: { 'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store','X-Robots-Tag':'noindex' },
  });
}
