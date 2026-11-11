import crypto from 'crypto';

/**
 * Chat entre a loja e o entregador, preso ao pedido.
 *
 * Regras (as mesmas dos dois lados, loja e painel-moto):
 *  - só existe conversa para pedido com entrega atribuída (offer/assignment);
 *  - cada lado só lê e escreve na própria loja;
 *  - o texto é limitado a 500 caracteres e nunca é interpretado como HTML;
 *  - o histórico é limitado por pedido para o estado não crescer sem limite.
 *
 * As mensagens vivem dentro do estado de logística já existente
 * (driver_logistics_state), gravado pelo mesmo commit CAS: não há escrita fora
 * da transação nem tabela nova para o entregador consultar.
 */

export const MAX_MESSAGE_LENGTH = 500;
export const MAX_MESSAGES_PER_ORDER = 200;

export type ChatAuthor = 'loja' | 'entregador';

export interface ChatMessage {
  id: string;
  storeId: string;
  orderId: string;
  assignmentId: string | null;
  author: ChatAuthor;
  authorName: string;
  text: string;
  createdAt: string;
  readByStoreAt: string | null;
  readByDriverAt: string | null;
}

export class ChatError extends Error {
  status: number;
  code: string;

  constructor(message: string, status = 400, code = 'CHAT_INVALID') {
    super(message);
    this.name = 'ChatError';
    this.status = status;
    this.code = code;
  }
}

/** Texto normalizado: sem espaços nas pontas, sem caracteres de controle, tamanho limitado. */
export function normalizeMessageText(raw: unknown): string {
  if (typeof raw !== 'string') throw new ChatError('Escreva uma mensagem.', 400, 'EMPTY_MESSAGE');
  // eslint-disable-next-line no-control-regex
  const text = raw.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim();
  if (!text) throw new ChatError('Escreva uma mensagem.', 400, 'EMPTY_MESSAGE');
  if (text.length > MAX_MESSAGE_LENGTH) {
    throw new ChatError(`Mensagem muito longa (máximo ${MAX_MESSAGE_LENGTH} caracteres).`, 400, 'MESSAGE_TOO_LONG');
  }
  return text;
}

export function buildMessage(params: {
  storeId: string;
  orderId: string;
  assignmentId?: string | null;
  author: ChatAuthor;
  authorName: string;
  text: string;
  now?: number;
}): ChatMessage {
  const now = new Date(params.now ?? Date.now()).toISOString();
  return {
    id: `msg_${crypto.randomUUID()}`,
    storeId: params.storeId,
    orderId: String(params.orderId),
    assignmentId: params.assignmentId ? String(params.assignmentId) : null,
    author: params.author,
    authorName: (params.authorName || (params.author === 'loja' ? 'Loja' : 'Entregador')).slice(0, 80),
    text: normalizeMessageText(params.text),
    createdAt: now,
    readByStoreAt: params.author === 'loja' ? now : null,
    readByDriverAt: params.author === 'entregador' ? now : null,
  };
}

/** Mensagens de um pedido, da mais antiga para a mais nova, com corte por pedido. */
export function messagesForOrder(messages: any[], storeId: string, orderId: string): ChatMessage[] {
  return (Array.isArray(messages) ? messages : [])
    .filter(m => m && m.orderId === String(orderId) && m.storeId === storeId)
    .slice(-MAX_MESSAGES_PER_ORDER);
}

/** Aplica o limite por pedido mantendo as mais recentes. */
export function trimMessages(messages: ChatMessage[]): ChatMessage[] {
  const byOrder = new Map<string, ChatMessage[]>();
  for (const message of messages) {
    const key = `${message.storeId}::${message.orderId}`;
    const list = byOrder.get(key) || [];
    list.push(message);
    byOrder.set(key, list);
  }
  const kept: ChatMessage[] = [];
  for (const list of byOrder.values()) kept.push(...list.slice(-MAX_MESSAGES_PER_ORDER));
  return kept.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/** Quantas mensagens o outro lado ainda não leu (usado no aviso do painel e do app). */
export function unreadCount(messages: any[], storeId: string, orderId: string, viewer: ChatAuthor): number {
  return messagesForOrder(messages, storeId, orderId).filter(message =>
    viewer === 'loja' ? !message.readByStoreAt : !message.readByDriverAt
  ).length;
}

/** Marca como lidas as mensagens do outro lado. Devolve true se algo mudou. */
export function markRead(messages: ChatMessage[], storeId: string, orderId: string, viewer: ChatAuthor, now = new Date().toISOString()): boolean {
  let changed = false;
  for (const message of messages) {
    if (message.storeId !== storeId || message.orderId !== String(orderId)) continue;
    if (viewer === 'loja' && !message.readByStoreAt && message.author === 'entregador') {
      message.readByStoreAt = now;
      changed = true;
    }
    if (viewer === 'entregador' && !message.readByDriverAt && message.author === 'loja') {
      message.readByDriverAt = now;
      changed = true;
    }
  }
  return changed;
}
