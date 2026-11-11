const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');

const SECRET = 'segredo-de-teste-com-mais-de-32-caracteres!!';

function base64Url(input) {
  return Buffer.from(input).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function makeToken({ payload, secret = SECRET, prefix = 'adm_v1', rawSignature } = {}) {
  const body = base64Url(JSON.stringify(payload));
  const signature =
    rawSignature || base64Url(crypto.createHmac('sha256', secret).update(`${prefix}.${body}`).digest());
  return `${prefix}.${body}.${signature}`;
}

const futurePayload = () => ({
  role: 'admin',
  storeId: 'store_bella_pizza',
  iat: Date.now(),
  exp: Date.now() + 60_000,
});

function loadEdge(env = {}) {
  const source = ts.transpileModule(fs.readFileSync('src/lib/auth/admin-token-edge.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;

  const context = {
    exports: {},
    process: { env: { ADMIN_SESSION_SECRET: SECRET, ...env } },
    atob: (value) => Buffer.from(value, 'base64').toString('binary'),
    btoa: (value) => Buffer.from(value, 'binary').toString('base64'),
    TextEncoder,
    TextDecoder,
    crypto: crypto.webcrypto,
  };
  vm.runInNewContext(source, context);
  return context.exports;
}

test('token válido de admin é aceito e devolve a loja', async () => {
  const { verifyAdminTokenEdge } = loadEdge();
  const result = await verifyAdminTokenEdge(makeToken({ payload: futurePayload() }));
  assert.equal(result.valid, true);
  assert.equal(result.storeId, 'store_bella_pizza');
});

test('assinatura adulterada é recusada', async () => {
  const { verifyAdminTokenEdge } = loadEdge();
  const token = makeToken({ payload: futurePayload() });
  const parts = token.split('.');
  const tampered = `${parts[0]}.${parts[1]}.${base64Url('assinatura-falsa')}`;
  assert.equal((await verifyAdminTokenEdge(tampered)).valid, false);
});

test('payload trocado mantendo a assinatura antiga é recusado', async () => {
  const { verifyAdminTokenEdge } = loadEdge();
  const original = makeToken({ payload: futurePayload() });
  const [, , signature] = original.split('.');
  const forgedPayload = base64Url(JSON.stringify({ ...futurePayload(), storeId: 'outra_loja' }));
  assert.equal((await verifyAdminTokenEdge(`adm_v1.${forgedPayload}.${signature}`)).valid, false);
});

test('token expirado é recusado', async () => {
  const { verifyAdminTokenEdge } = loadEdge();
  const expired = makeToken({ payload: { ...futurePayload(), exp: Date.now() - 1000 } });
  assert.equal((await verifyAdminTokenEdge(expired)).valid, false);
});

test('prefixo de entregador não abre o painel da loja', async () => {
  const { verifyAdminTokenEdge } = loadEdge();
  const driverToken = makeToken({ payload: { ...futurePayload(), role: 'driver' }, prefix: 'drv_v1' });
  assert.equal((await verifyAdminTokenEdge(driverToken)).valid, false);
});

test('sem segredo configurado nada é aceito', async () => {
  const { verifyAdminTokenEdge } = loadEdge({ ADMIN_SESSION_SECRET: '' });
  assert.equal((await verifyAdminTokenEdge(makeToken({ payload: futurePayload() }))).valid, false);
});

test('segredo curto é recusado como no servidor Node', async () => {
  const { verifyAdminTokenEdge } = loadEdge({ ADMIN_SESSION_SECRET: 'curto' });
  const token = makeToken({ payload: futurePayload(), secret: 'curto' });
  assert.equal((await verifyAdminTokenEdge(token)).valid, false);
});

test('token vazio ou malformado é recusado sem exceção', async () => {
  const { verifyAdminTokenEdge } = loadEdge();
  for (const value of ['', null, undefined, 'abc', 'adm_v1.x', 'adm_v1.x.y.z']) {
    assert.equal((await verifyAdminTokenEdge(value)).valid, false);
  }
});
