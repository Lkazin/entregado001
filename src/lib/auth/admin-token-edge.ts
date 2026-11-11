/**
 * Verificação do token de admin compatível com o Edge Runtime (middleware).
 *
 * src/lib/auth/tokens.ts usa node:crypto e é exclusivo do servidor Node.
 * Aqui a mesma assinatura HMAC-SHA256 (prefixo "adm_v1") é validada com
 * WebCrypto, sem duplicar o formato do token.
 */

export const ADMIN_COOKIE_NAME = 'novaes_admin_token';
const PREFIX = 'adm_v1';

function base64UrlToBytes(input: string): Uint8Array {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  const binary = atob(normalized + pad);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function hmac(secret: string, message: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message));
  return new Uint8Array(signature);
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export interface AdminTokenCheck {
  valid: boolean;
  storeId?: string;
}

/** Valida o token de admin. Mesmo algoritmo de src/lib/auth/tokens.ts. */
export async function verifyAdminTokenEdge(
  token?: string | null,
  secret = process.env.ADMIN_SESSION_SECRET
): Promise<AdminTokenCheck> {
  if (!token || typeof token !== 'string' || !secret || secret.length < 32) return { valid: false };
  const parts = token.trim().split('.');
  if (parts.length !== 3 || parts[0] !== PREFIX) return { valid: false };
  const [, payloadB64, sigB64] = parts;
  const expected = bytesToBase64Url(await hmac(secret, `${PREFIX}.${payloadB64}`));
  if (!timingSafeEqual(sigB64, expected)) return { valid: false };
  try {
    const payload = JSON.parse(new TextDecoder().decode(base64UrlToBytes(payloadB64)));
    if (!payload || payload.role !== 'admin') return { valid: false };
    if (typeof payload.exp !== 'number' || Date.now() > payload.exp) return { valid: false };
    const storeId = typeof payload.storeId === 'string' ? payload.storeId.trim() : '';
    if (!storeId) return { valid: false };
    return { valid: true, storeId };
  } catch {
    return { valid: false };
  }
}
