const path = require('path');

/** @type {import('next').NextConfig} */
const nextConfig = {
  outputFileTracingRoot: path.join(__dirname),
  reactStrictMode: true,
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: '**',
      },
    ],
  },
  async headers() {
    return [
      {
        source: '/pedido/:path*',
        headers: [
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
          { key: 'Cache-Control', value: 'private, no-store' },
        ],
      },
      {
        // CORS é resolvido por requisição em src/lib/http/request-guards.ts,
        // com lista explícita de origens (site da loja + app do entregador).
        // Aqui só garantimos o preflight e o Vary: Origin. O antigo
        // Allow-Origin "*" com Allow-Credentials "true" é inválido e amplo demais.
        source: '/api/:path*',
        headers: [
          { key: 'Vary', value: 'Origin' },
          { key: 'Access-Control-Allow-Methods', value: 'GET,DELETE,PATCH,POST,PUT,OPTIONS' },
          { key: 'Access-Control-Allow-Headers', value: 'X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version, Authorization, x-driver-id, x-invite-code, x-store-id, x-device-fingerprint, x-idempotency-key, x-session-token, x-account-session, x-admin-token, apikey' },
          { key: 'Access-Control-Max-Age', value: '600' },
        ],
      },
    ];
  },
};

module.exports = nextConfig;
