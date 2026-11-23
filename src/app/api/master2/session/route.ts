import { createHash, randomBytes } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase/server';
import {
  MASTER2_COOKIE, MASTER2_SESSION_SECONDS, equalDigest, isMaster2Pin, master2Configured,
  pinDigest, readMaster2Pin, recoveryDigest, generateRecoveryCode, verifyRecoverySecret,
  signMaster2Session, verifyMaster2Session,
} from '@/lib/auth/master2';

export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store' };
const reply = (body: object, status = 200) => NextResponse.json(body, { status, headers });
const cookie = { httpOnly: true, sameSite: 'strict' as const, secure: process.env.NODE_ENV === 'production', path: '/api/master2' };

function sameOrigin(req: NextRequest) {
  return req.headers.get('origin') === req.nextUrl.origin && req.headers.get('sec-fetch-site') !== 'cross-site';
}

async function authenticate(req: NextRequest, change: boolean) {
  if (!sameOrigin(req)) return reply({ error: 'Origem não autorizada.' }, 403);
  if (!master2Configured()) return reply({ error: 'Master 2 indisponível neste painel.' }, 404);

  try {
    if (change && !await verifyMaster2Session(req.cookies.get(MASTER2_COOKIE)?.value)) {
      return reply({ error: 'Entre novamente para trocar o PIN.' }, 401);
    }
    const ip = req.headers.get('x-real-ip') || req.headers.get('x-forwarded-for')?.split(',').at(-1)?.trim() || 'unknown';
    const { data: allowed, error: limitError } = await supabaseAdmin.rpc('driver_auth_consume_limit', {
      p_key: createHash('sha256').update('master2:pin:' + ip).digest('hex'),
      p_limit: 5,
      p_window_seconds: 900,
    });
    if (limitError) throw limitError;
    if (allowed !== true) return reply({ error: 'Muitas tentativas. Aguarde 15 minutos.' }, 429);

    const body = await req.json().catch(() => ({}));
    const current = await readMaster2Pin();
    if (!isMaster2Pin(body.password) || !equalDigest(pinDigest(body.password), current.digest)) {
      return reply({ error: 'PIN do Master 2 incorreto.' }, 401);
    }
    let digest = current.digest;
    let newRecoveryCode: string | null = null;
    if (change) {
      if (!isMaster2Pin(body.newPin) || body.newPin === body.password) {
        return reply({ error: 'Escolha um PIN diferente, com até seis dígitos.' }, 400);
      }
      digest = pinDigest(body.newPin);
      newRecoveryCode = generateRecoveryCode();
      const recDigest = recoveryDigest(newRecoveryCode);

      const table = supabaseAdmin.from('master2_credentials');
      let result = current.stored
        ? await table.update({ pin_digest: digest, recovery_digest: recDigest }).eq('id', 'master2').eq('pin_digest', current.digest).select('id')
        : await table.insert({ id: 'master2', pin_digest: digest, recovery_digest: recDigest }).select('id');

      if (result.error && (result.error as { code?: string }).code === '42703') {
        result = current.stored
          ? await table.update({ pin_digest: digest }).eq('id', 'master2').eq('pin_digest', current.digest).select('id')
          : await table.insert({ id: 'master2', pin_digest: digest }).select('id');
        newRecoveryCode = null;
      }

      if (result.error || result.data?.length !== 1) return reply({ error: 'Não foi possível confirmar a troca. Entre novamente e tente de novo.' }, 409);
    }

    const response = reply({ authenticated: true, ...(newRecoveryCode ? { recoveryCode: newRecoveryCode } : {}) });
    response.cookies.set(MASTER2_COOKIE, signMaster2Session(digest), { ...cookie, maxAge: MASTER2_SESSION_SECONDS });
    return response;
  } catch {
    return reply({ error: 'Não foi possível validar o PIN agora.' }, 503);
  }
}

async function handleRecovery(req: NextRequest) {
  if (!sameOrigin(req)) return reply({ error: 'Origem não autorizada.' }, 403);
  if (!master2Configured()) return reply({ error: 'Master 2 indisponível neste painel.' }, 404);

  try {
    const ip = req.headers.get('x-real-ip') || req.headers.get('x-forwarded-for')?.split(',').at(-1)?.trim() || 'unknown';
    const { data: allowed, error: limitError } = await supabaseAdmin.rpc('driver_auth_consume_limit', {
      p_key: createHash('sha256').update('master2:recovery:' + ip).digest('hex'),
      p_limit: 5,
      p_window_seconds: 900,
    });
    if (limitError) throw limitError;
    if (allowed !== true) return reply({ error: 'Muitas tentativas de recuperação. Aguarde 15 minutos.' }, 429);

    const body = await req.json().catch(() => ({}));
    const newPin = body?.newPin;
    const recoveryCode = body?.recoveryCode;

    if (!isMaster2Pin(newPin)) {
      return reply({ error: 'O novo PIN deve conter de 1 a 6 dígitos numéricos.' }, 400);
    }

    const current = await readMaster2Pin();
    const authorized = verifyRecoverySecret(recoveryCode, current.recoveryDigest);
    if (!authorized) {
      return reply({ error: 'Código de recuperação inválido.' }, 401);
    }

    const digest = pinDigest(newPin);
    const generatedCode = generateRecoveryCode();
    const recDigest = recoveryDigest(generatedCode);
    const table = supabaseAdmin.from('master2_credentials');

    let result = current.stored
      ? await table.update({ pin_digest: digest, recovery_digest: recDigest }).eq('id', 'master2').select('id')
      : await table.insert({ id: 'master2', pin_digest: digest, recovery_digest: recDigest }).select('id');

    let issuedCode: string | null = generatedCode;
    if (result.error && (result.error as { code?: string }).code === '42703') {
      result = current.stored
        ? await table.update({ pin_digest: digest }).eq('id', 'master2').select('id')
        : await table.insert({ id: 'master2', pin_digest: digest }).select('id');
      issuedCode = null;
    }

    if (result.error || result.data?.length !== 1) {
      return reply({ error: 'Não foi possível redefinir o PIN no banco.' }, 409);
    }

    const response = reply({
      success: true,
      authenticated: true,
      message: 'PIN do Master 2 redefinido com sucesso.',
      ...(issuedCode ? { recoveryCode: issuedCode } : {}),
    });
    response.cookies.set(MASTER2_COOKIE, signMaster2Session(digest), { ...cookie, maxAge: MASTER2_SESSION_SECONDS });
    return response;
  } catch {
    return reply({ error: 'Não foi possível processar a recuperação agora.' }, 503);
  }
}

export async function GET(req: NextRequest) {
  const authenticated = await verifyMaster2Session(req.cookies.get(MASTER2_COOKIE)?.value);
  return reply({ authenticated }, authenticated ? 200 : 401);
}
export const POST = (req: NextRequest) => authenticate(req, false);
export const PATCH = (req: NextRequest) => authenticate(req, true);
export const PUT = (req: NextRequest) => handleRecovery(req);
export function DELETE(req: NextRequest) {
  if (!sameOrigin(req)) return reply({ error: 'Origem não autorizada.' }, 403);
  const response = reply({ authenticated: false });
  response.cookies.set(MASTER2_COOKIE, '', { ...cookie, maxAge: 0 });
  return response;
}
