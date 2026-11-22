import crypto from 'crypto';
import { timelineStoreKey } from './order-timeline';

/** Opaque per-attempt topic. No token, address, driver or order ID leaves the server. */
export function trackingTopic(storeId: string, orderId: string, assignmentId: string): string {
  const secret = process.env.ADMIN_SESSION_SECRET;
  if (!secret || secret.length < 32) throw new Error('Tracking configuration unavailable');
  return `customer-tracking:${crypto.createHmac('sha256', secret)
    .update(JSON.stringify([timelineStoreKey(storeId), String(orderId), String(assignmentId)]))
    .digest('hex')}`;
}

/**
 * Tópico do app do entregador: um por loja. O app assina o tópico da loja em
 * que está escalado e recebe apenas "algo mudou" — os dados continuam vindo de
 * /api/v1/logistics com o token dele, nunca do payload do broadcast.
 * O tópico é um hash para não expor o id da loja em canais públicos.
 */
export function logisticsTopic(storeId: string): string {
  const secret = process.env.ADMIN_SESSION_SECRET;
  if (!secret || secret.length < 32) throw new Error('Realtime configuration unavailable');
  return `logistics:${crypto
    .createHmac('sha256', secret)
    .update(JSON.stringify(['logistics', timelineStoreKey(storeId)]))
    .digest('hex')}`;
}

async function broadcast(topics: Iterable<string>, revision: number): Promise<boolean> {
  const baseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!baseUrl || !key || !Number.isSafeInteger(revision) || revision < 1) return false;
  const list = [...new Set(topics)];
  if (list.length === 0) return true;
  try {
    const response = await fetch(`${baseUrl.replace(/\/$/, '')}/realtime/v1/api/broadcast`, {
      method: 'POST',
      headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: list.map(topic => ({ topic, event: 'updated', private: true, payload: { revision } })),
      }),
      signal: AbortSignal.timeout(2000),
      cache: 'no-store',
    });
    return response.ok;
  } catch {
    // O estado já foi gravado. O app do entregador mantém uma consulta lenta de
    // segurança justamente para recuperar avisos perdidos.
    return false;
  }
}

/**
 * Avisa, na mesma chamada, o cliente que acompanha o pedido (tópicos de
 * tracking) e o app do entregador (tópico da loja).
 *
 * Broadcast contains invalidation only; every snapshot must recheck authorization.
 */
export async function publishTrackingInvalidation(state: any, revision: number): Promise<boolean> {
  try {
    const now = Date.now();
    const active = new Set(['picked_up', 'in_transit', 'em_rota']);
    const assignments = (Array.isArray(state?.assignments) ? state.assignments : [])
      .filter((a: any) => a?.id && a.orderId && a.storeId && (active.has(a.status) ||
        [a.deliveredAt, a.canceledAt, a.releasedAt, a.updatedAt].some(value => {
          const at = Date.parse(value || '');
          return Number.isFinite(at) && at <= now && now - at <= 15 * 60_000;
        })))
      .sort((a: any, b: any) => Number(active.has(b.status)) - Number(active.has(a.status)))
      .slice(0, 200);

    const topics = new Set<string>(assignments.map((a: any) => trackingTopic(a.storeId, a.orderId, a.id)));

    // Aviso para o entregador: inclui lojas com atribuições ativas/recentes,
    // ofertas pendentes/recentes ou mensagens recentes no chat.
    const touchedStores = new Set<string>(assignments.map((a: any) => String(a.storeId)));
    for (const offer of Array.isArray(state?.offers) ? state.offers : []) {
      if (!offer?.storeId) continue;
      const offerAt = Date.parse(offer.updatedAt || offer.createdAt || '');
      const isRecent = Number.isFinite(offerAt) && offerAt <= now && now - offerAt <= 15 * 60_000;
      if (offer.status === 'pendente' || isRecent) {
        touchedStores.add(String(offer.storeId));
      }
    }
    for (const message of Array.isArray(state?.messages) ? state.messages : []) {
      if (!message?.storeId) continue;
      const msgAt = Date.parse(message.createdAt || '');
      if (Number.isFinite(msgAt) && msgAt <= now && now - msgAt <= 15 * 60_000) {
        touchedStores.add(String(message.storeId));
      }
    }
    for (const storeId of touchedStores) {
      try {
        topics.add(logisticsTopic(storeId));
      } catch {
        // Sem ADMIN_SESSION_SECRET configurado: segue só com tracking.
      }
    }
    return await broadcast(topics, revision);
  } catch {
    return false;
  }
}
