'use client';

import React, { useState, useEffect, useRef, useCallback } from 'react';
import dynamic from 'next/dynamic';
import { Bike, Navigation, MapPin, Phone, RefreshCw, CheckCircle2, Clock, AlertTriangle, User } from 'lucide-react';
import { calculateDeliveryWait } from '@/lib/logistics/delivery-wait';

const TrackingMap = dynamic(() => import('@/components/TrackingMap'), {
  ssr: false,
  loading: () => (
    <div className="w-full h-80 rounded-2xl bg-zinc-900 border border-zinc-800 flex items-center justify-center text-xs text-zinc-500 animate-pulse">
      Carregando mapa logístico...
    </div>
  )
});

interface DriverInTransit {
  driverId: string;
  name: string;
  phone: string | null;
  vehiclePlate: string | null;
  presence: string;
  activeOrdersCount: number;
  location: {
    latitude: number;
    longitude: number;
    heading?: number | null;
    speed?: number | null;
    updatedAt?: string;
  } | null;
  assignments: Array<{
    id: string;
    orderId?: string;
    orderNumber: number | string;
    address: string;
    region: string;
    destinationCoordinates?: {latitude:number;longitude:number} | null;
    status: string;
    sequence?: number;
    acceptedAt?: string | null;
    pickedUpAt?: string | null;
    createdAt?: string | null;
    waitingGateStartedAt?: string | null;
    waitingGateLimitMinutes?: number | null;
    gateWaitExtendedMinutes?: number | null;
    stageHistory?: Array<{ stage?: string; status?: string; at?: string }>;
    routeEstimate?: {
      distanceMeters?: number;
      durationSeconds?: number;
      cumulativeDurationSeconds?: number;
      calculatedAt?: string;
      mode?: string;
    } | null;
  }>;
}

interface DriverInTransitListProps {
  focusedDriverId?: string | null;
  onOpenOrderDetail?: (orderIdOrNum: string) => void;
}

