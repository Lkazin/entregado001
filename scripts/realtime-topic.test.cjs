const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');

const SECRET = 'test-secret-never-production-'.repeat(3);

function compile(path) {
  return ts.transpileModule(fs.readFileSync(path, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
}

function load(env = {}) {
  const tokens = { exports: {} };
  vm.runInNewContext(compile('src/lib/auth/tokens.ts'), {
    exports: tokens.exports,
    require: (name) => require(name),
    process: { env: { NODE_ENV: 'test', ADMIN_SESSION_SECRET: SECRET, ...env } },
    Buffer,
    console,
  });

  const realtime = { exports: {} };
  vm.runInNewContext(compile('src/lib/logistics/tracking-realtime.ts'), {
    exports: realtime.exports,
    require: (name) => (name === './order-timeline' ? { timelineStoreKey: (id) => id } : require(name)),
    process: { env: { ADMIN_SESSION_SECRET: SECRET, ...env } },
    Buffer,
    console,
    AbortSignal,
    fetch: async () => ({ ok: true }),
  });

  const guards = { exports: {} };
  vm.runInNewContext(compile('src/lib/http/request-guards.ts'), {
    exports: guards.exports,
    require: (name) => {
      if (name === '@/lib/supabase/server') {
        return { supabaseAdmin: { rpc: async () => ({ data: true, error: null }) } };
      }
      return require(name);
    },
    process: { env: {} },
    console,
  });

  const route = { exports: {} };
  vm.runInNewContext(compile('src/app/api/v1/realtime-topic/route.ts'), {
    exports: route.exports,
    require: (name) => {
      if (name === 'next/server') {
        return {
          NextRequest: class {},
          NextResponse: {
            json: (body, options = {}) => ({ body, status: options.status || 200, headers: options.headers || {} }),
            next: () => ({ headers: { set() {} } }),
          },
        };
      }
      if (name === '@/lib/auth/tokens') return tokens.exports;
      if (name === '@/lib/logistics/tracking-realtime') return realtime.exports;
      if (name === '@/lib/http/request-guards') return guards.exports;
      return require(name);
    },
    process: { env: { ADMIN_SESSION_SECRET: SECRET } },
    console,
  });

  return { tokens: tokens.exports, realtime: realtime.exports, route: route.exports };
}

function loadWithRoute(overrides) {
  const base = load();
  const route = { exports: {} };
  vm.runInNewContext(compile('src/app/api/v1/realtime-topic/route.ts'), {
    exports: route.exports,
    require: (name) => {
      if (name === 'next/server') {
        return {
          NextRequest: class {},
          NextResponse: {
            json: (body, options = {}) => ({ body, status: options.status || 200, headers: options.headers || {} }),
            next: () => ({ headers: { set() {} } }),
          },
        };
      }
      if (name === '@/lib/auth/tokens') return base.tokens;
      if (name === '@/lib/logistics/tracking-realtime') return overrides?.realtime?.exports ?? base.realtime;
      if (name === '@/lib/http/request-guards') {
        return { corsHeadersFor: () => ({}), genericRateLimit: async () => {}, RateLimitError: class extends Error {} };
      }
      return require(name);
    },
    process: { env: { ADMIN_SESSION_SECRET: SECRET } },
    console,
  });
  return route.exports;
}

function request(headers = {}) {
  const map = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    headers: { get: (name) => map.get(String(name).toLowerCase()) ?? null },
    cookies: { get: () => null },
    nextUrl: new URL('https://shop.test/api/v1/realtime-topic'),
  };
}

test('entregador autenticado recebe o tópico opaco da própria loja', async () => {
  const { tokens, realtime, route } = load();
  const token = tokens.signDriverToken({ driverId: 'd1', membershipId: 'm1', storeId: 'store_bella_pizza' });
  const res = await route.GET(request({ 'x-session-token': token }));
  assert.equal(res.status, 200);
  assert.equal(res.body.topic, realtime.logisticsTopic('store_bella_pizza'));
  assert.match(res.body.topic, /^logistics:[a-f0-9]{64}$/);
  assert.ok(!res.body.topic.includes('store_bella_pizza'), 'não expõe o id da loja');
});

test('sem token ou com token inválido o tópico não é revelado', async () => {
  const { route } = load();
  for (const headers of [{}, { 'x-session-token': 'abc' }, { authorization: 'Bearer nope' }]) {
    const res = await route.GET(request(headers));
    assert.equal(res.status, 401);
    assert.equal(res.body.topic, undefined);
  }
});

test('lojista com sessão válida recebe o mesmo tópico via POST', async () => {
  const { tokens, realtime, route } = load();
  const res = await route.POST(request({ 'x-admin-token': tokens.signAdminToken('store_bella_pizza') }));
  assert.equal(res.status, 200);
  assert.equal(res.body.topic, realtime.logisticsTopic('store_bella_pizza'));
});

test('POST sem sessão de lojista é recusado', async () => {
  const { route } = load();
  const res = await route.POST(request({}));
  assert.equal(res.status, 401);
});

test('tópico muda entre lojas e é estável para a mesma loja', () => {
  const { realtime } = load();
  const a = realtime.logisticsTopic('store_a');
  assert.equal(a, realtime.logisticsTopic('store_a'));
  assert.notEqual(a, realtime.logisticsTopic('store_b'));
  assert.notEqual(a, realtime.trackingTopic('store_a', 'o1', 'a1'));
});

test('sem segredo de realtime configurado o endpoint falha fechado', async () => {
  // Token de entregador válido, mas o segredo que gera o tópico não existe:
  // o app não pode receber um tópico (nem uma sessão) sem essa configuração.
  const { tokens, route } = load();
  const token = tokens.signDriverToken({ driverId: 'd1', membershipId: 'm1', storeId: 'store_bella_pizza' });
  const brokenRealtime = { exports: { logisticsTopic: () => { throw new Error('Realtime configuration unavailable'); }, trackingTopic: () => '' } };
  const res = await loadWithRoute({ realtime: brokenRealtime }).GET(request({ 'x-session-token': token }));
  assert.equal(res.status, 503);
  assert.equal(res.body.topic, undefined);
});
