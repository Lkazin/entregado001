import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase/server';
import { verifyAdminRequest } from '@/lib/auth/tokens';
import crypto from 'crypto';
import { ensureCustomerForOrder } from '@/lib/customer-accounts';
import { readLogisticsState, writeLogisticsState, StateStoreError } from '@/lib/logistics/state-store';
import { projectStoreOrders, mergeStageHistory } from '@/lib/logistics/order-timeline';
import { dispatchReadyOrder, type AutomaticDispatchResult } from '@/lib/logistics/automatic-dispatch';
import { isPickupOrder } from '@/lib/order-fulfillment';
import { corsHeadersFor, orderCreationRateLimit, RateLimitError } from '@/lib/http/request-guards';
import { validateOrderInput, OrderValidationError, type ValidatedOrderInput } from '@/lib/orders/order-input';

export const dynamic = 'force-dynamic';

const DEFAULT_STORE_ID = 'store_bella_pizza';
const DEFAULT_STORE_UUID = '11111111-1111-1111-1111-111111111111';

function normalizeStoreId(raw?: string | null): string {
  if (!raw) return DEFAULT_STORE_ID;
  const trimmed = raw.trim();
  if (
    !trimmed ||
    trimmed === DEFAULT_STORE_UUID ||
    trimmed === 'store_bella_pizza' ||
    trimmed === 'bella-pizza'
  ) {
    return DEFAULT_STORE_ID;
  }
  return trimmed;
}

function isSameStore(a?: string | null, b?: string | null): boolean {
  return normalizeStoreId(a) === normalizeStoreId(b);
}

function getOrdersStoragePath(storeId?: string | null): string {
  const norm = normalizeStoreId(storeId);
  if (norm === DEFAULT_STORE_ID) {
    return 'orders.json';
  }
  return `stores/${norm}/orders.json`;
}

const gOrders = globalThis as unknown as {
  __novaesweb_orders__?: any[];
  __novaesweb_orders_updated_at__?: number;
  __novaesweb_orders_by_store__?: Record<string, any[]>;
  __novaesweb_orders_by_store_updated_at__?: Record<string, number>;
};

if (!gOrders.__novaesweb_orders_by_store__) {
  gOrders.__novaesweb_orders_by_store__ = {};
  gOrders.__novaesweb_orders_by_store_updated_at__ = {};
}


const STATUS_HIERARCHY: Record<string, number> = {
  'recebido': 1,
  'preparando': 2,
  'pronto': 3,
  'em_entrega': 4,
  'concluido': 5,
  'cancelado': 99,
};

function mergeOrdersLists(localOrders: any[], incomingOrders: any[]): any[] {
  const map = new Map<string, any>();

  // 1. Insere pedidos recebidos do Storage
  for (const inc of incomingOrders || []) {
    if (inc && inc.id) {
      map.set(String(inc.id), inc);
      if (inc.orderNumber) {
        map.set(String(inc.orderNumber).replace('#', ''), inc);
      }
    }
  }

  // 2. Mescla com pedidos locais garantindo que status mais avançados nunca regridam
  for (const loc of localOrders || []) {
    if (!loc || !loc.id) continue;
    const key = String(loc.id);
    const inc = map.get(key) || (loc.orderNumber ? map.get(String(loc.orderNumber).replace('#', '')) : null);

    if (!inc) {
      // Pedido novo em memoria que o CDN do Storage ainda nao propagou: PRESERVA!
      map.set(key, loc);
    } else {
      const locRank = STATUS_HIERARCHY[loc.status] || 0;
      const incRank = STATUS_HIERARCHY[inc.status] || 0;

      // Preserva sempre o status mais avancado (NUNCA regride de concluido para recebido ou preparando para recebido)
      let finalStatus = inc.status;
      if (loc.status === 'cancelado' || inc.status === 'cancelado') {
        finalStatus = 'cancelado';
      } else if (locRank > incRank) {
        finalStatus = loc.status;
      }

      const merged = {
        ...inc,
        ...loc,
        status: finalStatus,
        dispatchStatus: loc.dispatchStatus || inc.dispatchStatus,
        assignedDriverName: loc.assignedDriverName || inc.assignedDriverName,
        driverName: loc.driverName || inc.driverName,
        deliveryPin: loc.deliveryPin || inc.deliveryPin,
        trackingToken: loc.trackingToken || inc.trackingToken,
      };
      map.set(key, merged);
    }
  }

  // Remove chaves de orderNumber duplicadas e retorna lista de pedidos unicos
  const uniqueList: any[] = [];
  const seenIds = new Set<string>();
  for (const item of map.values()) {
    if (item && item.id && !seenIds.has(String(item.id))) {
      seenIds.add(String(item.id));
      uniqueList.push(item);
    }
  }

  return uniqueList.sort((a, b) => {
    const tA = new Date(a.createdAtISO || a.createdAt || 0).getTime() || 0;
    const tB = new Date(b.createdAtISO || b.createdAt || 0).getTime() || 0;
    return tB - tA;
  });
}

