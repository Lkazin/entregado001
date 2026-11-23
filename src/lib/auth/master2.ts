import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { supabaseAdmin } from '@/lib/supabase/server';

export const MASTER2_COOKIE = 'novaes_master2_session';
export const MASTER2_SESSION_SECONDS = 86400;
export const isMaster2Pin = (value: unknown): value is string => typeof value === 'string' && /^[0-9]{1,6}$/.test(value);
export function master2Configured() {
  return process.env.NOVAESWEB_KIT_LAB_ENABLED === 'true' && !!process.env.NOVAESWEB_KIT_LAB_STORE_ID;
}

function mac(value: string) {
  const secret = process.env.ADMIN_SESSION_SECRET;
  if (!secret || secret.length < 32) throw new Error('Sessão indisponível.');
  return createHmac('sha256', secret).update(value).digest('hex');
}
export const pinDigest = (pin: string) => mac('master2:pin:' + pin);
export function equalDigest(a: string, b: string) {
  return /^[a-f0-9]{64}$/.test(a) && /^[a-f0-9]{64}$/.test(b) && timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}

export function normalizeRecoveryCode(value: string): string {
  return value.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export const recoveryDigest = (code: string) => mac('master2:recovery:' + normalizeRecoveryCode(code));

export function generateRecoveryCode(): string {
  const hex = randomBytes(8).toString('hex').toUpperCase();
  return `NW-${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}`;
}

function equalPlainSecret(candidate: string, expected: string): boolean {
  const a = createHash('sha256').update(candidate).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

export async function readMaster2Pin() {
  const { data, error } = await supabaseAdmin.from('master2_credentials').select('pin_digest, recovery_digest').eq('id', 'master2').maybeSingle();
  if (error) {
    if (error.code === '42703') {
      const legacy = await supabaseAdmin.from('master2_credentials').select('pin_digest').eq('id', 'master2').maybeSingle();
      if (legacy.error) throw legacy.error;
      if (legacy.data) return { digest: legacy.data.pin_digest as string, stored: true, recoveryDigest: null as string | null };
    } else {
      throw error;
    }
  }
  if (data) {
    return {
      digest: data.pin_digest as string,
      stored: true,
      recoveryDigest: typeof (data as { recovery_digest?: unknown }).recovery_digest === 'string'
        ? ((data as { recovery_digest: string }).recovery_digest)
        : null,
    };
  }
  const initial = process.env.MASTER2_INITIAL_PIN;
  if (!isMaster2Pin(initial)) throw new Error('PIN indisponível.');
  return { digest: pinDigest(initial), stored: false, recoveryDigest: null as string | null };
}

export function verifyRecoverySecret(candidateRaw: unknown, storedRecoveryDigest: string | null): boolean {
  if (typeof candidateRaw !== 'string') return false;
  const trimmed = candidateRaw.trim();
  if (trimmed.length < 8) return false;

  if (storedRecoveryDigest && equalDigest(recoveryDigest(trimmed), storedRecoveryDigest)) {
    return true;
  }

  const envRecoveryKey = (process.env.MASTER2_RECOVERY_KEY || '').trim();
  if (envRecoveryKey.length >= 16 && equalPlainSecret(trimmed, envRecoveryKey)) {
    return true;
  }
  return false;
}

export function signMaster2Session(digest: string) {
  const expiry = String(Date.now() + MASTER2_SESSION_SECONDS * 1000);
  return expiry + '.' + mac('master2:session:' + expiry + ':' + digest);
}
export async function verifyMaster2Session(token?: string) {
  if (!master2Configured() || !token || !/^\d{13}\.[a-f0-9]{64}$/.test(token)) return false;
  const [expiry, signature] = token.split('.');
  if (Number(expiry) <= Date.now()) return false;
  try {
    const { digest } = await readMaster2Pin();
    return equalDigest(signature, mac('master2:session:' + expiry + ':' + digest));
  } catch { return false; }
}
