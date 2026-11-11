import { NextRequest } from 'next/server';

/**
 * Validação e normalização do payload de criação de pedido.
 *
 * Objetivo: garantir que o que chega ao despacho do entregador é um pedido
 * íntegro (valores numéricos reais, telefone brasileiro, itens consistentes).
 * Um pedido inválido aqui viraria oferta quebrada no painel-moto.
 */

export class OrderValidationError extends Error {
  constructor(message: string, public status = 400, public code = 'INVALID_ORDER') {
    super(message);
    this.name = 'OrderValidationError';
  }
}

const MAX_ITEMS = 60;
const MAX_TEXT = 200;
const MAX_NOTES = 500;

function text(value: unknown, max = MAX_TEXT): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function money(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.round(value * 100) / 100;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value.replace(',', '.'));
    if (Number.isFinite(parsed)) return Math.round(parsed * 100) / 100;
  }
  return NaN;
}

export function normalizeBrazilianPhone(value: unknown): string {
  const digits = String(value || '').replace(/\D/g, '');
  const national = digits.length > 11 ? digits.slice(-11) : digits;
  if (!/^[1-9]\d{9,10}$/.test(national)) {
    throw new OrderValidationError('Informe um telefone com DDD válido.', 400, 'INVALID_PHONE');
  }
  return national;
}

export interface ValidatedOrderInput {
  fulfillmentType: 'delivery' | 'pickup';
  customerName: string;
  customerPhone: string;
  address: {
    street: string;
    number: string;
    complement: string;
    reference: string;
    neighborhood: string;
    city: string;
    state: string;
    cep: string;
  };
  items: any[];
  subtotal: number;
  deliveryFee: number;
  total: number;
  notes: string;
  payment: { method: string; changeFor: number | null };
  deliveryPin: string | null;
  orderNumber: number | null;
}

const PAYMENT_METHODS = ['pix_manual', 'cash_delivery', 'card_terminal'];

export function validateOrderInput(body: any, isPickup: boolean): ValidatedOrderInput {
  if (!body || typeof body !== 'object') throw new OrderValidationError('Pedido inválido.');

  const customerName = text(body.customer?.name, 120);
  if (customerName.length < 2) throw new OrderValidationError('Informe o nome do cliente.', 400, 'INVALID_NAME');
  const customerPhone = normalizeBrazilianPhone(body.customer?.phone);

  const rawAddress = isPickup ? {} : (body.address || {});
  const address = {
    street: text(rawAddress.street, 160),
    number: text(rawAddress.number, 20),
    complement: text(rawAddress.complement, 80),
    reference: text(rawAddress.reference, 160),
    neighborhood: text(rawAddress.neighborhood || rawAddress.region, 80),
    city: text(rawAddress.city, 80),
    state: text(rawAddress.state, 2).toUpperCase(),
    cep: text(rawAddress.cep, 9),
  };
  if (!isPickup && !address.street) {
    throw new OrderValidationError('Informe o endereço de entrega.', 400, 'INVALID_ADDRESS');
  }

  if (!Array.isArray(body.items) || body.items.length === 0) {
    throw new OrderValidationError('O pedido precisa de pelo menos um item.', 400, 'EMPTY_CART');
  }
  if (body.items.length > MAX_ITEMS) {
    throw new OrderValidationError('Itens demais no pedido.', 400, 'TOO_MANY_ITEMS');
  }

  const items = body.items.map((item: any, index: number) => {
    if (!item || typeof item !== 'object') throw new OrderValidationError('Item inválido no pedido.');
    const quantity = Number(item.quantity);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 99) {
      throw new OrderValidationError(`Quantidade inválida no item ${index + 1}.`, 400, 'INVALID_QUANTITY');
    }
    const unitPrice = money(item.unitPrice);
    if (!Number.isFinite(unitPrice) || unitPrice < 0 || unitPrice > 100000) {
      throw new OrderValidationError(`Preço inválido no item ${index + 1}.`, 400, 'INVALID_PRICE');
    }
    const totalPrice = money(item.totalPrice);
    return { ...item, quantity, unitPrice, totalPrice: Number.isFinite(totalPrice) ? totalPrice : unitPrice * quantity };
  });

  const subtotal = money(body.subtotal);
  if (!Number.isFinite(subtotal) || subtotal < 0) {
    throw new OrderValidationError('Subtotal inválido.', 400, 'INVALID_SUBTOTAL');
  }
  const deliveryFee = isPickup ? 0 : money(body.deliveryFee ?? 0);
  if (!Number.isFinite(deliveryFee) || deliveryFee < 0) {
    throw new OrderValidationError('Taxa de entrega inválida.', 400, 'INVALID_DELIVERY_FEE');
  }
  // Em retirada o total é sempre o subtotal, mas um valor enviado inválido
  // (negativo/NaN) ainda é recusado: o cliente não pode forjar o total.
  const rawTotal = body.total ?? body.subtotal;
  const parsedTotal = money(rawTotal);
  if (!Number.isFinite(parsedTotal) || parsedTotal < 0) {
    throw new OrderValidationError('Total inválido.', 400, 'INVALID_TOTAL');
  }
  const total = isPickup ? subtotal : parsedTotal;
  if (!Number.isFinite(total) || total < 0) {
    throw new OrderValidationError('Total inválido.', 400, 'INVALID_TOTAL');
  }

  // O total precisa fechar com itens + taxa: evita pedido com valor manipulado
  // que chegaria ao entregador como cobrança errada na porta.
  const expectedTotal = Math.round((subtotal + deliveryFee) * 100) / 100;
  if (Math.abs(expectedTotal - total) > 0.05) {
    throw new OrderValidationError('O total do pedido não confere com os itens.', 400, 'TOTAL_MISMATCH');
  }
  const itemsSum = Math.round(items.reduce((sum: number, item: any) => sum + Number(item.totalPrice || 0), 0) * 100) / 100;
  if (Math.abs(itemsSum - subtotal) > 0.05) {
    throw new OrderValidationError('O subtotal não confere com os itens.', 400, 'SUBTOTAL_MISMATCH');
  }

  const method = text(body.payment?.method, 30) || 'pix_manual';
  const paymentMethod = PAYMENT_METHODS.includes(method) ? method : 'pix_manual';
  const changeRaw = body.payment?.changeFor;
  const changeFor = changeRaw === null || changeRaw === undefined || changeRaw === '' ? null : money(changeRaw);
  if (changeFor !== null && (!Number.isFinite(changeFor) || changeFor < 0)) {
    throw new OrderValidationError('Troco inválido.', 400, 'INVALID_CHANGE');
  }

  const deliveryPin =
    typeof body.deliveryPin === 'string' && /^\d{4}$/.test(body.deliveryPin) ? body.deliveryPin : null;

  const rawNumber = Number(body.orderNumber);
  const orderNumber =
    Number.isInteger(rawNumber) && rawNumber >= 1000 && rawNumber <= 999999 ? rawNumber : null;

  return {
    fulfillmentType: isPickup ? 'pickup' : 'delivery',
    customerName,
    customerPhone,
    address,
    items,
    subtotal,
    deliveryFee,
    total,
    notes: text(body.notes, MAX_NOTES),
    payment: { method: paymentMethod, changeFor },
    deliveryPin,
    orderNumber,
  };
}