async function fetchCurrentOrders(targetStoreId?: string | null): Promise<any[]> {
  const storeId = normalizeStoreId(targetStoreId);
  const cacheMap = gOrders.__novaesweb_orders_by_store__ || {};
  const timeMap = gOrders.__novaesweb_orders_by_store_updated_at__ || {};
  const localList = Array.isArray(cacheMap[storeId]) ? cacheMap[storeId] : (storeId === DEFAULT_STORE_ID && Array.isArray(gOrders.__novaesweb_orders__) ? gOrders.__novaesweb_orders__ : []);

  // Se houve gravacao recente local (ultimos 30 segundos), mantem a versao local fresca
  if (localList.length > 0 && timeMap[storeId] && Date.now() - timeMap[storeId] < 30000) {
    return localList;
  }

  const filePath = getOrdersStoragePath(storeId);
  try {
    const { data: fileData, error } = await supabaseAdmin.storage
      .from('novaesweb_store')
      .download(filePath);
    if (!error && fileData) {
      const text = await fileData.text();
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed)) {
        // FUSAO INTELIGENTE: Mescla com o estado local preservando pedidos novos e status avancados
        const merged = mergeOrdersLists(localList, parsed);
        cacheMap[storeId] = merged;
        timeMap[storeId] = Date.now();
        if (storeId === DEFAULT_STORE_ID) {
          gOrders.__novaesweb_orders__ = merged;
          gOrders.__novaesweb_orders_updated_at__ = Date.now();
        }
        return merged;
      }
    }
  } catch {}

  return localList;
}

// Commit the merchant change to the same authoritative state read by dispatch.
async function persistOrderProjection(order: any, storeId: string, changes: Record<string,any>): Promise<any> {
  for (let attempt=0; attempt<3; attempt++) {
    const {state,revision} = await readLogisticsState();
    state.orderProjectionsByStore ||= {};
    state.orderProjectionsByStore[storeId] ||= {};
    const previous = state.orderProjectionsByStore[storeId][String(order.id)];
    if (previous?.deletedAt && !changes.deletedAt) throw new StateStoreError('Este pedido foi removido. Atualize o painel.',404,'ORDER_REMOVED');
    const fresh = projectStoreOrders([order],state,storeId).find(item=>String(item.id)===String(order.id)) || order;
    const payment = previous?.orderProjectionUpdatedAt && Object.prototype.hasOwnProperty.call(previous,'paymentStatus') ? {paymentStatus:previous.paymentStatus} : {};
    const committed = {...fresh,...payment,...changes,orderProjectionUpdatedAt:new Date().toISOString(),
      stageHistory:mergeStageHistory(previous?.stageHistory,fresh.stageHistory)};
    state.orderProjectionsByStore[storeId][String(order.id)] = committed;
    try { await writeLogisticsState(state,revision); return committed; }
    catch(error) { if (!(error instanceof StateStoreError) || error.status !== 409 || attempt===2) throw error; }
  }
}

