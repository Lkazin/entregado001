export type DeliveryWaitLevel = 'ok' | 'warning' | 'critical';

export interface DeliveryWaitInput {
  waitingGateStartedAt?: string | null;
  waitingGateLimitMinutes?: number | null;
  gateWaitExtendedMinutes?: number | null;
  pickedUpAt?: string | null;
  pickupConfirmedAt?: string | null;
  acceptedAt?: string | null;
  createdAt?: string | null;
  stageHistory?: Array<{ stage?: string; status?: string; at?: string }>;
  routeEstimate?: {
    cumulativeDurationSeconds?: number | null;
    durationSeconds?: number | null;
  } | null;
}

export interface DeliveryWaitMetrics {
  startedAt: string | null;
  isAtGate: boolean;
  waitMinutes: number;
  targetMinutes: number;
  percent: number;
  barPercent: number;
  level: DeliveryWaitLevel;
  label: string;
}

const DEFAULT_ROUTE_WAIT_TARGET_MINUTES = 30;
const DEFAULT_GATE_WAIT_LIMIT_MINUTES = 5;

function parseTimestamp(value?: string | null): number {
  if (!value) return NaN;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : NaN;
}

function resolveStartTimestamp(input: DeliveryWaitInput): { startedAt: string | null; startedMs: number; isAtGate: boolean } {
  const gateMs = parseTimestamp(input.waitingGateStartedAt);
  if (Number.isFinite(gateMs)) {
    return { startedAt: input.waitingGateStartedAt!, startedMs: gateMs, isAtGate: true };
  }

  const historyPickup = (input.stageHistory || []).find((entry) =>
    ['picked_up', 'in_transit', 'em_entrega'].includes(String(entry?.stage || entry?.status || '')) &&
    Number.isFinite(parseTimestamp(entry?.at))
  );

  const candidates = [
    input.pickedUpAt,
    input.pickupConfirmedAt,
    historyPickup?.at,
    input.acceptedAt,
    input.createdAt,
  ];

  for (const candidate of candidates) {
    const ms = parseTimestamp(candidate);
    if (Number.isFinite(ms)) {
      return { startedAt: candidate!, startedMs: ms, isAtGate: false };
    }
  }

  return { startedAt: null, startedMs: NaN, isAtGate: false };
}

/**
 * Calcula tempo parado/em espera e a porcentagem em relação à meta da parada.
 */
export function calculateDeliveryWait(
  input: DeliveryWaitInput,
  now = Date.now(),
  overrideCumulativeDurationSeconds?: number | null
): DeliveryWaitMetrics {
  const { startedAt, startedMs, isAtGate } = resolveStartTimestamp(input);

  const targetMinutes = isAtGate
    ? Math.max(1, (Number(input.waitingGateLimitMinutes) || DEFAULT_GATE_WAIT_LIMIT_MINUTES) + (Number(input.gateWaitExtendedMinutes) || 0))
    : (() => {
        const cumulative = overrideCumulativeDurationSeconds ?? input.routeEstimate?.cumulativeDurationSeconds;
        if (typeof cumulative === 'number' && Number.isFinite(cumulative) && cumulative > 0) {
          return Math.max(20, Math.ceil(cumulative / 60) + 10);
        }
        return DEFAULT_ROUTE_WAIT_TARGET_MINUTES;
      })();

  if (!Number.isFinite(startedMs)) {
    return {
      startedAt: null,
      isAtGate,
      waitMinutes: 0,
      targetMinutes,
      percent: 0,
      barPercent: 0,
      level: 'ok',
      label: isAtGate ? 'No portão' : 'Em rota',
    };
  }

  const elapsedMs = Math.max(0, now - startedMs);
  const waitMinutes = Math.floor(elapsedMs / 60000);
  const percent = Math.min(999, Math.max(0, Math.round((elapsedMs / (targetMinutes * 60000)) * 100)));
  const barPercent = Math.min(100, percent);
  const level: DeliveryWaitLevel = percent >= 90 ? 'critical' : percent >= 60 ? 'warning' : 'ok';

  const label = isAtGate
    ? `${waitMinutes} min no portão`
    : waitMinutes === 0
      ? 'Recém retirada (0 min)'
      : `${waitMinutes} min parada`;

  return {
    startedAt,
    isAtGate,
    waitMinutes,
    targetMinutes,
    percent,
    barPercent,
    level,
    label,
  };
}
