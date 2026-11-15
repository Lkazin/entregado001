const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const { fixture, driver, assignment, ACCOUNT_A, STORE_A } = require('./logistics-account.test.cjs');

function compile(file) {
  return ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
}
function moduleAt(file, imports = {}) {
  const exports = {};
  vm.runInNewContext(compile(file), { exports, require: (name) => imports[name] || require(name), Date, JSON, Map, Set, Number, Math, console });
  return exports;
}

const timeline = moduleAt('src/lib/logistics/order-timeline.ts');
const policy = moduleAt('src/lib/logistics/customer-tracking-policy.ts', {
  './order-timeline': timeline,
  '../order-fulfillment': moduleAt('src/lib/order-fulfillment.ts'),
});

test('picked_up mantém mapa do cliente travado e route-start libera o mapa preservando demais dados', async () => {
  const drv = driver('drv-member', 'drv-1');
  const a1 = assignment('asg-1', drv.driverId, STORE_A, {
    id: 'asg-1',
    orderId: 'ord-1',
    orderNumber: '1001',
    status: 'waiting_pickup',
    deliveryFee: 10,
  });
  const a2 = assignment('asg-2', drv.driverId, STORE_A, {
    id: 'asg-2',
    orderId: 'ord-2',
    orderNumber: '1002',
    status: 'waiting_pickup',
    deliveryFee: 12,
  });
  const delivered = assignment('asg-old', drv.driverId, STORE_A, {
    id: 'asg-old',
    orderId: 'ord-0',
    orderNumber: '999',
    status: 'entregue',
    deliveryFee: 8,
  });

  const f = fixture({
    drivers: [drv],
    memberships: [{ membership_id: drv.id, account_id: ACCOUNT_A, driver_id: drv.driverId, store_id: STORE_A }],
    assignments: [a1, a2, delivered],
  });
  f.backing.state.orderProjectionsByStore = {
    [STORE_A]: {
      'ord-1': { id: 'ord-1', orderNumber: 1001, storeId: STORE_A, trackingToken: 'tok-ord-1-strong-secret', status: 'pronto' },
      'ord-2': { id: 'ord-2', orderNumber: 1002, storeId: STORE_A, trackingToken: 'tok-ord-2-strong-secret', status: 'pronto' },
    },
  };

  // 1. Confirma retirada no balcão -> status picked_up, mas rota ainda NÃO iniciada
  const pickup = await f.post('pickup-confirm', { assignmentIds: ['asg-1', 'asg-2'] }, 'a', f.driverHeaders(drv));
  assert.equal(pickup.status, 200, JSON.stringify(pickup.body));
  assert.equal(f.stored().assignments.find((a) => a.id === 'asg-1').status, 'picked_up');
  assert.equal(policy.trackingContext(f.stored(), 'tok-ord-1-strong-secret').stage, 'locked');
  assert.equal(policy.trackingContext(f.stored(), 'tok-ord-2-strong-secret').stage, 'locked');

  // 2. Entregador clica em "Iniciar rota" -> in_transit + routeStartedAt -> mapa do cliente abre
  const start = await f.post('route-start', { assignmentIds: ['asg-2', 'asg-1'] }, 'a', f.driverHeaders(drv));
  assert.equal(start.status, 200, JSON.stringify(start.body));
  assert.ok(start.body.routeStartedAt);
  const storedAfter = f.stored();
  assert.equal(storedAfter.assignments.find((a) => a.id === 'asg-2').sequence, 1);
  assert.equal(storedAfter.assignments.find((a) => a.id === 'asg-1').sequence, 2);
  assert.equal(storedAfter.assignments.find((a) => a.id === 'asg-1').status, 'in_transit');
  assert.equal(storedAfter.assignments.find((a) => a.id === 'asg-2').status, 'in_transit');
  assert.ok(storedAfter.assignments.find((a) => a.id === 'asg-old' && a.status === 'entregue'), 'entrega antiga preservada');
  assert.equal(policy.trackingContext(storedAfter, 'tok-ord-1-strong-secret').stage, 'active');
  assert.equal(policy.trackingContext(storedAfter, 'tok-ord-2-strong-secret').stage, 'active');
});

test('persistLogisticsState exige carga prévia da nuvem antes de gravar estado', () => {
  const source = fs.readFileSync('src/app/api/v1/logistics/[action]/route.ts', 'utf8');
  assert.match(source, /let\s+databaseRevision\s*=\s*-1/);
  assert.match(source, /if\s*\(\s*databaseRevision\s*<\s*0\s*\)\s*\{?\s*throw\s+new\s+StateStoreError/);
  assert.match(source, /case\s+'route-start'\s*:/);
});