async function persistOrders(ordersList: any[], targetStoreId?: string | null): Promise<void> {
  const storeId = normalizeStoreId(targetStoreId);
  const cacheMap = gOrders.__novaesweb_orders_by_store__ || {};
  const timeMap = gOrders.__novaesweb_orders_by_store_updated_at__ || {};
  gOrders.__novaesweb_orders_by_store__ = cacheMap;
  gOrders.__novaesweb_orders_by_store_updated_at__ = timeMap;

  const nowMs = Date.now();
  cacheMap[storeId] = ordersList;
  timeMap[storeId] = nowMs;

  const gAll = globalThis as any;
  if (!gAll.__novaesweb_orders_by_store__) gAll.__novaesweb_orders_by_store__ = {};
  if (!gAll.__novaesweb_orders_by_store_updated_at__) gAll.__novaesweb_orders_by_store_updated_at__ = {};
  gAll.__novaesweb_orders_by_store__[storeId] = ordersList;
  gAll.__novaesweb_orders_by_store_updated_at__[storeId] = nowMs;

  // Apenas a loja padrão compartilha o cache legado de raiz
  if (storeId === DEFAULT_STORE_ID) {
    gOrders.__novaesweb_orders__ = ordersList;
    gOrders.__novaesweb_orders_updated_at__ = nowMs;
    gAll.__novaesweb_orders__ = ordersList;
    gAll.__novaesweb_orders_updated_at__ = nowMs;
  }

  const filePath = getOrdersStoragePath(storeId);
  try {
    const payload = JSON.stringify(ordersList);
    await supabaseAdmin.storage
      .from('novaesweb_store')
      .upload(filePath, payload, { upsert: true, contentType: 'application/json' });

    // Se for a loja padrão, também mantém sincronizado o arquivo raiz orders.json
    if (storeId === DEFAULT_STORE_ID && filePath !== 'orders.json') {
      await supabaseAdmin.storage
        .from('novaesweb_store')
        .upload('orders.json', payload, { upsert: true, contentType: 'application/json' });
    }
  } catch (e) {
    console.error(`Erro ao persistir ${filePath} no Supabase Storage:`, e);
  }
}

async function cleanLogisticsForOrder(
  orderId: string,
  mode: 'cancel_dispatch' | 'cancel_order' | 'delete_order',
  targetStoreId?: string | null
): Promise<void> {
  const effectiveStoreId = targetStoreId ? normalizeStoreId(targetStoreId) : null;
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      const {state,revision} = await readLogisticsState();
      let changed = false;
      const targetStr = String(orderId);

      if (Array.isArray(state.offers)) {
        const beforeLen = state.offers.length;
        state.offers = state.offers.filter((off: any) => {
          if (effectiveStoreId && off.storeId && !isSameStore(off.storeId, effectiveStoreId)) return true;
          const directMatch = String(off.orderId) === targetStr || String(off.orderNumber).replace('#', '') === targetStr;
          const nestedMatch =
            Array.isArray(off.orders) &&
            off.orders.some(
              (item: any) =>
                String(item.id || item.orderId) === targetStr ||
                String(item.orderNumber).replace('#', '') === targetStr
            );
          const idsMatch =
            Array.isArray(off.orderIds) && off.orderIds.some((id: any) => String(id) === targetStr);
          return !(directMatch || nestedMatch || idsMatch);
        });
        if (state.offers.length !== beforeLen) {
          changed = true;
        }
      }

      if (Array.isArray(state.assignments)) {
        if (mode === 'delete_order') {
          const beforeLen = state.assignments.length;
          state.assignments = state.assignments.filter(
            (asg: any) =>
              (effectiveStoreId && asg.storeId && !isSameStore(asg.storeId, effectiveStoreId)) ||
              (String(asg.orderId) !== targetStr &&
                String(asg.orderNumber).replace('#', '') !== targetStr)
          );
          if (state.assignments.length !== beforeLen) changed = true;
        } else if (mode === 'cancel_order' || mode === 'cancel_dispatch') {
          state.assignments.forEach((asg: any) => {
            if (effectiveStoreId && asg.storeId && !isSameStore(asg.storeId, effectiveStoreId)) return;
            if (
              (String(asg.orderId) === targetStr ||
                String(asg.orderNumber).replace('#', '') === targetStr) &&
              asg.status !== 'entregue' &&
              asg.status !== 'delivered'
            ) {
              asg.status = 'canceled_by_store';
              changed = true;
            }
          });
        }
      }

      if (!changed) return;
      try {
        await writeLogisticsState(state,revision);
        return;
      } catch (err) {
        if (!(err instanceof StateStoreError) || err.status !== 409 || attempt === 2) throw err;
      }
    }
  } catch (e) {
    console.warn('Erro ao sincronizar logistics.json após atualização do pedido:', e);
  }
}

const CORS_CACHE = { 'Cache-Control': 'no-store, max-age=0' };

export async function OPTIONS(req: NextRequest) {
  return new NextResponse(null, {
    status: 204,
    headers: { ...corsHeadersFor(req), ...CORS_CACHE },
  });
}

