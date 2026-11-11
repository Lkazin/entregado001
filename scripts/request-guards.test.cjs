const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');

function loadGuards(env = {}) {
  const source = ts.transpileModule(
    fs.readFileSync('src/lib/http/request-guards.ts', 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }
  ).outputText;

  const rpcCalls = [];
  let rpcResult = { data: true, error: null };

  const context = {
    exports: {},
    console,
    process: { env: { ...env } },
    require: (name) => {
      if (name === 'crypto') return require('node:crypto');
      if (name === '@/lib/supabase/server') {
        return {
          supabaseAdmin: {
            rpc: async (fn, args) => {
              rpcCalls.push({ fn, args });
              return rpcResult;
            },
          },
        };
      }
      return {};
    },
  };

  vm.runInNewContext(source, context);
  return {
    mod: context.exports,
    rpcCalls,
    setRpc: (value) => { rpcResult = value; },
  };
}

function requestWithOrigin(origin) {
  return { headers: { get: (name) => (name.toLowerCase() === 'origin' ? origin : null) } };
}

test('origem do app do entregador (capacitor) é aceita', () => {
  const { mod } = loadGuards();
  const headers = mod.corsHeadersFor(requestWithOrigin('capacitor://localhost'));
  assert.equal(headers['Access-Control-Allow-Origin'], 'capacitor://localhost');
  assert.equal(headers.Vary, 'Origin');
});

test('site da loja é aceito e a resposta não usa "*"', () => {
  const { mod } = loadGuards();
  const headers = mod.corsHeadersFor(requestWithOrigin('https://entregado001-oe6y.vercel.app'));
  assert.equal(headers['Access-Control-Allow-Origin'], 'https://entregado001-oe6y.vercel.app');
  assert.notEqual(headers['Access-Control-Allow-Origin'], '*');
});

test('origem desconhecida não recebe Allow-Origin e é recusada', () => {
  const { mod } = loadGuards();
  const req = requestWithOrigin('https://site-malicioso.example');
  assert.equal(mod.isOriginAllowed(req), false);
  assert.equal(mod.corsHeadersFor(req)['Access-Control-Allow-Origin'], undefined);
});

test('requisição sem Origin (app nativo/server-to-server) não é bloqueada', () => {
  const { mod } = loadGuards();
  assert.equal(mod.isOriginAllowed(requestWithOrigin(null)), true);
});

test('ALLOWED_ORIGINS do ambiente amplia a lista', () => {
  const { mod } = loadGuards({ ALLOWED_ORIGINS: 'https://loja-do-cliente.com' });
  assert.equal(mod.isOriginAllowed(requestWithOrigin('https://loja-do-cliente.com')), true);
});

test('rate limit consome a RPC existente e barra quando estoura', async () => {
  const { mod, rpcCalls, setRpc } = loadGuards();
  const req = {
    headers: {
      get: (name) => {
        if (name.toLowerCase() === 'x-forwarded-for') return '203.0.113.9, 10.0.0.1';
        return null;
      },
    },
  };
  await mod.orderCreationRateLimit(req, 'store_bella_pizza', '(51) 99999-8888');
  assert.equal(rpcCalls.length, 3, 'ip, telefone e loja');
  assert.ok(rpcCalls.every((call) => call.fn === 'driver_auth_consume_limit'));
  assert.ok(rpcCalls.every((call) => /^[a-f0-9]{64}$/.test(call.args.p_key)), 'chave sempre com hash');

  setRpc({ data: false, error: null });
  await assert.rejects(
    () => mod.orderCreationRateLimit(req, 'store_bella_pizza', '(51) 99999-8888'),
    (error) => error.status === 429 && error.code === 'RATE_LIMITED'
  );
});

test('falha da RPC de rate limit falha fechado', async () => {
  const { mod, setRpc } = loadGuards();
  setRpc({ data: null, error: { message: 'db down' } });
  const req = { headers: { get: () => null } };
  await assert.rejects(
    () => mod.genericRateLimit(req, 'test', 5, 60),
    (error) => error.status === 503 && error.code === 'RATE_LIMIT_UNAVAILABLE'
  );
});
