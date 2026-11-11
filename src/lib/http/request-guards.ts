import crypto from 'crypto';
import { NextRequest } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase/server';

/**
 * CORS compartilhado entre a Loja Modelo e o Painel do Entregador.
 *
 * O app do entregador (Capacitor/Android) chama esta API a partir de origens
 * próprias: capacitor://localhost, https://localhost e o site do painel.
 * Uma lista explícita substitui o "*" anterior, que era inválido junto de
 * Allow-Credentials e permitia qualquer site consumir a API.
 */

const DEFAULT_ALLOWED_ORIGINS = [
  'https://entregado001-oe6y.vercel.app',
  'https://painel-moto-three.vercel.app',
  'capacitor://localhost',
  'ionic://localhost',
  'https://localhost',
  'http://localhost',
  'http://localhost:3000',
  'http://localhost:3001',
  'http://localhost:4173',
  'http://localhost:4188',
  'http://127.0.0.1:3000',
  'http://127.0.0.1:4173',
  'http://127.0.0.1:4188',
];

function allowedOrigins(): string[] {
  const extra = (process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map(value => value.trim())
    .filter(Boolean);
  return [...DEFAULT_ALLOWED_ORIGINS, ...extra];
}

/** Origem que o navegador vai aceitar, ou null quando não é permitida. */
export function resolveAllowedOrigin(req: NextRequest | { headers: { get(name: string): string | null } }): string | null {
  const origin = req.headers.get('origin');
  if (!origin) return null;
  return allowedOrigins().includes(origin) ? origin : null;
}

export function isOriginAllowed(req: NextRequest | { headers: { get(name: string): string | null } }): boolean {
  const origin = req.headers.get('origin');
  // Requisição sem Origin (app nativo, curl, server-to-server) não é CORS.
  if (!origin) return true;
  return allowedOrigins().includes(origin);
}

/**
 * Cabeçalhos CORS para a resposta. Sem Allow-Credentials: a autenticação é por
 * header (x-admin-token / x-account-session), não por cookie de sessão cruzado.
 */
export function corsHeadersFor(req: NextRequest | { headers: { get(name: string): string | null } }): Record<string, string> {
  const origin = resolveAllowedOrigin(req);
  const headers: Record<string, string> = {
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers':
      'Content-Type, Authorization, x-store-id, x-admin-token, x-account-session, x-session-token, x-driver-id, x-invite-code, x-device-fingerprint, x-idempotency-key, x-requested-with',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
  };
  if (origin) headers['Access-Control-Allow-Origin'] = origin;
  return headers;
}

export class RateLimitError extends Error {
  constructor(public status = 429, public code = 'RATE_LIMITED') {
    super('Muitas tentativas. Aguarde alguns minutos.');
    this.name = 'RateLimitError';
  }
}

function clientIp(req: NextRequest): string {
  return (req.headers.get('x-forwarded-for') || 'unknown').split(',')[0].trim();
}

/**
 * Consome o limite usando a mesma RPC já usada pelo login (driver_auth_consume_limit).
 * Cada balde é identificado por uma chave com hash SHA-256.
 */
async function consume(key: string, limit: number, windowSeconds: number): Promise<boolean> {
  const { data, error } = await supabaseAdmin.rpc('driver_auth_consume_limit', {
    p_key: crypto.createHash('sha256').update(key).digest('hex'),
    p_limit: limit,
    p_window_seconds: windowSeconds,
  });
  if (error) throw new RateLimitError(503, 'RATE_LIMIT_UNAVAILABLE');
  return data === true;
}

/**
 * Limite de criação de pedidos. Protege o arquivo de pedidos (reescrito inteiro
 * a cada mudança) e garante que o entregador não receba ofertas duplicadas ou
 * geradas por bot.
 */
export async function orderCreationRateLimit(req: NextRequest, storeId: string, phone: string): Promise<void> {
  const ip = clientIp(req);
  const phoneDigits = phone.replace(/\D/g, '').slice(-11) || 'sem-telefone';
  const buckets: Array<[string, number, number]> = [
    [`order:ip:${storeId}:${ip}`, 20, 600],
    [`order:phone:${storeId}:${phoneDigits}`, 8, 600],
    [`order:store:${storeId}`, 120, 600],
  ];
  for (const [key, limit, window] of buckets) {
    if (!(await consume(key, limit, window))) throw new RateLimitError();
  }
}

/** Limite genérico para rotas de escrita que alimentam o entregador. */
export async function genericRateLimit(req: NextRequest, scope: string, limit = 60, windowSeconds = 60): Promise<void> {
  const ip = clientIp(req);
  if (!(await consume(`${scope}:${ip}`, limit, windowSeconds))) throw new RateLimitError();
}