export async function GET(req: NextRequest) {
  try {
    const corsHeaders = { ...corsHeadersFor(req), ...CORS_CACHE };
    const token = req.nextUrl.searchParams.get('token')?.trim();
    const adminCheck = verifyAdminRequest(req);
    const isAdmin = adminCheck.valid;
    const requestedStore = normalizeStoreId(
      req.headers.get('x-store-id') ||
      req.nextUrl.searchParams.get('storeId') ||
      adminCheck.storeId ||
      process.env.NEXT_PUBLIC_STORE_ID
    );
    const rawOrders = await fetchCurrentOrders(requestedStore);
    // A Storage mirror/cache can lag behind an accepted offer. Never serve it alone.
    const {state} = await readLogisticsState();
    const orders = projectStoreOrders(rawOrders,state,requestedStore);

    // 1. Consulta pública individual por token de acompanhamento (/pedido/[token])
    if (token) {
      const found = orders.find(
        (o: any) =>
          o.trackingToken === token ||
          (isAdmin && o.id === token) ||
          (isAdmin && String(o.orderNumber) === token.replace('#', ''))
      );
      if (!found) {
        return NextResponse.json(
          { success: false, error: 'Pedido não encontrado', orders: [] },
          { status: 404, headers: corsHeaders }
        );
      }
      return NextResponse.json(
        { success: true, order: found, orders: [found] },
        { headers: corsHeaders }
      );
    }

    // 2. Listagem completa de pedidos: exige autenticação de Admin (Painel do Lojista)
    if (!isAdmin) {
      return NextResponse.json(
        {
          success: false,
          error: 'Não autorizado. Desbloqueie o painel do lojista com o PIN.',
          orders: [],
        },
        { status: 401, headers: corsHeaders }
      );
    }

    const storeOrders = orders.filter((o: any) => isSameStore(o.storeId, requestedStore));
    return NextResponse.json({ success: true, orders: storeOrders }, { headers: corsHeaders });
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err.message, orders: [] },
      { status: 500, headers: { ...corsHeadersFor(req), ...CORS_CACHE } }
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    const corsHeaders = { ...corsHeadersFor(req), ...CORS_CACHE };
    let body: any;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ success: false, error: 'Pedido inválido.' }, { status: 400, headers: corsHeaders });
    }
    if (body.fulfillmentType !== undefined && !['delivery', 'pickup'].includes(body.fulfillmentType)) {
      return NextResponse.json({ success: false, error: 'Escolha entrega ou retirada na loja.' }, { status: 400, headers: corsHeaders });
    }
    const pickup = isPickupOrder(body);
    const fulfillmentType = pickup ? 'pickup' : 'delivery';

    const storeId = normalizeStoreId(
      body.storeId ||
      req.headers.get('x-store-id') ||
      process.env.NEXT_PUBLIC_STORE_ID ||
      process.env.NEXT_PUBLIC_DEFAULT_STORE_ID
    );

    // Rate limit antes de qualquer escrita: protege o arquivo de pedidos (reescrito
    // inteiro a cada mudança) e evita oferta duplicada chegando ao entregador.
    try {
      await orderCreationRateLimit(req, storeId, String(body.customer?.phone || ''));
    } catch (limitError) {
      if (limitError instanceof RateLimitError) {
        return NextResponse.json(
          { success: false, error: limitError.message, code: limitError.code },
          { status: limitError.status, headers: corsHeaders }
        );
      }
      throw limitError;
    }

    let validated: ValidatedOrderInput;
    try {
      validated = validateOrderInput(body, pickup);
    } catch (validationError) {
      if (validationError instanceof OrderValidationError) {
        return NextResponse.json(
          { success: false, error: validationError.message, code: validationError.code },
          { status: validationError.status, headers: corsHeaders }
        );
      }
      throw validationError;
    }

    const customer = { name: validated.customerName, phone: validated.customerPhone };
    const items = validated.items;
    const address = validated.address;
    const payment = validated.payment;
    const finalSubtotal = validated.subtotal;
    const finalDeliveryFee = validated.deliveryFee;
    const finalTotal = validated.total;

    const providedPin = validated.deliveryPin;
    const providedNumber = validated.orderNumber;
    const trackingToken = `tk-${crypto.randomBytes(32).toString('hex')}`;
    const pin = pickup ? null : providedPin || String(Math.floor(1000 + Math.random() * 9000));
    const pinHash = pin ? crypto.createHash('sha256').update(pin).digest('hex') : null;
    const orderNumber = providedNumber || Math.floor(1000 + Math.random() * 9000);

    const itemsSummary = items
      .map((i: any) => {
        if (i.type === 'pizza') {
          const flvs = i.flavors
            ? i.flavors.map((f: any) => f.name).join(' + ')
            : 'Pizza Personalizada';
          return `${i.quantity}x Pizza ${i.size?.name || ''} (${flvs})`;
        }
        return `${i.quantity}x ${i.name}`;
      })
      .join(' • ');

    const itemsDetail = items.map((i: any) => ({
      type: i.type,
      name: i.type === 'pizza' ? 'Pizza' : i.name || 'Item',
      quantity: Number(i.quantity) || 1,
      size: i.size?.name || null,
      flavors: Array.isArray(i.flavors) ? i.flavors.map((f: any) => f.name) : [],
      crust: i.crust?.name || null,
      unitPrice: Number(i.unitPrice) || 0,
      totalPrice: Number(i.totalPrice) || 0,
    }));

    const newOrderObj = {
      id: `ord-${Date.now()}-${orderNumber}`,
      orderNumber,
      storeId,
      fulfillmentType,
      customerName: customer.name,
      phone: customer.phone,
      address: pickup ? '' : `${address.street}, ${address.number} ${address.complement ? '- ' + address.complement : ''}`,
      region: pickup ? '' : address.neighborhood || 'Centro',
      city: pickup ? '' : address.city || 'Canoas',
      state: pickup ? '' : address.state || 'RS',
      cep: address.cep || '',
      itemsSummary,
      total: finalTotal,
      status: 'recebido',
      dispatchStatus: 'disponivel',
      paymentMethod: payment?.method || 'pix_manual',
      paymentStatus:
        payment?.method === 'pix_manual' ? 'aguardando_conferencia' : 'pendente',
      paymentChangeFor: payment?.changeFor ?? null,
      deliveryPin: pin,
      trackingToken,
      driverName: null,
      assignedDriverName: null,
      createdAt: new Date().toLocaleTimeString('pt-BR', {
        hour: '2-digit',
        minute: '2-digit',
      }),
      createdAtISO: new Date().toISOString(),
      notes: validated.notes,
      subtotal: finalSubtotal,
      deliveryFee: finalDeliveryFee,
      changeFor: payment?.changeFor ?? null,
      addressDetail: pickup ? null : {
        street: address.street || '',
        number: address.number || '',
        complement: address.complement || '',
        reference: address.reference || '',
        region: address.neighborhood || '',
        neighborhood: address.neighborhood || '',
        city: address.city || 'Canoas',
        state: address.state || 'RS',
        cep: address.cep || '',
      },
      items: itemsDetail,
    };

    const current = await fetchCurrentOrders(storeId);

    // Idempotência: se o mesmo pedido (número + telefone) já existe, não duplica
    const duplicate = current.find(
      (o) =>
        Number(o.orderNumber) === orderNumber &&
        String(o.phone) === String(customer.phone)
    );
    if (duplicate) {
      const customer = await ensureCustomerForOrder(req, duplicate).catch(()=>null);
      return NextResponse.json(
        {
          success: true,
          orderId: duplicate.id,
          customerProfileSaved: Boolean(customer?.customerId),
          orderNumber: duplicate.orderNumber,
          trackingToken: duplicate.trackingToken,
          deliveryPin: isPickupOrder(duplicate) ? null : duplicate.deliveryPin,
          fulfillmentType: isPickupOrder(duplicate) ? 'pickup' : 'delivery',
          subtotal: duplicate.subtotal,
          deliveryFee: isPickupOrder(duplicate) ? 0 : duplicate.deliveryFee,
          total: duplicate.total,
          status: duplicate.status,
          duplicate: true,
          createdAt: new Date().toISOString(),
        },
        { headers: { ...corsHeaders, ...(customer?.setCookie ? { 'Set-Cookie': customer.setCookie } : {}) } }
      );
    }

    const updated = [newOrderObj, ...current.filter((o) => o.id !== newOrderObj.id)];
    await persistOrders(updated, storeId);
    // Include newly received orders in the same confirmed projection used by delay alerts.
    await persistOrderProjection(newOrderObj, storeId, {}).catch(()=>{});

    // Tenta persistir nas tabelas relacionais se existirem
    try {
      const { data: customerData } = await supabaseAdmin
        .from('customers')
        .insert({ store_id: storeId, name: customer.name, phone: customer.phone })
        .select()
        .single();

      if (customerData) {
        const { data: orderData } = await supabaseAdmin
          .from('orders')
          .insert({
            store_id: storeId,
            order_number: orderNumber,
            customer_id: customerData.id,
            tracking_token: trackingToken,
            status: 'recebido',
            fulfillment_type: fulfillmentType,
            address_snapshot_json: pickup ? {} : address,
            subtotal: finalSubtotal,
            delivery_fee: finalDeliveryFee,
            total: finalTotal,
            customer_notes: body.notes || null,
          })
          .select()
          .single();

        if (orderData) {
          if (!pickup) await supabaseAdmin
            .from('delivery_confirmation_secrets')
            .insert({
              store_id: storeId,
              order_id: orderData.id,
              pin_hash: pinHash,
              max_attempts: 5,
            });

          await supabaseAdmin.from('payments').insert({
            store_id: storeId,
            order_id: orderData.id,
            method: payment?.method || 'pix_manual',
            status:
              payment?.method === 'pix_manual' ? 'aguardando_conferencia' : 'pendente',
            amount: finalTotal,
            change_for: payment?.changeFor || null,
          });
        }
      }
    } catch {
      // Fallback garantido pelo Supabase Storage
    }

    const customerAccount = await ensureCustomerForOrder(req, newOrderObj).catch(()=>null);
    return NextResponse.json(
      {
        success: true,
        customerProfileSaved: Boolean(customerAccount?.customerId),
        orderId: newOrderObj.id,
        orderNumber,
        trackingToken,
        deliveryPin: pin,
        fulfillmentType,
        subtotal: finalSubtotal,
        deliveryFee: finalDeliveryFee,
        total: finalTotal,
        status: 'recebido',
        createdAt: new Date().toISOString(),
      },
      { headers: { ...corsHeaders, ...(customerAccount?.setCookie ? { 'Set-Cookie': customerAccount.setCookie } : {}) } }
    );
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err.message },
      { status: 400, headers: { ...corsHeadersFor(req), ...CORS_CACHE } }
    );
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const corsHeaders = { ...corsHeadersFor(req), ...CORS_CACHE };
    const adminCheck = verifyAdminRequest(req);
    if (!adminCheck.valid) {
      return NextResponse.json(
        { success: false, error: 'Não autorizado. Faça login no painel do lojista.' },
        { status: 401, headers: corsHeaders }
      );
    }

    const {
      orderId: rawOrderId,
      id: rawId,
      status,
      paymentStatus,
      driverName,
      dispatchStatus,
      assignedDriverName,
      offerGroupId,
      cancellationReason,
      canceledAt,
    } = await req.json();
    const orderId = rawOrderId || rawId;

    const patchStoreId = normalizeStoreId(adminCheck.storeId);
    const {state:patchState} = await readLogisticsState();
    let current = projectStoreOrders(await fetchCurrentOrders(patchStoreId),patchState,patchStoreId).map(order=>({...order}));
    let orderIndex = current.findIndex(
      (o) => o.id === orderId || String(o.orderNumber).replace('#', '') === String(orderId).replace('#', '')
    );

    // Somente a loja solicitada deve ser consultada no Storage para evitar vazamento cruzado entre lojas
    if (orderIndex === -1) return NextResponse.json({success:false,error:'Pedido não encontrado nesta loja.'},{status:404,headers:corsHeaders});
    const previousStatus = current[orderIndex].status;
    const pickup = isPickupOrder(current[orderIndex]);
    if (pickup && status && !['recebido','preparando','pronto','concluido','cancelado'].includes(status)) {
      return NextResponse.json({success:false,error:'Retirada na loja não possui etapa de entrega por motoboy.'},{status:409,headers:corsHeaders});
    }
    if (pickup && status === 'concluido' && !['pronto','concluido'].includes(previousStatus)) {
      return NextResponse.json({success:false,error:'Marque o pedido como pronto antes de confirmar a retirada pelo cliente.'},{status:409,headers:corsHeaders});
    }
    if (orderIndex !== -1) {
      const changes: Record<string,any> = {};
      if (status) changes.status = status;
      if (paymentStatus) changes.paymentStatus = paymentStatus;
      for (const [key,value] of Object.entries({driverName,dispatchStatus,assignedDriverName,offerGroupId,cancellationReason,canceledAt})) {
        if (value !== undefined) changes[key] = value;
      }
      if (pickup) {
        Object.assign(changes,{driverId:null,driverName:null,assignedDriverName:null,offerGroupId:null,dispatchStatus:(status || previousStatus) === 'concluido' ? 'concluido' : 'disponivel'});
        if (status === 'concluido') changes.collectedAt = current[orderIndex].collectedAt || new Date().toISOString();
      } else if (status === 'concluido') {
        changes.deliveredAt = current[orderIndex].deliveredAt || new Date().toISOString();
        changes.dispatchStatus = current[orderIndex].dispatchStatus === 'entregue' ? 'entregue' : 'concluido';
      }
      current[orderIndex] = await persistOrderProjection(current[orderIndex], patchStoreId, changes);
      await persistOrders(current, patchStoreId);
    }

    // Sincroniza cancelamentos de pedido ou de despacho no logistics.json no servidor
    if (status === 'cancelado') {
      await cleanLogisticsForOrder(orderId, 'cancel_order', patchStoreId);
    } else if (dispatchStatus === 'disponivel') {
      await cleanLogisticsForOrder(orderId, 'cancel_dispatch', patchStoreId);
    }

    let automaticDispatch: AutomaticDispatchResult | undefined;
    if (status === 'pronto') {
      const updatedOrder = current[orderIndex];
      automaticDispatch = await dispatchReadyOrder(updatedOrder, previousStatus, patchState.settingsByStore?.[patchStoreId], async body => {
        // Execute the same authorized route in-process; do not make an external request
        // or introduce a second implementation of dispatch/acceptance.
        const { POST } = await import('@/app/api/v1/logistics/[action]/route');
        const headers = new Headers(req.headers);
        headers.delete('content-length');
        headers.set('content-type','application/json');
        headers.set('x-store-id',patchStoreId);
        headers.set('x-idempotency-key',`auto-ready:${patchStoreId}:${updatedOrder.id}`);
        const dispatchRequest = new NextRequest(new URL('/api/v1/logistics/offer-create',req.url), {method:'POST',headers,body:JSON.stringify(body)});
        const response = await POST(dispatchRequest,{params:Promise.resolve({action:'offer-create'})});
        return {ok:response.ok,data:await response.json()};
      });
    }

    return NextResponse.json(
      { success: true, message: 'Pedido atualizado com sucesso', ...(automaticDispatch ? {automaticDispatch} : {}) },
      { headers: corsHeaders }
    );
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err.message },
      { status: 500, headers: { ...corsHeadersFor(req), ...CORS_CACHE } }
    );
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const corsHeaders = { ...corsHeadersFor(req), ...CORS_CACHE };
    if (!verifyAdminRequest(req).valid) {
      return NextResponse.json(
        { success: false, error: 'Não autorizado. Faça login no painel do lojista.' },
        { status: 401, headers: corsHeaders }
      );
    }

    const body = await req.json().catch(() => ({}));
    const orderId = body?.orderId || req.nextUrl.searchParams.get('id');
    if (!orderId) {
      return NextResponse.json(
        { success: false, error: 'orderId é obrigatório' },
        { status: 400, headers: { ...corsHeadersFor(req), ...CORS_CACHE } }
      );
    }

    const deleteStore = normalizeStoreId(verifyAdminRequest(req).storeId);
    const {state} = await readLogisticsState();
    const current = projectStoreOrders(await fetchCurrentOrders(deleteStore),state,deleteStore);
    const target = current.find(o => o.id === orderId || String(o.orderNumber) === String(orderId));
    if (target) await persistOrderProjection(target,deleteStore,{deletedAt:new Date().toISOString()});
    const filtered = current.filter(o => o.id !== target?.id);
    await persistOrders(filtered,deleteStore);
    if (target) await cleanLogisticsForOrder(target.id, 'delete_order', deleteStore);

    return NextResponse.json(
      { success: true, message: 'Pedido removido com sucesso' },
      { headers: corsHeaders }
    );
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err.message },
      { status: 500, headers: { ...corsHeadersFor(req), ...CORS_CACHE } }
    );
  }
}
