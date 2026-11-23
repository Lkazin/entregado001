const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');

const compile = (file) =>
  ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;

const icons = new Proxy(
  {},
  {
    get: (_t, prop) => (props) => ({ type: `icon:${String(prop)}`, props }),
  },
);

function renderCompletedPanel(initialOrders) {
  const slots = [];
  let cursor = 0;
  let dirty = false;
  let tree;
  const openedDetails = [];
  const printedOrders = [];

  const react = {
    useState(initial) {
      const idx = cursor++;
      if (!slots[idx]) slots[idx] = { value: typeof initial === 'function' ? initial() : initial };
      return [
        slots[idx].value,
        (next) => {
          slots[idx].value = typeof next === 'function' ? next(slots[idx].value) : next;
          dirty = true;
        },
      ];
    },
  };

  const exports = {};
  const jsx = (type, props) => ({ type, props: props || {} });
  const fulfillment = {};
  vm.runInNewContext(compile('src/lib/order-fulfillment.ts'), { exports: fulfillment });

  vm.runInNewContext(compile('src/components/CompletedOrdersPanel.tsx'), {
    exports,
    require(id) {
      if (id === 'react') return react;
      if (id === 'react/jsx-runtime') return { jsx, jsxs: jsx };
      if (id === 'lucide-react') return icons;
      if (id === '@/lib/order-fulfillment') return fulfillment;
      if (id === '@/components/OrderStageTiming') return { default: () => ({ type: 'OrderStageTiming', props: {} }) };
      throw new Error(`Unexpected import: ${id}`);
    },
  });

  function render() {
    for (let i = 0; i < 6; i++) {
      dirty = false;
      cursor = 0;
      tree = exports.default({
        orders: initialOrders,
        now: Date.parse('2026-11-23T12:00:00Z'),
        onDetails: (id) => openedDetails.push(id),
        onPrint: (order) => printedOrders.push(order.id),
      });
      if (!dirty) break;
    }
    return tree;
  }

  function nodes(node = tree, list = []) {
    if (node == null || typeof node === 'boolean') return list;
    if (Array.isArray(node)) {
      node.forEach((child) => { if (child !== undefined) nodes(child, list); });
      return list;
    }
    if (typeof node === 'object') {
      list.push(node);
      if (node.props?.children !== undefined) nodes(node.props.children, list);
    }
    return list;
  }

  function text(node = tree) {
    if (node == null || typeof node === 'boolean') return '';
    if (Array.isArray(node)) return node.map((child) => (child === undefined ? '' : text(child))).join(' ');
    return typeof node === 'object' ? (node.props?.children === undefined ? '' : text(node.props.children)) : String(node);
  }

  render();
  return {
    text,
    nodes,
    openedDetails,
    printedOrders,
    clickButton(label) {
      const btn = nodes().find((n) => n.type === 'button' && (text(n).includes(label) || String(n.props['aria-label'] || '').includes(label)));
      assert.ok(btn, `Button "${label}" not found`);
      btn.props.onClick?.();
      render();
    },
    typeSearch(value) {
      const input = nodes().find((n) => n.type === 'input');
      assert.ok(input, 'Search input not found');
      input.props.onChange({ target: { value } });
      render();
    },
  };
}

