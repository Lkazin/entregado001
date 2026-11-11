import { NextRequest, NextResponse } from 'next/server';
import { verifyDriverToken, verifyAdminRequest } from '@/lib/auth/tokens';
import { logisticsTopic } from '@/lib/logistics/tracking-realtime';
import { corsHeadersFor, genericRateLimit, RateLimitError } from '@/lib/http/request-guards';

export const dynamic = 'force-dynamic';

/**
 * Canal de tempo real do painel-moto.
 *
 * O app do entregador não pode receber o segredo do broadcast (a chave de
 * serviço), então ele pede aqui o tópico opaco da loja dele. O tópico só é
 * revelado a quem já tem sessão de entregador válida — e o broadcast carrega
 * apenas "algo mudou", nunca dados de pedido.
 *
 * GET  → { topic } para o app assinar
 * POST → { topic } usado pelo lojista ao abrir o painel (útil em teste)
 */
function topicFor(storeId: string) {
  try {
    return logisticsTopic(storeId);
  } catch {
    return null;
  }
}

export async function GET(req: NextRequest) {
  const corsHeaders = { ...corsHeadersFor(req), 'Cache-Control': 'no-store, max-age=0' };
  try {
    await genericRateLimit(req, 'realtime-topic', 120, 60);
  } catch (error) {
    if (error instanceof RateLimitError) {
      return NextResponse.json({ success: false, error: error.message }, { status: error.status, headers: corsHeaders });
    }
    throw error;
  }

  const token = req.headers.get('x-session-token') || req.headers.get('authorization')?.replace(/^Bearer\s+/i, '');
  const check = verifyDriverToken(token);
  if (!check.valid) {
    return NextResponse.json({ success: false, error: 'Sessão do entregador inválida.' }, { status: 401, headers: corsHeaders });
  }

  const storeId = check.storeId || req.headers.get('x-store-id') || 'store_bella_pizza';
  const topic = topicFor(storeId);
  if (!topic) {
    return NextResponse.json({ success: false, error: 'Tempo real indisponível.' }, { status: 503, headers: corsHeaders });
  }

  return NextResponse.json(
    {
      success: true,
      topic,
      event: 'updated',
      // O app usa isto para saber que deve refazer a consulta autenticada.
      hint: 'consulte /api/v1/logistics/assignments e /api/v1/logistics/offers',
    },
    { headers: corsHeaders }
  );
}

export async function POST(req: NextRequest) {
  const corsHeaders = { ...corsHeadersFor(req), 'Cache-Control': 'no-store, max-age=0' };
  const admin = verifyAdminRequest(req);
  if (!admin.valid) {
    return NextResponse.json({ success: false, error: 'Acesso restrito ao lojista.' }, { status: 401, headers: corsHeaders });
  }
  const topic = topicFor(admin.storeId || 'store_bella_pizza');
  if (!topic) {
    return NextResponse.json({ success: false, error: 'Tempo real indisponível.' }, { status: 503, headers: corsHeaders });
  }
  return NextResponse.json({ success: true, topic }, { headers: corsHeaders });
}

export async function OPTIONS(req: NextRequest) {
  return new NextResponse(null, { status: 204, headers: corsHeadersFor(req) });
}
