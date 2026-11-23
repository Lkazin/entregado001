'use client';

import React, { useState } from 'react';
import {
  Bike,
  CheckCircle2,
  MapPin,
  MessageSquare,
  Printer,
  Search,
  ShieldAlert,
} from 'lucide-react';
import OrderStageTiming from '@/components/OrderStageTiming';
import { isPickupOrder } from '@/lib/order-fulfillment';

export interface CompletedOrderView {
  id: string;
  orderNumber: number;
  customerName: string;
  phone: string;
  address: string;
  region: string;
  itemsSummary: string;
  total: number;
  status: string;
  fulfillmentType?: 'delivery' | 'pickup';
  paymentMethod: 'pix_manual' | 'cash_delivery' | 'card_terminal' | string;
  driverName?: string | null;
  assignedDriverName?: string | null;
  createdAt: string;
  createdAtISO?: string;
  deliveredAt?: string;
  collectedAt?: string;
  forcedDelivery?: boolean;
  forcedByDriverName?: string;
  stageHistory?: Array<{ stage: string; at: string; reason?: string; attemptId?: string }>;
}

interface CompletedOrdersPanelProps {
  orders: CompletedOrderView[];
  now: number;
  onDetails: (orderId: string) => void;
  onPrint: (order: any) => void;
}

function completedTimestamp(order: CompletedOrderView): number {
  const candidates = [order.deliveredAt, order.collectedAt, order.createdAtISO, order.createdAt];
  for (const raw of candidates) {
    if (!raw) continue;
    const ms = Date.parse(raw);
    if (Number.isFinite(ms)) return ms;
  }
  return 0;
}