test('CompletedOrdersPanel lists finalized delivery and pickup orders including old ones, supports filtering, details and print', () => {
  const sampleOrders = [
    {
      id: 'ord-old',
      orderNumber: 101,
      customerName: 'Cliente Antigo',
      phone: '51999990001',
      address: 'Rua das Flores, 10',
      region: 'Centro',
      itemsSummary: '1x Pizza Calabresa',
      total: 55.5,
      status: 'concluido',
      fulfillmentType: 'delivery',
      paymentMethod: 'pix_manual',
      driverName: 'Marcos',
      createdAt: '01/10/2026',
      createdAtISO: '2026-10-01T20:00:00.000Z',
      deliveredAt: '2026-10-01T20:42:00.000Z',
    },
    {
      id: 'ord-pickup',
      orderNumber: 205,
      customerName: 'Maria Retirada',
      phone: '51999990002',
      address: 'Retirada na loja',
      region: '',
      itemsSummary: '1x Pizza Marguerita',
      total: 48,
      status: 'concluido',
      fulfillmentType: 'pickup',
      paymentMethod: 'cash_delivery',
      createdAt: '23/11/2026',
      createdAtISO: '2026-11-23T11:15:00.000Z',
      collectedAt: '2026-11-23T11:35:00.000Z',
    },
  ];

  const ui = renderCompletedPanel(sampleOrders);
  assert.match(ui.text(), /Pedidos Concluídos/);
  assert.match(ui.text(), /#\s*101/);
  assert.match(ui.text(), /Cliente Antigo/);
  assert.match(ui.text(), /#\s*205/);
  assert.match(ui.text(), /Maria Retirada/);
  assert.match(ui.text(), /2\s+pedidos/);

  ui.clickButton('Retirada');
  assert.doesNotMatch(ui.text(), /Cliente Antigo/);
  assert.match(ui.text(), /Maria Retirada/);

  ui.clickButton('Todos');
  ui.typeSearch('Marcos');
  assert.match(ui.text(), /Cliente Antigo/);
  assert.doesNotMatch(ui.text(), /Maria Retirada/);

  ui.clickButton('Ver detalhes');
  ui.clickButton('Imprimir pedido #101');
  assert.deepEqual(ui.openedDetails, ['ord-old']);
  assert.deepEqual(ui.printedOrders, ['ord-old']);
});

test('admin panel removes 6. Concluídos from Kanban and Kit Premium from store menu while keeping Lab routes', () => {
  const adminSource = fs.readFileSync('src/app/admin/page.tsx', 'utf8');
  assert.doesNotMatch(adminSource, /6\. Concluídos/);
  assert.doesNotMatch(adminSource, /Kit Premium · Implantação/);
  assert.doesNotMatch(adminSource, /premium_kit/);
  assert.match(adminSource, /activeTab === 'completed'/);
  assert.match(adminSource, />Concluídos<\/span>/);
  assert.match(adminSource, /\/admin\/laboratorio/);
  assert.ok(fs.existsSync('src/app/admin/laboratorio/page.tsx'));
  assert.ok(fs.existsSync('src/app/api/admin/bella-lab/route.ts'));
  assert.ok(fs.existsSync('src/app/api/admin/kit-lab/route.ts'));
  assert.ok(fs.existsSync('src/app/master2/page.tsx'));
  assert.ok(fs.existsSync('src/components/Master2Workspace.tsx'));
});

test('test order advances through Kanban to concluido and stays available in Concluídos after fresh GET', async () => {
  const STORE = 'store_bella_pizza';
  const storedOrders = [];
  let logisticsState = { assignments: [], offers: [], settingsByStore: {}, orderProjectionsByStore: {} };
  const timeline = {};
  vm.runInNewContext(compile('src/lib/logistics/order-timeline.ts'), { exports: timeline });
  const fulfillment = {};
  vm.runInNewContext(compile('src/lib/order-fulfillment.ts'), { exports: fulfillment });
  const orderInput = {};
  vm.runInNewContext(compile('src/lib/orders/order-input.ts'), { exports: orderInput });
  const automaticDispatch = {};
  vm.runInNewContext(compile('src/lib/logistics/automatic-dispatch.ts'), {
    exports: automaticDispatch,
    require: (id) => (id === '../order-fulfillment' ? fulfillment : require(id)),
  });

  const api = {};
  const chainable = {
    select: () => chainable,
    insert: () => chainable,
    upsert: () => chainable,
    eq: () => chainable,
    maybeSingle: async () => ({ data: null, error: null }),
    single: async () => ({ data: null, error: null }),
  };
  const imports = {
    'next/server': { NextResponse: { json: (body, opts = {}) => ({ body, status: opts.status || 200, headers: opts.headers }) } },
    '@/lib/auth/tokens': { verifyAdminRequest: () => ({ valid: true, storeId: STORE }) },
    '@/lib/customer-accounts': { ensureCustomerForOrder: async () => ({}) },
    '@/lib/logistics/state-store': {
      StateStoreError: class extends Error {},
      readLogisticsState: async () => ({ state: JSON.parse(JSON.stringify(logisticsState)), revision: 1 }),
      writeLogisticsState: async (next) => { logisticsState = JSON.parse(JSON.stringify(next)); },
    },
    '@/lib/supabase/server': {
      supabaseAdmin: {
        from: () => chainable,
        storage: {
          from: () => ({
            download: async () => ({ data: { text: async () => JSON.stringify(storedOrders) } }),
            upload: async (_path, payload) => {
              storedOrders.splice(0, storedOrders.length, ...JSON.parse(payload));
              return {};
            },
          }),
        },
      },
    },
    '@/lib/logistics/order-timeline': timeline,
    '@/lib/logistics/automatic-dispatch': automaticDispatch,
    '@/lib/order-fulfillment': fulfillment,
    '@/lib/orders/order-input': orderInput,
    '@/lib/http/request-guards': {
      corsHeadersFor: () => ({}),
      orderCreationRateLimit: async () => {},
      genericRateLimit: async () => {},
      RateLimitError: class extends Error {},
      isOriginAllowed: () => true,
    },
  };
  vm.runInNewContext(compile('src/app/api/orders/route.ts'), {
    exports: api,
    require: (id) => imports[id] || require(id),
    process: { env: {} },
    console: { warn() {}, error() {} },
    Date,
    JSON,
    Map,
    Set,
  });

  const req = (body) => ({
    nextUrl: new URL('https://example.test/api/orders'),
    headers: { get: (k) => (k === 'x-store-id' ? STORE : null) },
    json: async () => body,
  });

  const created = await api.POST(
    req({
      fulfillmentType: 'delivery',
      customer: { name: 'Pedido Teste Lab', phone: '51999998888' },
      address: { street: 'Rua Quinze de Janeiro', number: '150', region: 'Centro', city: 'Canoas', state: 'RS' },
      items: [{ name: 'Pizza Teste', quantity: 1, unitPrice: 60, totalPrice: 60 }],
      payment: { method: 'pix_manual' },
      subtotal: 60,
      deliveryFee: 5,
      total: 65,
    }),
  );
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const orderId = created.body.orderId;

  for (const status of ['preparando', 'pronto', 'em_entrega', 'concluido']) {
    const res = await api.PATCH(req({ orderId, status }));
    assert.equal(res.status, 200);
  }

  // Simulate fresh reload via GET /api/orders
  const reloaded = await api.GET(req({}));
  assert.equal(reloaded.status, 200);
  const saved = reloaded.body.orders.find((o) => o.id === orderId);
  assert.ok(saved);
  assert.equal(saved.status, 'concluido');
  assert.ok(saved.deliveredAt);

  // Confirm Kanban excludes it while CompletedOrdersPanel displays it
  assert.equal(timeline.normalizeOrderStatus(saved.status), 'concluido');
  const ui = renderCompletedPanel([saved]);
  assert.match(ui.text(), /Pedido Teste Lab/);
  assert.match(ui.text(), /Concluído/);
});
