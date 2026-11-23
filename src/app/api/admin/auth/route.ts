import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase/server';
import crypto from 'node:crypto';
import {
  ADMIN_COOKIE_NAME,
  signAdminToken,
  verifyAdminRequest,
} from '@/lib/auth/tokens';

export const dynamic = 'force-dynamic';

const attemptsByIp = new Map<string, { count: number; resetAt: number }>();

function getClientIp(req: NextRequest): string {
  return (
    req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    req.headers.get('x-real-ip') ||
    'local'
  );
}

function macPin(pin: string): string {
  const secret = process.env.ADMIN_SESSION_SECRET || 'default-fallback-session-secret-min32chars';
  return crypto.createHmac('sha256', secret).update('admin:pin:' + pin).digest('hex');
}

function normalizeRecovery(code: string): string {
  return code.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function macRecovery(code: string): string {
  const secret = process.env.ADMIN_SESSION_SECRET || 'default-fallback-session-secret-min32chars';
  return crypto.createHmac('sha256', secret).update('admin:recovery:' + normalizeRecovery(code)).digest('hex');
}

function generateMerchantRecoveryCode(): string {
  const hex = crypto.randomBytes(8).toString('hex').toUpperCase();
  return `NW-${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}`;
}

async function getStoredAdminCredentials() {
  try {
    const { data, error } = await supabaseAdmin
      .from('admin_credentials')
      .select('pin_digest, recovery_digest')
      .eq('id', 'merchant')
      .maybeSingle();

    if (error || !data) return null;
    return {
      pinDigest: data.pin_digest as string,
      recoveryDigest: typeof data.recovery_digest === 'string' ? data.recovery_digest : null,
    };
  } catch {
    return null;
  }
}

export async function GET(req: NextRequest) {
  const check = verifyAdminRequest(req);
  if (!check.valid) {
    return NextResponse.json({ success: false, authenticated: false }, { status: 401 });
  }
  return NextResponse.json({
    success: true,
    authenticated: true,
    storeId: check.storeId,
  });
}

export async function POST(req: NextRequest) {
  try {
    const ip = getClientIp(req);
    const { data: allowed, error: limitError } = await supabaseAdmin.rpc('driver_auth_consume_limit', {
      p_key: crypto.createHash('sha256').update('admin:' + ip).digest('hex'),
      p_limit: 10,
      p_window_seconds: 900,
    });
    if (limitError) return NextResponse.json({ success: false, error: 'Não foi possível validar o acesso agora.' }, { status: 503 });
    if (allowed !== true) return NextResponse.json({ success: false, error: 'Muitas tentativas. Aguarde 15 minutos.' }, { status: 429 });

    const now = Date.now();
    const record = attemptsByIp.get(ip);

    if (record && now < record.resetAt && record.count >= 10) {
      return NextResponse.json(
        {
          success: false,
          error: 'Muitas tentativas incorretas. Aguarde 1 minuto e tente novamente.',
        },
        { status: 429 }
      );
    }

    const body = await req.json().catch(() => ({}));
    const candidatePin = String(body?.pin || '').trim();

    const stored = await getStoredAdminCredentials();
    const envPin = (process.env.ADMIN_ACCESS_PIN || '').trim();

    let matched = false;
    if (stored?.pinDigest) {
      const candidateDigest = macPin(candidatePin);
      if (candidateDigest === stored.pinDigest) {
        matched = true;
      }
    } else if (envPin) {
      if (candidatePin === envPin) {
        matched = true;
      }
    }

    if (!matched) {
      const nextCount = record && now < record.resetAt ? record.count + 1 : 1;
      attemptsByIp.set(ip, { count: nextCount, resetAt: now + 60_000 });
      return NextResponse.json(
        {
          success: false,
          error: 'Código de acesso incorreto. Tente novamente.',
        },
        { status: 401 }
      );
    }

    attemptsByIp.delete(ip);
    const token = signAdminToken();

    const response = NextResponse.json({
      success: true,
      authenticated: true,
      token,
    });

    response.cookies.set(ADMIN_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      path: '/',
      maxAge: 60 * 60 * 24, // 24h
    });

    return response;
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err?.message || 'Erro interno na autenticação.' },
      { status: 500 }
    );
  }
}

export async function PUT(req: NextRequest) {
  try {
    const ip = getClientIp(req);
    const { data: allowed, error: limitError } = await supabaseAdmin.rpc('driver_auth_consume_limit', {
      p_key: crypto.createHash('sha256').update('admin:recovery:' + ip).digest('hex'),
      p_limit: 5,
      p_window_seconds: 900,
    });
    if (limitError) return NextResponse.json({ success: false, error: 'Não foi possível validar a recuperação agora.' }, { status: 503 });
    if (allowed !== true) return NextResponse.json({ success: false, error: 'Muitas tentativas de recuperação. Aguarde 15 minutos.' }, { status: 429 });

    const body = await req.json().catch(() => ({}));
    const newPin = String(body?.newPin || '').trim();
    const recoveryCode = String(body?.recoveryCode || '').trim();

    if (!/^\d{6}$/.test(newPin)) {
      return NextResponse.json({ success: false, error: 'O novo PIN deve conter exatamente 6 números.' }, { status: 400 });
    }

    const stored = await getStoredAdminCredentials();
    const envRecoveryKey = (process.env.ADMIN_RECOVERY_KEY || '').trim();
    const candidateDigest = macRecovery(recoveryCode);

    let isAuthorized = false;
    if (stored?.recoveryDigest && candidateDigest === stored.recoveryDigest) {
      isAuthorized = true;
    } else if (envRecoveryKey && recoveryCode === envRecoveryKey) {
      isAuthorized = true;
    }

    if (!isAuthorized) {
      return NextResponse.json({ success: false, error: 'Código de recuperação ou chave mestre incorreta.' }, { status: 401 });
    }

    const newPinDigest = macPin(newPin);
    const nextRecoveryCode = generateMerchantRecoveryCode();
    const nextRecoveryDigest = macRecovery(nextRecoveryCode);

    const { error: upsertErr } = await supabaseAdmin.from('admin_credentials').upsert({
      id: 'merchant',
      pin_digest: newPinDigest,
      recovery_digest: nextRecoveryDigest,
      updated_at: new Date().toISOString(),
    });

    if (upsertErr) {
      return NextResponse.json({ success: false, error: 'Não foi possível gravar as novas credenciais no Supabase.' }, { status: 500 });
    }

    const token = signAdminToken();
    const response = NextResponse.json({
      success: true,
      authenticated: true,
      message: 'PIN do lojista redefinido com sucesso.',
      token,
      newRecoveryCode: nextRecoveryCode,
    });

    response.cookies.set(ADMIN_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      path: '/',
      maxAge: 60 * 60 * 24,
    });

    return response;
  } catch (err: any) {
    return NextResponse.json({ success: false, error: err?.message || 'Erro na recuperação de senha.' }, { status: 500 });
  }
}

export async function DELETE() {
  const response = NextResponse.json({ success: true, authenticated: false });
  response.cookies.delete(ADMIN_COOKIE_NAME);
  return response;
}
