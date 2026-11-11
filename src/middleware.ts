import { NextRequest, NextResponse } from 'next/server';
import { ADMIN_COOKIE_NAME, verifyAdminTokenEdge } from '@/lib/auth/admin-token-edge';

/**
 * Porta de entrada do painel da loja.
 *
 * Antes o /admin era servido para qualquer visitante: o HTML, os dados em cache
 * (localStorage) e a tela inteira apareciam sem sessão — a proteção existia só
 * nas rotas de API. Aqui a sessão é exigida antes de renderizar, validando o
 * cookie httpOnly que /api/admin/auth grava no login.
 *
 * Sem sessão, o próprio painel é servido (ele mostra a tela de PIN); quem
 * carrega os dados é que fica bloqueado. Assim o fluxo de login continua igual
 * e nenhum HTML de pedidos chega a um visitante anônimo.
 */
export const config = {
  matcher: ['/admin', '/admin/:path*'],
};

export async function middleware(req: NextRequest) {
  const token = req.cookies.get(ADMIN_COOKIE_NAME)?.value;
  const check = await verifyAdminTokenEdge(token);

  const response = NextResponse.next();
  response.headers.set('Cache-Control', 'no-store, max-age=0');

  if (check.valid) {
    if (check.storeId) response.headers.set('x-admin-store', check.storeId);
    return response;
  }

  // Cookie inválido/expirado não fica no navegador do lojista.
  if (token) response.cookies.delete(ADMIN_COOKIE_NAME);
  response.headers.set('x-admin-session', 'missing');
  return response;
}