function formatCompletedWhen(order: CompletedOrderView): string {
  const raw = order.deliveredAt || order.collectedAt;
  if (raw) {
    const ms = Date.parse(raw);
    if (Number.isFinite(ms)) {
      return new Date(ms).toLocaleString('pt-BR', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
    }
  }
  return order.createdAt || 'Finalizado';
}

export default function CompletedOrdersPanel({
  orders,
  now,
  onDetails,
  onPrint,
}: CompletedOrdersPanelProps) {
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<'all' | 'delivery' | 'pickup'>('all');

  const sorted = [...orders].sort((a, b) => completedTimestamp(b) - completedTimestamp(a));
  const filtered = sorted.filter((order) => {
    const pickup = isPickupOrder(order);
    if (typeFilter === 'delivery' && pickup) return false;
    if (typeFilter === 'pickup' && !pickup) return false;
    const term = search.trim().toLowerCase();
    if (!term) return true;
    return [
      String(order.orderNumber),
      order.customerName,
      order.phone,
      order.address,
      order.region,
      order.itemsSummary,
      order.driverName,
      order.assignedDriverName,
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase()
      .includes(term);
  });

  const totalRevenue = orders.reduce((acc, order) => acc + (Number(order.total) || 0), 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-black text-white flex items-center gap-2">
            <CheckCircle2 className="w-5 h-5 text-emerald-400" />
            Pedidos Concluídos
          </h2>
          <p className="text-xs text-zinc-400">
            Histórico completo dos pedidos finalizados da loja (entregas e retiradas), preservado entre atualizações da página.
          </p>
        </div>

        <div className="flex items-center gap-3">
          <div className="px-3.5 py-2 rounded-xl bg-zinc-900 border border-zinc-800 text-right">
            <span className="text-[10px] text-zinc-500 uppercase font-bold block">Total Concluídos</span>
            <span className="text-sm font-black text-emerald-400">
              {orders.length} {orders.length === 1 ? 'pedido' : 'pedidos'}
            </span>
          </div>
          <div className="px-3.5 py-2 rounded-xl bg-zinc-900 border border-zinc-800 text-right">
            <span className="text-[10px] text-zinc-500 uppercase font-bold block">Valor Total</span>
            <span className="text-sm font-black text-white">
              R$ {totalRevenue.toFixed(2).replace('.', ',')}
            </span>
          </div>
        </div>
      </div>

      <div className="flex flex-col md:flex-row gap-3">
        <div className="flex flex-1 items-center gap-3 bg-zinc-900/60 border border-zinc-800/80 rounded-2xl p-3">
          <Search className="w-4 h-4 text-zinc-500 ml-1 shrink-0" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filtrar concluídos por número, cliente, telefone, endereço, itens ou entregador..."
            className="bg-transparent text-xs text-white placeholder-zinc-500 focus:outline-none w-full font-medium"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              className="text-xs text-zinc-500 hover:text-white px-2 py-0.5 rounded bg-zinc-800"
            >
              Limpar
            </button>
          )}
        </div>

        <div className="flex items-center gap-2" role="group" aria-label="Filtrar tipo de atendimento concluído">
          {(
            [
              ['all', 'Todos'],
              ['delivery', 'Entrega'],
              ['pickup', 'Retirada'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={typeFilter === key}
              onClick={() => setTypeFilter(key)}
              className={`min-h-11 px-3.5 py-2 rounded-xl text-xs font-bold transition ${
                typeFilter === key
                  ? 'bg-emerald-600 text-white'
                  : 'bg-zinc-900 border border-zinc-800 text-zinc-400 hover:text-white'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="p-12 text-center rounded-2xl bg-zinc-900/40 border border-zinc-800/60 space-y-3">
          <div className="w-12 h-12 rounded-full bg-zinc-800/60 border border-zinc-700/50 flex items-center justify-center mx-auto text-zinc-500">
            <CheckCircle2 className="w-6 h-6" />
          </div>
          <h3 className="text-sm font-bold text-white">Nenhum pedido concluído encontrado</h3>
          <p className="text-xs text-zinc-500 max-w-sm mx-auto">
            {search || typeFilter !== 'all'
              ? 'Nenhum pedido finalizado corresponde ao filtro atual.'
              : 'Os pedidos finalizados no atendimento aparecerão aqui automaticamente.'}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {filtered.map((order) => {
            const pickup = isPickupOrder(order);
            const phoneClean = (order.phone || '').replace(/\D/g, '');
            const waLink = phoneClean ? `https://wa.me/55${phoneClean}` : null;
            const driverLabel = order.driverName || order.assignedDriverName;

            return (
              <article
                key={order.id}
                className="bg-zinc-900/80 border border-emerald-900/60 hover:border-emerald-600/60 rounded-2xl p-4 space-y-3 shadow-lg relative overflow-hidden transition"
              >
                <div className="absolute top-0 left-0 bottom-0 w-1.5 bg-emerald-500/80" />

                <div className="flex items-center justify-between gap-2 pl-1">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-black text-white">#{order.orderNumber}</span>
                    <span className="px-2 py-0.5 rounded-full bg-emerald-950 border border-emerald-800/80 text-[10px] font-bold text-emerald-300 uppercase tracking-wide">
                      {pickup ? 'Retirado' : 'Concluído'}
                    </span>
                  </div>
                  <span className="text-[10px] font-mono text-zinc-400">
                    {formatCompletedWhen(order)}
                  </span>
                </div>

                <div className="space-y-1 text-xs pl-1">
                  <div className="flex items-center justify-between gap-2">
                    <strong className="text-white text-sm truncate">{order.customerName}</strong>
                    {waLink && (
                      <a
                        href={waLink}
                        target="_blank"
                        rel="noreferrer"
                        className="text-[10px] text-emerald-400 hover:text-emerald-300 flex items-center gap-1 bg-emerald-950/60 border border-emerald-800 px-2 py-0.5 rounded-md transition shrink-0"
                        title="Falar com o cliente no WhatsApp"
                      >
                        <MessageSquare className="w-3 h-3" />
                        <span>WhatsApp</span>
                      </a>
                    )}
                  </div>
                  <p className="text-zinc-400 text-[11px] truncate flex items-center gap-1">
                    <MapPin className="w-3 h-3 text-zinc-500 shrink-0" />
                    <span>{pickup ? 'Retirada no balcão da loja' : order.address}</span>
                  </p>
                  {!pickup && order.region && (
                    <p className="text-zinc-500 text-[10px] pl-4">{order.region}</p>
                  )}
                </div>

                <div className="p-2.5 bg-zinc-950/80 rounded-xl border border-zinc-800/80 text-[11px] text-zinc-300">
                  {order.itemsSummary}
                </div>

                {driverLabel && !pickup && (
                  <div className="p-1.5 bg-emerald-950/40 border border-emerald-800/50 rounded text-[10px] text-emerald-300 font-semibold flex items-center gap-1.5">
                    <Bike className="w-3.5 h-3.5 shrink-0" />
                    <span>Entregador: {driverLabel}</span>
                  </div>
                )}

                {order.forcedDelivery && (
                  <div className="p-1.5 rounded-lg bg-amber-950/60 border border-amber-700/60 text-[10px] text-amber-300 font-bold flex items-center gap-1">
                    <ShieldAlert className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                    <span>Entrega sem PIN ({order.forcedByDriverName || 'Motoboy'})</span>
                  </div>
                )}

                <OrderStageTiming order={order} now={now} />

                <div className="flex items-center justify-between pt-2 border-t border-zinc-800/60 pl-1">
                  <div className="flex flex-col">
                    <span className="text-[10px] text-zinc-500 font-bold uppercase">Valor do Pedido</span>
                    <span className="text-sm font-black text-white">
                      R$ {Number(order.total || 0).toFixed(2).replace('.', ',')}
                    </span>
                  </div>
                  <span className="text-[10px] text-zinc-400 font-medium px-2 py-1 rounded bg-zinc-800">
                    {order.paymentMethod === 'pix_manual'
                      ? 'Pix'
                      : order.paymentMethod === 'cash_delivery'
                        ? 'Dinheiro'
                        : 'Cartão'}
                  </span>
                </div>

                <div className="pt-2 border-t border-zinc-800/60 flex items-center justify-between gap-2 pl-1">
                  <button
                    type="button"
                    onClick={() => onDetails(order.id)}
                    className="flex-1 min-h-10 py-2 px-3 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-200 hover:text-white font-bold text-xs transition"
                  >
                    Ver detalhes
                  </button>
                  <button
                    type="button"
                    onClick={() => onPrint(order)}
                    className="min-h-10 px-3 py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-300 hover:text-white transition"
                    title="Imprimir Cupom Térmico"
                    aria-label={`Imprimir pedido #${order.orderNumber}`}
                  >
                    <Printer className="w-4 h-4" />
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