export default function DriverInTransitList({ focusedDriverId, onOpenOrderDetail }: DriverInTransitListProps = {}) {
  const [drivers, setDrivers] = useState<DriverInTransit[]>([]);
  const [storeLocation, setStoreLocation] = useState<any>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [selectedDriverId, setSelectedDriverId] = useState<string | null>(null);
  const [selectedDriverRoute, setSelectedDriverRoute] = useState<[number, number][]>([]);
  const [now, setNow] = useState(Date.now);
  const [extendingNotice, setExtendingNotice] = useState<string>('');

  const storeIdHeader = process.env.NEXT_PUBLIC_STORE_ID || 'store_bella_pizza';
  const buildAdminHeaders = () => {
    const adminToken = typeof window !== 'undefined' ? sessionStorage.getItem('novaesweb_admin_token') : null;
    return {
      'Content-Type': 'application/json',
      'x-store-id': storeIdHeader,
      ...(adminToken ? { 'x-admin-token': adminToken, Authorization: `Bearer ${adminToken}` } : {}),
    };
  };

  const handleExtendGateWait = async (asgId: string, orderNumber: any, addMinutes: number) => {
    try {
      const res = await fetch('/api/v1/logistics/gate-wait-extend', {
        method: 'POST',
        headers: buildAdminHeaders(),
        body: JSON.stringify({ assignmentId: asgId, orderNumber, addMinutes }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.success) {
        setExtendingNotice(`✓ +${addMinutes} min concedidos ao pedido #${orderNumber}!`);
        setTimeout(() => setExtendingNotice(''), 4000);
        fetchTracking();
      } else {
        alert(data?.error || 'Não foi possível acrescentar tempo.');
      }
    } catch {
      alert('Falha de conexão com o servidor.');
    }
  };
  const trackingRequest = useRef<AbortController | null>(null);
  const routeRequest = useRef<AbortController | null>(null);
  const routeKey = useRef('');
  const lastRouteRequest = useRef({key: '', at: 0});

  const locationAge = (driver: DriverInTransit) => {
    const timestamp = Date.parse(driver.location?.updatedAt || '');
    return Number.isFinite(timestamp) && timestamp <= now + 5000 ? Math.max(0, now - timestamp) : Infinity;
  };

  useEffect(() => {
    if (focusedDriverId) {
      setSelectedDriverId(focusedDriverId);
    }
  }, [focusedDriverId]);

  const fetchTracking = useCallback(async () => {
    if (trackingRequest.current) return;
    const controller = new AbortController();
    trackingRequest.current = controller;
    const timeout = setTimeout(() => controller.abort(), 12000);
    try {
      const res = await fetch('/api/v1/logistics/tracking-store-drivers', {
        headers: buildAdminHeaders(),
        cache: 'no-store', signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (res.status === 401 || res.status === 403) { setDrivers([]); setStoreLocation(null); return; }
      if (res.ok) {
        const data = await res.json().catch(() => null);
        if (!controller.signal.aborted && data && data.success) {
          setDrivers(data.driversInTransit || []);
          setStoreLocation(data.store);
        }
      }
    } catch (e) {
    } finally {
      clearTimeout(timeout);
      if (!controller.signal.aborted) { setNow(Date.now()); setIsLoading(false); }
      if (trackingRequest.current === controller) trackingRequest.current = null;
    }
  }, []);

  useEffect(() => {
    fetchTracking();
    const interval = setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') fetchTracking();
    }, 4000);
    const clock = setInterval(() => setNow(Date.now()), 5000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') fetchTracking();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(interval);
      clearInterval(clock);
      document.removeEventListener('visibilitychange', onVisible);
      trackingRequest.current?.abort();
      trackingRequest.current = null;
      routeRequest.current?.abort();
    };
  }, [fetchTracking]);

  const handleSelectDriver = (drv: DriverInTransit) => {
    setSelectedDriverId(drv.driverId);
  };

  const selectedDriver = drivers.find(d => d.driverId === selectedDriverId) || drivers[0];
  const selectedLocation = selectedDriver && locationAge(selectedDriver) <= 120000 ? selectedDriver.location : null;

  useEffect(() => {
    const destination = selectedDriver?.assignments?.[0]?.destinationCoordinates;
    const key = selectedDriver && destination ? `${selectedDriver.driverId}:${selectedDriver.assignments[0].id}:${destination.latitude}:${destination.longitude}` : '';
    if (routeKey.current !== key || !selectedLocation) {
      routeRequest.current?.abort();
      routeRequest.current = null;
      setSelectedDriverRoute([]);
      routeKey.current = key;
    }
    if (!key || !selectedLocation || !destination || !Number.isFinite(destination.latitude) || !Number.isFinite(destination.longitude)) return;
    if (routeRequest.current || (lastRouteRequest.current.key === key && now-lastRouteRequest.current.at < 30000)) return;
    const controller = new AbortController();
    routeRequest.current = controller;
    const timeout = setTimeout(() => controller.abort(), 12000);
    lastRouteRequest.current = {key, at: now};
    const adminToken = sessionStorage.getItem('novaesweb_admin_token');
    void fetch(`/api/v1/logistics/osrm-route?from=${selectedLocation.longitude},${selectedLocation.latitude}&to=${destination.longitude},${destination.latitude}`, {
      headers: adminToken ? {'x-admin-token':adminToken} : undefined, cache: 'no-store', signal: controller.signal,
    }).then(async response => {
      const data = response.ok ? await response.json() : null;
      if (!controller.signal.aborted && routeKey.current === key) setSelectedDriverRoute(Array.isArray(data?.coordinates) ? data.coordinates : []);
    }).catch(() => {
      if (!controller.signal.aborted && routeKey.current === key) setSelectedDriverRoute([]);
    }).finally(() => { clearTimeout(timeout); if (routeRequest.current === controller) routeRequest.current = null; });
  }, [selectedDriver, selectedLocation, now]);

  return (
    <div className="space-y-6">
      
      {/* Topo: Estatísticas e Atualizar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h3 className="font-extrabold text-base text-white flex items-center gap-2">
            <Bike className="w-5 h-5 text-orange-500" />
            <span>Motoboys em Percurso & Rastreamento ao Vivo</span>
            <span className="px-2.5 py-0.5 rounded-full bg-orange-950 border border-orange-700/60 text-orange-400 text-xs font-bold">
              {drivers.length} {drivers.length === 1 ? 'motoboy em rota' : 'motoboys em rota'}
            </span>
          </h3>
          <p className="text-xs text-zinc-400">
            Posições atualizadas automaticamente pelo GPS do aplicativo. Confira o horário do último sinal.
          </p>
        </div>

        <button
          onClick={fetchTracking}
          className="px-3 py-1.5 rounded-xl bg-zinc-900 border border-zinc-800 hover:bg-zinc-800 text-xs font-bold text-zinc-300 flex items-center gap-1.5 self-start sm:self-auto transition"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin text-orange-500' : ''}`} />
          <span>Atualizar Posições</span>
        </button>
      </div>

      {/* Grid: Mapa Amplo e Lista de Entregadores */}
      {extendingNotice && (
        <div className="px-3.5 py-2.5 rounded-xl bg-emerald-950 border border-emerald-600/70 text-emerald-300 text-xs font-bold flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-400" />
          <span>{extendingNotice}</span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        
        {/* Coluna 1 e 2: Mapa MapLibre GL Interativo */}
        <div className="lg:col-span-2 space-y-3">
          <TrackingMap
            height="440px"
            storeLocation={storeLocation ? {
              latitude: storeLocation.latitude,
              longitude: storeLocation.longitude,
              label: storeLocation.name || 'Loja ativa'
            } : null}
            driverLocation={selectedLocation ? {
              latitude: selectedLocation.latitude,
              longitude: selectedLocation.longitude,
              name: selectedDriver.name
            } : null}
            destinationLocation={selectedDriver?.assignments?.[0]?.destinationCoordinates || null}
            routeCoordinates={selectedDriverRoute}
          />

          <div className="flex items-center justify-between px-3 py-2 rounded-xl bg-zinc-900/80 border border-zinc-800 text-xs text-zinc-400">
            <div className="flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-orange-500 animate-pulse" />
              <span>
                {selectedDriver ? `Focando em: ${selectedDriver.name} (${selectedDriver.vehiclePlate || 'Sem placa'})` : (storeLocation?.name || 'Rastreamento ao vivo')}
              </span>
            </div>
            {selectedDriver?.location?.updatedAt && (
              <span className="text-[11px] text-zinc-500 font-mono">
                GPS: {new Date(selectedDriver.location.updatedAt).toLocaleTimeString('pt-BR')}
              </span>
            )}
          </div>
        </div>

        {/* Coluna 3: Lista de Motoboys em Trânsito */}
        <div className="space-y-3">
          <h4 className="text-xs font-black uppercase tracking-wider text-zinc-400 flex items-center justify-between">
            <span>Entregadores Ativos ({drivers.length})</span>
            <span className="text-[10px] text-zinc-500">Clique para focar no mapa</span>
          </h4>

          {drivers.length === 0 ? (
            <div className="p-8 rounded-2xl bg-zinc-900/50 border border-zinc-800 text-center space-y-2">
              <div className="w-10 h-10 rounded-xl bg-zinc-800 flex items-center justify-center text-zinc-500 mx-auto">
                <Bike className="w-5 h-5" />
              </div>
              <p className="text-xs font-bold text-zinc-300">Nenhum motoboy em rota no momento</p>
              <p className="text-[11px] text-zinc-500">
                Assim que um motoboy confirmar a retirada de pedidos no app, ele aparecerá aqui com rastreamento contínuo.
              </p>
            </div>
          ) : (
            <div className="space-y-2.5 max-h-[440px] overflow-y-auto pr-1">
              {drivers.map(drv => {
                const isSelected = drv.driverId === selectedDriver?.driverId;

                return (
                  <div
                    key={drv.driverId}
                    onClick={() => handleSelectDriver(drv)}
                    role="button" tabIndex={0} aria-pressed={isSelected}
                    onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') {event.preventDefault(); handleSelectDriver(drv);} }}
                    className={`p-3.5 rounded-xl border cursor-pointer transition ${
                      isSelected
                        ? 'bg-orange-950/30 border-orange-600/80 ring-1 ring-orange-500/30'
                        : 'bg-zinc-900/70 border-zinc-800 hover:border-zinc-700'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <div className="w-7 h-7 rounded-lg bg-orange-600/20 text-orange-400 border border-orange-500/30 flex items-center justify-center font-bold text-xs">
                          🏍️
                        </div>
                        <div>
                          <p className="font-bold text-white text-xs">{drv.name}</p>
                          <p className="text-[11px] text-zinc-400 font-mono">
                            {drv.vehiclePlate || 'Sem placa cadastrada'}
                          </p>
                        </div>
                      </div>

                      <span className="px-2 py-0.5 rounded-full bg-zinc-800 border border-zinc-700 text-zinc-300 text-[10px] font-bold">
                        {drv.activeOrdersCount} {drv.activeOrdersCount === 1 ? 'pedido' : 'pedidos'}
                      </span>
                    </div>

                    {/* Pedidos em entrega */}
                    {drv.assignments && drv.assignments.length > 0 && (
                      <div className="mt-2.5 pt-2 border-t border-zinc-800/80 space-y-1.5">
                        {drv.assignments.map((asg, idx) => {
                          const wait = calculateDeliveryWait(asg, now);
                          const badgeColors =
                            wait.level === 'critical'
                              ? 'bg-rose-950/90 border-rose-700/70 text-rose-300'
                              : wait.level === 'warning'
                              ? 'bg-amber-950/90 border-amber-700/70 text-amber-300'
                              : 'bg-emerald-950/80 border-emerald-800/70 text-emerald-300';
                          const barColors =
                            wait.level === 'critical'
                              ? 'bg-rose-500'
                              : wait.level === 'warning'
                              ? 'bg-amber-400'
                              : 'bg-emerald-500';
                          const estMin = typeof asg.routeEstimate?.durationSeconds === 'number' && Number.isFinite(asg.routeEstimate.durationSeconds)
                            ? Math.ceil(asg.routeEstimate.durationSeconds / 60)
                            : null;
                          const estKm = typeof asg.routeEstimate?.distanceMeters === 'number' && Number.isFinite(asg.routeEstimate.distanceMeters)
                            ? (asg.routeEstimate.distanceMeters / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })
                            : null;
                          const cumMin = typeof asg.routeEstimate?.cumulativeDurationSeconds === 'number' && Number.isFinite(asg.routeEstimate.cumulativeDurationSeconds)
                            ? Math.ceil(asg.routeEstimate.cumulativeDurationSeconds / 60)
                            : null;

                          return (
                            <div key={asg.id} className="p-2 rounded-lg bg-zinc-950/70 border border-zinc-800/80 space-y-1.5 mb-1">
                              <div className="flex items-center justify-between gap-1.5 text-[11px] text-zinc-300">
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <span className={`px-1.5 py-0.5 rounded font-black text-[10px] ${idx === 0 ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-600/50' : 'bg-zinc-800 text-zinc-400'}`}>
                                    {idx + 1}º
                                  </span>
                                  {onOpenOrderDetail ? (
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        onOpenOrderDetail(String(asg.orderId || asg.orderNumber));
                                      }}
                                      className="font-bold text-amber-400 hover:text-amber-300 underline decoration-dotted font-mono"
                                      title="Ver detalhes do pedido"
                                    >
                                      #{asg.orderNumber}
                                    </button>
                                  ) : (
                                    <span className="font-bold text-amber-400 font-mono">#{asg.orderNumber}</span>
                                  )}
                                  <span className="text-zinc-600">•</span>
                                  <span className="truncate text-zinc-400">{asg.address}</span>
                                </div>
                                <span className={`shrink-0 px-1.5 py-0.5 rounded border text-[10px] font-extrabold font-mono ${badgeColors}`}>
                                  {wait.percent}%
                                </span>
                              </div>

                              {/* Tempo parado / espera + barra + estimativa de trajeto */}
                              <div className="space-y-1">
                                <div className="flex items-center justify-between gap-2 text-[10px] text-zinc-400">
                                  <span className="flex items-center gap-1 font-semibold">
                                    <Clock className="w-3 h-3 text-zinc-400" />
                                    <span>{wait.label}</span>
                                    <span className="text-zinc-600">·</span>
                                    <span className="text-zinc-500">meta {wait.targetMinutes}min</span>
                                  </span>
                                  {estMin !== null && (
                                    <span className="text-sky-300 font-semibold shrink-0">
                                      🛵 {estMin} min{estKm ? ` (${estKm} km)` : ''}{cumMin && idx > 0 ? ` · acum. ${cumMin}m` : ''}
                                    </span>
                                  )}
                                </div>
                                <div className="w-full h-1.5 rounded-full bg-zinc-800 overflow-hidden">
                                  <div
                                    className={`h-full rounded-full transition-all duration-300 ${barColors}`}
                                    style={{ width: `${wait.barPercent}%` }}
                                  />
                                </div>
                              </div>

                              <div className="flex items-center justify-between text-[10px] pt-1 border-t border-zinc-800/60">
                                <span className="text-zinc-500 font-bold">⏱️ Espera no Portão:</span>
                                <div className="flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={e => {
                                      e.stopPropagation();
                                      handleExtendGateWait(asg.id, asg.orderNumber, 3);
                                    }}
                                    className="px-2 py-0.5 rounded bg-zinc-800 hover:bg-orange-600 hover:text-white border border-zinc-700 text-zinc-300 font-bold transition"
                                    title="Dar +3 minutos de espera no portão"
                                  >
                                    +3 min
                                  </button>
                                  <button
                                    type="button"
                                    onClick={e => {
                                      e.stopPropagation();
                                      handleExtendGateWait(asg.id, asg.orderNumber, 5);
                                    }}
                                    className="px-2 py-0.5 rounded bg-zinc-800 hover:bg-orange-600 hover:text-white border border-zinc-700 text-zinc-300 font-bold transition"
                                    title="Dar +5 minutos de espera no portão"
                                  >
                                    +5 min
                                  </button>
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {/* Ações Rápidas */}
                    <div className="mt-3 flex items-center justify-between pt-2 border-t border-zinc-800/60 text-xs">
                      {locationAge(drv) <= 30000 ? (
                        <span className="text-[10px] text-emerald-400 flex items-center gap-1 font-bold">
                          <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                          GPS atualizado
                        </span>
                      ) : (
                        <span className="text-[10px] text-amber-400 flex items-center gap-1 font-bold">
                          <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
                          {locationAge(drv) <= 120000 ? 'Sinal desatualizado' : 'Aguardando sinal de GPS'}
                        </span>
                      )}

                      {drv.phone && (
                        <a
                          href={`https://wa.me/55${drv.phone.replace(/\D/g, '')}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={e => e.stopPropagation()}
                          className="px-2 py-1 rounded-md bg-emerald-950/80 border border-emerald-800/60 hover:bg-emerald-900 text-emerald-300 text-[10px] font-bold flex items-center gap-1 transition"
                        >
                          <Phone className="w-3 h-3" />
                          WhatsApp
                        </a>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

      </div>

    </div>
  );
}
