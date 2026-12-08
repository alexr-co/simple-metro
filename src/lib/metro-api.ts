/* Client for the WMATA proxy API (worker/index.ts), served by the same Worker
   as this app at /api/wmata. No API key in the browser; the Worker holds it.
   In dev, `npm run dev` runs the Worker inside Vite, so the same path works. */

import type {
  Station, Train, Incident, LineCode, StationTimes, ElevatorOutage, Vehicle,
} from './metro-data';

const BASE = '/api/wmata';

async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  const r = await fetch(`${BASE}/${path}`, { signal, headers: { Accept: 'application/json' } });
  if (!r.ok) throw new Error(`HTTP ${r.status} for ${path}`);
  return r.json() as Promise<T>;
}

export function getStations(signal?: AbortSignal): Promise<Station[]> {
  return getJson<Station[]>('stations', signal);
}

// Everything the arrivals board polls for, in one request. generatedAt (epoch
// ms) is when the proxy built the predictions snapshot — the rows' `min`
// values are baked in at that moment, so it's the honest "updated" time.
// nextInMs is how long until that snapshot goes stale; the next request after
// that makes the proxy fetch a fresh one, so the caller polls just after it.
// vehicles (every train's position, from the same snapshot) is only fetched
// when asked for: the desktop map needs it, phones don't.
export interface BoardResult {
  trains: Train[]; incidents: Incident[]; generatedAt: number; nextInMs: number;
  vehicles: Vehicle[] | null;
}

export async function getBoard(
  codes: string[], opts: { vehicles?: boolean } = {}, signal?: AbortSignal,
): Promise<BoardResult> {
  const b = await getJson<{
    trains: Train[]; incidents: Incident[]; ts: number; nextInMs: number; vehicles?: Vehicle[];
  }>(`board/${codes.join(',')}${opts.vehicles ? '?vehicles=1' : ''}`, signal);
  return {
    trains: b.trains, incidents: b.incidents, generatedAt: b.ts, nextInMs: b.nextInMs,
    vehicles: b.vehicles ?? null,
  };
}

export function getStationTimes(codes: string[], signal?: AbortSignal): Promise<StationTimes> {
  return getJson<StationTimes>(`station-times/${codes.join(',')}`, signal);
}

// codes = null: every station's outages (the desktop map shows them all).
export function getElevator(codes: string[] | null, signal?: AbortSignal): Promise<ElevatorOutage[]> {
  return getJson<ElevatorOutage[]>(codes ? `elevator/${codes.join(',')}` : 'elevator', signal);
}

// Re-export for convenience so consumers don't need to import from two places.
export type { Station, Train, Incident, LineCode, StationTimes, ElevatorOutage, Vehicle };
