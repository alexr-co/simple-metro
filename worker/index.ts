/* WMATA proxy API, served under /api/wmata/* by the same Worker that serves
 * the React app's static files (see wrangler.toml).
 *
 * All WMATA data lives in one Durable Object (WmataCache), shared by every
 * user. Nothing runs on a schedule: when a request finds a piece of data
 * missing or older than its max age, the DO fetches it from WMATA, stores
 * it, and answers. Concurrent requests share a single fetch, so WMATA sees
 * at most one call per data kind per max age, and none when nobody is using
 * the app.
 *
 * Predictions come from WMATA's GTFS-Realtime TripUpdates feed (the same one
 * wmata.com uses), which has real predicted arrival times for every upcoming
 * train at every platform, not just the nearest ~3 like the legacy
 * GetPrediction endpoint. GetPrediction is kept only as a fallback if the
 * GTFS-RT feed is unavailable.
 *
 * The same refresh also reads the VehiclePositions feed: every train's line,
 * direction, current or next stop and GPS position. That's where car counts
 * come from, and it's what the desktop map draws.
 *
 * Routes: /board/:codes (what the app polls: predictions + incidents in one
 * request; add ?vehicles=1 for every train's position too), /stations,
 * /incidents, /station-times/:codes, /elevator (all stations) or
 * /elevator/:codes, /health.
 */

import { DurableObject } from 'cloudflare:workers';

interface Env {
  WMATA_DO: DurableObjectNamespace<WmataCache>;
  WMATA_KEY: string;
}

// ── domain types (shape matches src/lib/metro-data.ts) ───────────────────────
type LineCode = 'RD' | 'OR' | 'SV' | 'BL' | 'YL' | 'GR';
const VALID_LINES: readonly LineCode[] = ['RD', 'OR', 'SV', 'BL', 'YL', 'GR'];
const isValidLine = (s: unknown): s is LineCode =>
  typeof s === 'string' && (VALID_LINES as readonly string[]).includes(s);

interface StationAddress { street: string; city: string; state: string; zip: string }
interface Station {
  name: string; codes: string[]; lines: LineCode[];
  lat?: number; lon?: number; address?: StationAddress;
}
interface Train {
  line: LineCode | null;
  dest: string;          // canonical full name resolved from destCode (e.g. "New Carrollton")
  destCode: string | null;  // station code, kept for downstream lookups
  cars: string | null;
  min: string;
  group: string;
  loc: string;
}
interface Incident { lines: LineCode[]; type: string; text: string }
// A train in service, from VehiclePositions.
interface Vehicle {
  id: string;              // GTFS trip_id
  line: LineCode;
  dir: 0 | 1;              // GTFS direction_id
  stop: string;            // platform code of the stop it's at or heading to
  at: boolean;             // true: stopped at `stop`; false: on its way there
  lat: number | null;
  lon: number | null;
  cars: number | null;
  dest: string | null;     // platform code of the trip's last stop, from TripUpdates
}
// One refresh's worth of live data: every platform's predictions and every
// train's position, fetched together.
interface Live { trains: Train[]; vehicles: Vehicle[] }
// Everything the arrivals board needs in one round trip. `ts` is when the
// predictions were fetched (their `min` values are baked in then), so it's
// the honest "updated" time. `nextInMs` is how long until they go stale;
// it's relative (computed at read time) so client clock skew can't throw off
// poll timing.
interface Board {
  trains: Train[]; incidents: Incident[]; ts: number; nextInMs: number;
  vehicles?: Vehicle[];    // only when asked for (?vehicles=1)
}

// ── cache freshness ─────────────────────────────────────────────────────────
// How old each stored piece of data may be before the next request for it
// fetches a fresh copy. Live (predictions and train positions): WMATA
// regenerates its rail GTFS-RT feeds about every 5s (measured Oct 2026: median
// gap 5s for both TripUpdates and VehiclePositions), so anything fresher gains
// nothing.
const MAX_AGE_MS = {
  live: 5_000,
  incidents: 60_000,
  elevator: 5 * 60_000,
  stations: 24 * 60 * 60_000,
  stationtimes: 24 * 60 * 60_000,
} as const;
type CacheKey = keyof typeof MAX_AGE_MS;
// After a failed fetch, keep serving the last good copy and wait this long
// before asking WMATA again, so an outage doesn't turn every request into a
// retry.
const RETRY_AFTER_FAILURE_MS = 5_000;
// A stored value and the epoch-ms time it was fetched.
interface Cached<T> { value: T; ts: number }

// Info-tab data: first/last train times and elevator/escalator outages.
type Weekday = 'Monday' | 'Tuesday' | 'Wednesday' | 'Thursday' | 'Friday' | 'Saturday' | 'Sunday';
const WEEKDAYS: readonly Weekday[] =
  ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
interface SchedTrain { time: string; dest: string }   // dest = canonical station name
interface DaySched { open: string; first: SchedTrain[]; last: SchedTrain[] }
type WeekSched = Partial<Record<Weekday, DaySched>>;
type StationTimes = Record<string, WeekSched>;          // keyed by platform code
interface ElevatorOutage {
  station: string;                                       // platform code
  unit: 'ELEVATOR' | 'ESCALATOR';
  location: string;
  reason: string;
  returns: string | null;                               // ISO estimated return, if any
}

// ── per-code subset helpers ──────────────────────────────────────────────────
// Used inside the DO's get methods, so filtering happens before
// the RPC response leaves it — a few KB per request instead of the full
// ~85 KiB snapshot.
function filterTrains(all: Train[], codes: string[]): Train[] {
  const codeSet = new Set(codes);
  return all.filter((t) => codeSet.has(t.loc));
}
function filterElevator(all: ElevatorOutage[], codes: string[]): ElevatorOutage[] {
  const codeSet = new Set(codes);
  return all.filter((e) => codeSet.has(e.station));
}
function subsetStationTimes(all: StationTimes, codes: string[]): StationTimes {
  const subset: StationTimes = {};
  for (const code of codes) if (all[code]) subset[code] = all[code];
  return subset;
}

// ── Durable Object: the single shared cache of WMATA data. ──────────────────
// One global instance (named "global"), pinned to eastern North America
// because DC users and WMATA's servers both live there. Every Cloudflare
// location reads the same copy, so all users see the same data.
//
// The get methods take station codes and filter inside the DO, so a typical
// request transfers only the caller's stations, not the whole system. The
// WMATA fetching and protobuf parsing happen in here too, which keeps them to
// one place no matter how many requests arrive at once.
export class WmataCache extends DurableObject<Env> {
  // In-flight fetches by key, so concurrent requests for stale data share one.
  private inflight = new Map<CacheKey, Promise<Cached<unknown>>>();
  // When each key's last fetch failed, for RETRY_AFTER_FAILURE_MS.
  private failedAt = new Map<CacheKey, number>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Cleanup from the old scheduled-refresh design: cancel its self-renewing
    // 5s alarm and drop the keys it stored data under. Both are cheap no-ops
    // once done; this can be removed after one deploy has run it.
    ctx.blockConcurrencyWhile(async () => {
      await ctx.storage.deleteAlarm();
      await ctx.storage.delete([
        'predictions', 'predictions:all', 'predictions:ts',
        'incidents', 'stations', 'stationtimes', 'elevator',
        'cache:predictions',   // renamed to cache:live when train positions were added
      ]);
    });
  }

  async getBoard(codes: string[], withVehicles = false): Promise<Board> {
    // Incidents are best-effort: the board still works without them.
    const [live, incidents] = await Promise.all([
      this.load('live', () => this.fetchLive()),
      this.load('incidents', () => fetchIncidents(this.env))
        .then((c) => c.value, () => [] as Incident[]),
    ]);
    return {
      trains: filterTrains(live.value.trains, codes),
      incidents,
      ts: live.ts,
      nextInMs: Math.max(0, live.ts + MAX_AGE_MS.live - Date.now()),
      ...(withVehicles ? { vehicles: live.value.vehicles } : {}),
    };
  }
  async getStations(): Promise<Station[]> {
    return applyNameOverrides((await this.stations()).value);
  }
  async getIncidents(): Promise<Incident[]> {
    return (await this.load('incidents', () => fetchIncidents(this.env))).value;
  }
  async getStationTimes(codes: string[]): Promise<StationTimes> {
    const all = await this.load('stationtimes',
      async () => fetchStationTimes(this.env, await this.codeToName()));
    return subsetStationTimes(all.value, codes);
  }
  // codes = null: every station's outages.
  async getElevator(codes: string[] | null): Promise<ElevatorOutage[]> {
    const all = await this.load('elevator', () => fetchElevator(this.env));
    return codes ? filterElevator(all.value, codes) : all.value;
  }

  // Returns the stored copy of `key` if it's younger than its max age;
  // otherwise fetches a fresh one. If that fails, serves the stored copy
  // however old it is, and only throws when there's nothing stored at all.
  private async load<T>(key: CacheKey, fetcher: () => Promise<T>): Promise<Cached<T>> {
    const stored = await this.ctx.storage.get<Cached<T>>(`cache:${key}`);
    const now = Date.now();
    if (stored && now - stored.ts < MAX_AGE_MS[key]) return stored;
    if (stored && now - (this.failedAt.get(key) ?? 0) < RETRY_AFTER_FAILURE_MS) return stored;
    try {
      return await this.refresh(key, fetcher);
    } catch (e) {
      console.error(`${key} fetch failed`, e);
      if (stored) return stored;
      throw e;
    }
  }

  private refresh<T>(key: CacheKey, fetcher: () => Promise<T>): Promise<Cached<T>> {
    const existing = this.inflight.get(key) as Promise<Cached<T>> | undefined;
    if (existing) return existing;
    const p = (async () => {
      try {
        const entry: Cached<T> = { value: await fetcher(), ts: Date.now() };
        await this.ctx.storage.put(`cache:${key}`, entry);
        this.failedAt.delete(key);
        return entry;
      } catch (e) {
        this.failedAt.set(key, Date.now());
        throw e;
      }
    })().finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return p;
  }

  private stations(): Promise<Cached<Station[]>> {
    return this.load('stations', () => fetchStations(this.env));
  }
  // Station code → canonical name, used to fill in destination names.
  private async codeToName(): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    for (const s of applyNameOverrides((await this.stations()).value)) {
      for (const code of s.codes) map.set(code, s.name);
    }
    return map;
  }

  // GTFS-RT TripUpdates (real predictions, full horizon, all trains), with
  // the legacy GetPrediction endpoint (nearest ~3 per platform) as a fallback
  // so the board never goes blank if the protobuf feed hiccups. Train
  // positions (VehiclePositions) are fetched alongside.
  private async fetchLive(): Promise<Live> {
    // Destination names resolve against the station list. If it's
    // unavailable, predictions are still served with WMATA's raw names.
    let codeToName = new Map<string, string>();
    let stationsForFuzzy: Station[] = [];
    try {
      stationsForFuzzy = applyNameOverrides((await this.stations()).value);
      codeToName = await this.codeToName();
    } catch (e) {
      console.warn('stations unavailable for prediction enrichment; keeping raw dest', e);
    }

    // VehiclePositions is best-effort: if it fails, predictions are still
    // served, just without car counts, and the map shows no trains.
    const [trips, positions] = await Promise.all([
      fetchTripUpdates(this.env).catch((e) => {
        console.warn('gtfs-rt tripupdates failed; falling back to GetPrediction', e);
        return [] as GtfsTrip[];
      }),
      fetchVehiclePositions(this.env).catch((e) => {
        console.warn('vehiclepositions failed; serving without car counts or positions', e);
        return [] as GtfsVehicle[];
      }),
    ]);
    const vehicles = toVehicles(positions, trips);
    if (trips.length > 0) {
      return { trains: tripsToTrains(trips, Date.now() / 1000, codeToName, carsByTrip(positions)), vehicles };
    }
    // The fuzzy index is only needed on this path, so it's built here.
    const trains = enrichPredictions(
      await fetchAllPredictions(this.env), codeToName, buildFuzzyIndex(stationsForFuzzy));
    return { trains, vehicles };
  }
}

function cache(env: Env): DurableObjectStub<WmataCache> {
  return env.WMATA_DO.get(env.WMATA_DO.idFromName('global'), { locationHint: 'enam' });
}

// ── WMATA upstream ───────────────────────────────────────────────────────────
const WMATA_BASE = 'https://api.wmata.com';

async function wmataGet<T>(path: string, key: string): Promise<T> {
  const r = await fetch(`${WMATA_BASE}/${path}`, {
    headers: { api_key: key, Accept: 'application/json' },
  });
  if (!r.ok) throw new Error(`WMATA ${r.status} ${r.statusText} for ${path}`);
  return r.json() as Promise<T>;
}

// ── adapters: raw WMATA → frontend-facing shape ──────────────────────────────
interface RawStation {
  Code: string; Name: string;
  LineCode1: string | null; LineCode2: string | null;
  LineCode3: string | null; LineCode4: string | null;
  Lat?: number; Lon?: number;
  Address?: { Street?: string; City?: string; State?: string; Zip?: string };
}

// Canonical display-name overrides, keyed by station code so they're stable
// against WMATA renames. Applied during adaptStations so the override flows
// into every downstream consumer: picker dropdown, destination column,
// codeToName lookups, fuzzy index.
const NAME_OVERRIDES_BY_CODE: Record<string, string> = {
  E01: 'Mt Vernon Sq',                  // was: "Mt Vernon Sq-7th St"
  C10: 'Reagan National Airport',       // was: "Ronald Reagan Washington National Airport"
  E03: 'U Street',                      // was: "U Street/African-Amer Civil War Memorial/Cardozo"
  N10: 'Dulles International Airport',  // was: "Washington Dulles International Airport"
};

// Re-apply the code-keyed overrides to an already-adapted station list.
// adaptStations applies them when it fetches the list, but the stored list is
// only refetched once a day — so a newly deployed override wouldn't reach
// users for up to a day. Re-applying on the read path lets an override change
// take effect immediately against whatever list is cached.
// Idempotent: on a fresh snapshot the names already match, so it's a no-op.
function applyNameOverrides(stations: Station[]): Station[] {
  return stations.map((s) => {
    const override = s.codes.map((code) => NAME_OVERRIDES_BY_CODE[code]).find(Boolean);
    return override && override !== s.name ? { ...s, name: override } : s;
  });
}

function adaptStations(raw: RawStation[]): Station[] {
  const byName = new Map<string, Station>();
  for (const st of raw) {
    const name = NAME_OVERRIDES_BY_CODE[st.Code] ?? st.Name;
    const lines = [st.LineCode1, st.LineCode2, st.LineCode3, st.LineCode4].filter(isValidLine);
    if (!byName.has(name)) byName.set(name, { name, codes: [], lines: [] });
    const rec = byName.get(name)!;
    if (!rec.codes.includes(st.Code)) rec.codes.push(st.Code);
    for (const l of lines) if (!rec.lines.includes(l)) rec.lines.push(l);
    // Location is identical across a transfer station's platforms; keep the
    // first non-empty. (Free — jStations already returns these fields.)
    if (rec.lat == null && typeof st.Lat === 'number' && st.Lat !== 0) {
      rec.lat = st.Lat; rec.lon = st.Lon;
    }
    if (!rec.address && st.Address?.Street) {
      rec.address = {
        street: st.Address.Street ?? '', city: st.Address.City ?? '',
        state: st.Address.State ?? '', zip: st.Address.Zip ?? '',
      };
    }
  }
  return [...byName.values()]
    .filter((s) => s.lines.length > 0)
    .sort((a, b) => a.name.localeCompare(b.name));
}

interface RawTrain {
  Line: string;
  DestinationName?: string; Destination?: string; DestinationCode?: string;
  Car?: string; Min?: string; Group?: string; LocationCode?: string;
}
// dest here is the raw WMATA value — possibly abbreviated ("New Crlton"). The
// canonical full name gets swapped in inside enrichPredictions() once the
// stations map is available.
function adaptPredictions(raw: RawTrain[]): Train[] {
  return raw
    .map((t) => ({
      line: isValidLine(t.Line) ? t.Line : null,
      dest: t.DestinationName || t.Destination || '—',
      destCode: t.DestinationCode || null,
      cars: t.Car && t.Car !== '-' ? t.Car : null,
      min: t.Min || '—',
      group: t.Group || '1',
      loc: t.LocationCode || '',
    }))
    .filter((t) => t.dest && t.dest !== 'No Passenger' && t.dest !== 'Train');
}

interface RawIncident { LinesAffected?: string; IncidentType?: string; Description?: string }
function adaptIncidents(raw: RawIncident[]): Incident[] {
  return raw.map((i) => ({
    lines: String(i.LinesAffected ?? '').split(';').map((s) => s.trim()).filter(isValidLine),
    type: i.IncidentType ?? 'Advisory',
    text: i.Description ?? '',
  }));
}

// jStationTimes → per-code week schedule. Destination codes resolve to canonical
// names so the Info tab reads "to Shady Grove", not "to A15".
interface RawSchedTrain { Time?: string; DestinationStation?: string }
interface RawDaySched { OpeningTime?: string; FirstTrains?: RawSchedTrain[]; LastTrains?: RawSchedTrain[] }
type RawStationTime = { Code?: string; StationName?: string } & Partial<Record<Weekday, RawDaySched>>;

function adaptStationTimes(raw: RawStationTime[], codeToName: Map<string, string>): StationTimes {
  const mapTrains = (arr?: RawSchedTrain[]): SchedTrain[] =>
    (arr ?? []).filter((t) => t.Time).map((t) => ({
      time: t.Time!,
      dest: (t.DestinationStation && codeToName.get(t.DestinationStation)) || t.DestinationStation || '—',
    }));
  const mapDay = (d?: RawDaySched): DaySched | undefined =>
    d && d.OpeningTime ? { open: d.OpeningTime, first: mapTrains(d.FirstTrains), last: mapTrains(d.LastTrains) } : undefined;
  const out: StationTimes = {};
  for (const st of raw) {
    if (!st.Code) continue;
    const week: WeekSched = {};
    for (const day of WEEKDAYS) {
      const d = mapDay(st[day]);
      if (d) week[day] = d;
    }
    out[st.Code] = week;
  }
  return out;
}

// ElevatorIncidents → per-station outage list (accessibility).
interface RawElevator {
  UnitType?: string; StationCode?: string;
  LocationDescription?: string; SymptomDescription?: string; EstimatedReturnToService?: string;
}
function adaptElevator(raw: RawElevator[]): ElevatorOutage[] {
  return raw
    .filter((e) => e.StationCode && (e.UnitType === 'ELEVATOR' || e.UnitType === 'ESCALATOR'))
    .map((e) => ({
      station: e.StationCode!,
      unit: e.UnitType as 'ELEVATOR' | 'ESCALATOR',
      location: e.LocationDescription ?? '',
      reason: e.SymptomDescription ?? '',
      returns: e.EstimatedReturnToService || null,
    }));
}

// ── GTFS-Realtime TripUpdates: the primary prediction source ─────────────────
// WMATA publishes a protobuf feed of real-time trip predictions — for every
// active train, the predicted arrival time at each of its remaining stops. This
// is the same data wmata.com surfaces, and unlike the legacy GetPrediction
// endpoint (nearest ~3 trains per platform) it reaches ~45 min out. We decode it
// with a tiny hand-rolled protobuf reader (below) so the Worker stays
// dependency-free — we only need a handful of fields from the schema.
//
// GTFS-RT proto shape (fields we read):
//   FeedMessage { repeated FeedEntity entity = 2 }
//   FeedEntity  { TripUpdate trip_update = 3 }
//   TripUpdate  { TripDescriptor trip = 1; repeated StopTimeUpdate stop_time_update = 2 }
//   TripDescriptor  { string trip_id = 1; string route_id = 5; uint32 direction_id = 6 }
//   StopTimeUpdate  { StopTimeEvent arrival = 2; StopTimeEvent departure = 3; string stop_id = 4 }
//   StopTimeEvent   { int64 time = 2 }
//
// Train positions and car counts come from a companion feed, VehiclePositions
// (car counts are joined to predictions by trip_id):
//   FeedEntity      { VehiclePosition vehicle = 4 }
//   VehiclePosition { TripDescriptor trip = 1; Position position = 2;
//                     VehicleStopStatus current_status = 4; string stop_id = 7;
//                     VehicleDescriptor vehicle = 8 }
//   Position        { float latitude = 1; float longitude = 2 }
//   VehicleStopStatus: INCOMING_AT = 0, STOPPED_AT = 1, IN_TRANSIT_TO = 2 (default)
//   VehicleDescriptor { string license_plate = 3 }   // "8_7610-7611…" → 8 cars
// WMATA leaves the standard multi_carriage_details empty but encodes the consist
// size as the license_plate prefix (verified to always equal the actual car
// roster length). Only dispatched trains appear here, so far-future trips have
// no count yet — same reason WMATA can't show one either.

interface Cursor { buf: Uint8Array; pos: number }

// Base-128 varint. Uses float multiplication (not <<) for the high bytes so
// 64-bit values like Unix timestamps decode correctly past 2^32.
function readVarint(c: Cursor): number {
  let result = 0, shift = 0, byte: number;
  do {
    byte = c.buf[c.pos++] ?? 0;
    result += (byte & 0x7f) * Math.pow(2, shift);
    shift += 7;
  } while (byte & 0x80);
  return result;
}
function readTag(c: Cursor): { field: number; wire: number } {
  const key = readVarint(c);
  return { field: Math.floor(key / 8), wire: key & 7 };
}
// One shared decoder: readString runs for every string field in the feed
// (thousands per parse), so per-call construction is measurable churn.
const UTF8 = new TextDecoder();
function readString(c: Cursor): string {
  const len = readVarint(c);
  const s = UTF8.decode(c.buf.subarray(c.pos, c.pos + len));
  c.pos += len;
  return s;
}
// A sub-cursor over the next length-delimited field (a nested message).
function readMessage(c: Cursor): Cursor {
  const len = readVarint(c);
  const sub = { buf: c.buf.subarray(c.pos, c.pos + len), pos: 0 };
  c.pos += len;
  return sub;
}
function skipField(c: Cursor, wire: number): void {
  switch (wire) {
    case 0: readVarint(c); break;                              // varint
    case 1: c.pos += 8; break;                                 // 64-bit
    case 2: { const len = readVarint(c); c.pos += len; break; } // length-delimited
    case 5: c.pos += 4; break;                                 // 32-bit
    default: c.pos = c.buf.length;                             // unknown → bail out
  }
}

interface GtfsStop { code?: string; time?: number }
interface GtfsTrip { tripId?: string; routeId?: string; directionId?: number; stops: GtfsStop[] }

function parseStopTimeEvent(c: Cursor): number | undefined {
  let time: number | undefined;
  while (c.pos < c.buf.length) {
    const { field, wire } = readTag(c);
    if (field === 2 && wire === 0) time = readVarint(c);       // int64 time
    else skipField(c, wire);
  }
  return time;
}
function parseStopTimeUpdate(c: Cursor): GtfsStop {
  const stop: GtfsStop = {};
  let arrival: number | undefined, departure: number | undefined;
  while (c.pos < c.buf.length) {
    const { field, wire } = readTag(c);
    if (field === 4 && wire === 2) stop.code = stationCode(readString(c));
    else if (field === 2 && wire === 2) arrival = parseStopTimeEvent(readMessage(c));
    else if (field === 3 && wire === 2) departure = parseStopTimeEvent(readMessage(c));
    else skipField(c, wire);
  }
  stop.time = arrival ?? departure;   // first stop has departure only; terminus arrival only
  return stop;
}
function parseTripDescriptor(c: Cursor, trip: GtfsTrip): void {
  while (c.pos < c.buf.length) {
    const { field, wire } = readTag(c);
    if (field === 1 && wire === 2) trip.tripId = readString(c);
    else if (field === 5 && wire === 2) trip.routeId = readString(c);
    else if (field === 6 && wire === 0) trip.directionId = readVarint(c);
    else skipField(c, wire);
  }
}
function parseTripUpdate(c: Cursor): GtfsTrip {
  const trip: GtfsTrip = { stops: [] };
  while (c.pos < c.buf.length) {
    const { field, wire } = readTag(c);
    if (field === 1 && wire === 2) parseTripDescriptor(readMessage(c), trip);
    else if (field === 2 && wire === 2) trip.stops.push(parseStopTimeUpdate(readMessage(c)));
    else skipField(c, wire);
  }
  return trip;
}
function parseTripUpdateFeed(buf: Uint8Array): GtfsTrip[] {
  const c: Cursor = { buf, pos: 0 };
  const trips: GtfsTrip[] = [];
  while (c.pos < c.buf.length) {
    const { field, wire } = readTag(c);
    if (field === 2 && wire === 2) {              // FeedEntity
      const ent = readMessage(c);
      while (ent.pos < ent.buf.length) {
        const t = readTag(ent);
        if (t.field === 3 && t.wire === 2) trips.push(parseTripUpdate(readMessage(ent)));
        else skipField(ent, t.wire);
      }
    } else skipField(c, wire);
  }
  return trips;
}

// VehiclePositions → one entry per vehicle, with just the fields we use.
interface GtfsVehicle {
  tripId?: string; routeId?: string; directionId?: number;
  stop?: string; status: number; lat?: number; lon?: number; cars?: number;
}
const STOPPED_AT = 1;
function readFloat32(c: Cursor): number {
  const v = new DataView(c.buf.buffer, c.buf.byteOffset + c.pos, 4).getFloat32(0, true);
  c.pos += 4;
  return v;
}
function parsePosition(c: Cursor, v: GtfsVehicle): void {
  while (c.pos < c.buf.length) {
    const { field, wire } = readTag(c);
    if (field === 1 && wire === 5) v.lat = readFloat32(c);
    else if (field === 2 && wire === 5) v.lon = readFloat32(c);
    else skipField(c, wire);
  }
}
function carCountOf(c: Cursor): number | undefined {   // VehicleDescriptor
  let lp: string | undefined;
  while (c.pos < c.buf.length) {
    const { field, wire } = readTag(c);
    if (field === 3 && wire === 2) lp = readString(c);
    else skipField(c, wire);
  }
  const m = lp ? /^(\d+)_/.exec(lp) : null;
  return m && Number(m[1]) > 0 ? Number(m[1]) : undefined;
}
function parseVehiclePosition(c: Cursor): GtfsVehicle {
  const v: GtfsVehicle = { status: 2 };
  while (c.pos < c.buf.length) {
    const { field, wire } = readTag(c);
    if (field === 1 && wire === 2) {                 // trip descriptor
      const trip: GtfsTrip = { stops: [] };
      parseTripDescriptor(readMessage(c), trip);
      v.tripId = trip.tripId; v.routeId = trip.routeId; v.directionId = trip.directionId;
    } else if (field === 2 && wire === 2) parsePosition(readMessage(c), v);
    else if (field === 4 && wire === 0) v.status = readVarint(c);
    else if (field === 7 && wire === 2) v.stop = stationCode(readString(c));
    else if (field === 8 && wire === 2) v.cars = carCountOf(readMessage(c));
    else skipField(c, wire);
  }
  return v;
}
function parseVehiclePositionFeed(buf: Uint8Array): GtfsVehicle[] {
  const c: Cursor = { buf, pos: 0 };
  const out: GtfsVehicle[] = [];
  while (c.pos < c.buf.length) {
    const { field, wire } = readTag(c);
    if (field === 2 && wire === 2) {              // FeedEntity
      const ent = readMessage(c);
      while (ent.pos < ent.buf.length) {
        const t = readTag(ent);
        if (t.field === 4 && t.wire === 2) out.push(parseVehiclePosition(readMessage(ent)));
        else skipField(ent, t.wire);
      }
    } else skipField(c, wire);
  }
  return out;
}

// trip_id → car count, for the prediction rows.
function carsByTrip(vehicles: GtfsVehicle[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const v of vehicles) if (v.tripId && v.cars) out.set(v.tripId, v.cars);
  return out;
}

// Trains in passenger service, for the map. Skips trains without a line
// (route "NR": not in service) or a known stop. The destination is the last
// stop of the same trip in TripUpdates.
function toVehicles(positions: GtfsVehicle[], trips: GtfsTrip[]): Vehicle[] {
  const destByTrip = new Map<string, string>();
  for (const t of trips) {
    const last = t.stops.filter((s) => s.code).at(-1)?.code;
    if (t.tripId && last) destByTrip.set(t.tripId, last);
  }
  const out: Vehicle[] = [];
  for (const v of positions) {
    const line = v.routeId ? ROUTE_TO_LINE[v.routeId] : undefined;
    if (!line || !v.stop || !v.tripId) continue;
    const hasFix = v.lat != null && v.lon != null && v.lat !== 0 && v.lon !== 0;
    out.push({
      id: v.tripId, line, dir: v.directionId === 1 ? 1 : 0, stop: v.stop,
      at: v.status === STOPPED_AT,
      lat: hasFix ? Math.round(v.lat! * 1e5) / 1e5 : null,
      lon: hasFix ? Math.round(v.lon! * 1e5) / 1e5 : null,
      cars: v.cars ?? null, dest: destByTrip.get(v.tripId) ?? null,
    });
  }
  return out;
}

// GTFS stop_ids embed the station code: "PF_A08_C" → "A08". No static GTFS
// lookup needed — the middle token is exactly WMATA's platform code.
function stationCode(stopId: string): string | undefined {
  return /^[A-Z]+_([A-Z]\d{2})_/.exec(stopId)?.[1];
}

const ROUTE_TO_LINE: Record<string, LineCode> = {
  RED: 'RD', ORANGE: 'OR', SILVER: 'SV', BLUE: 'BL', YELLOW: 'YL', GREEN: 'GR',
};

// How far out to surface predictions, and the per-platform-direction row cap.
// The cap bounds the stored snapshot: the whole system lives in one Durable
// Object value (128 KiB limit), and 186 platform-directions × this cap × ~100
// bytes/row, plus ~10 KiB of train positions, must stay well under it. 5 keeps us ~85 KiB and still reaches the
// next train of each line at busy shared platforms (e.g. the 2nd Franconia at
// Pentagon City). The frontend slices to 6, so it renders whatever it's given.
const FEED_HORIZON_MIN = 45;
const MAX_PLATFORM_ROWS = 5;

// Sort key mirroring the frontend's minRank so the per-platform cap keeps the
// soonest trains.
const minRank = (m: string): number => {
  if (m === 'ARR') return -1;
  const n = parseInt(m, 10);
  return Number.isNaN(n) ? 999 : n;
};

// Convert decoded trips into the flat per-platform Train list the frontend
// expects. Each stop on a trip becomes a board row at that station, in the
// trip's travel direction (direction_id → group). The trip's final stop is its
// destination; we skip that stop itself (a train terminating at your platform
// isn't a boardable departure — its turnaround shows up as a separate trip).
function tripsToTrains(
  trips: GtfsTrip[], nowSec: number, codeToName: Map<string, string>, carsByTrip: Map<string, number>,
): Train[] {
  const rows: Train[] = [];
  for (const trip of trips) {
    const line = trip.routeId ? ROUTE_TO_LINE[trip.routeId] ?? null : null;
    const stops = trip.stops.filter((s) => s.code);
    if (stops.length === 0) continue;
    const destCode = stops[stops.length - 1].code ?? null;
    const dest = (destCode && codeToName.get(destCode)) || '—';
    const group = trip.directionId === 1 ? '2' : '1';
    // Car count joined by trip_id from VehiclePositions; absent for trains not
    // yet dispatched (typically the further-out trips).
    const carCount = trip.tripId ? carsByTrip.get(trip.tripId) : undefined;
    const cars = carCount && carCount > 0 ? String(carCount) : null;
    for (const s of stops) {
      if (!s.code || s.code === destCode || s.time == null) continue;
      const minutes = (s.time - nowSec) / 60;
      if (minutes < -0.5 || minutes > FEED_HORIZON_MIN) continue;
      rows.push({
        line, dest, destCode, cars,
        min: minutes < 0.5 ? 'ARR' : String(Math.round(minutes)),
        group, loc: s.code,
      });
    }
  }
  return capPerPlatform(rows);
}

// Keep only the soonest MAX_PLATFORM_ROWS per platform+direction so the stored
// snapshot stays small (the whole system in one DO value).
function capPerPlatform(rows: Train[]): Train[] {
  const byPlatform = new Map<string, Train[]>();
  for (const t of rows) {
    const k = `${t.loc}|${t.group}`;
    let arr = byPlatform.get(k);
    if (!arr) { arr = []; byPlatform.set(k, arr); }
    arr.push(t);
  }
  const out: Train[] = [];
  for (const arr of byPlatform.values()) {
    arr.sort((a, b) => minRank(a.min) - minRank(b.min));
    out.push(...arr.slice(0, MAX_PLATFORM_ROWS));
  }
  return out;
}

// Fallback dest resolution for the GetPrediction path (used only when GTFS-RT is
// unavailable). Keys are abbreviated dest strings WMATA puts on platform signs;
// values are the canonical full names that match the station picker. Lookup is
// case-insensitive so ALL-CAPS variants like "REAGAN AIRPORT" match. Extend this
// map when "unmapped destination" warnings show up in Worker logs.
const ABBREV_TO_NAME: Record<string, string> = {
  'New Crlton': 'New Carrollton',
  'NewCrlton': 'New Carrollton',
  'Pent City': 'Pentagon City',
  'Pent Cty': 'Pentagon City',
  'Pntgn City': 'Pentagon City',
  'Pntgn Cty': 'Pentagon City',
  'Vienna': 'Vienna/Fairfax-GMU',
  'Frnconia': 'Franconia-Springfield',
  'Franconia': 'Franconia-Springfield',
  'Hntngton': 'Huntington',
  "L'Enfant": "L'Enfant Plaza",
  'NY Av-Gldt U': 'NoMa-Gallaudet U',
  'NoMa-Gldt U': 'NoMa-Gallaudet U',
  'Foggy Bttm': 'Foggy Bottom-GWU',
  'Glnmt': 'Glenmont',
  'Mt Vrn Sq': 'Mt Vernon Sq',
  'Mt Vrn Sq-7th': 'Mt Vernon Sq',
  'Largo': 'Downtown Largo',
  'Dwn Largo': 'Downtown Largo',
  'Branch Av': 'Branch Ave',
  'Shady Grv': 'Shady Grove',
  'Shdy Grv': 'Shady Grove',
  'Wiehle': 'Wiehle-Reston East',
  'Reagan Natl': 'Reagan National Airport',
  'Reagan Air': 'Reagan National Airport',
  'Reagan Airport': 'Reagan National Airport',
  'Reagan Airpt': 'Reagan National Airport',
  'Natl Airport': 'Reagan National Airport',
  'Natl Airpt': 'Reagan National Airport',
  'RR Reagan': 'Reagan National Airport',
  'King St-OT': 'King St-Old Town',
  'Stdm-Armry': 'Stadium-Armory',
  'Stdm Armry': 'Stadium-Armory',
};
// Pre-built lowercase index for case-insensitive lookup.
const ABBREV_LOOKUP: Record<string, string> = Object.fromEntries(
  Object.entries(ABBREV_TO_NAME).map(([k, v]) => [k.toLowerCase(), v]),
);

// ── Fuzzy fallback ──────────────────────────────────────────────────────────
// Catches WMATA short names not in the static map. Scores the candidate
// against every canonical station name using:
//   • exact token match           (+4)   "reagan" == "reagan"
//   • token prefix (≥3 chars)     (+2)   "air" prefix of "airport"
//   • drop-vowels exact (≥2 chars)(+4)   "pntgn" == "pntgn" (Pentagon)
//   • drop-vowels prefix (≥3)     (+1)   "pntg" prefix of "pntgn"
// A match requires best ≥ 4 and at least 2 points clear of the runner-up,
// so single-token weak signals can't false-positive across multiple stations.
interface StationFuzzy { name: string; tokens: string[]; noVowels: string[] }

function tokenize(s: string): string[] {
  return s.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 0);
}
function stripVowels(s: string): string {
  return s.replace(/[aeiou]/g, '');
}
function buildFuzzyIndex(stations: Station[]): StationFuzzy[] {
  return stations.map((s) => {
    const tokens = tokenize(s.name);
    return { name: s.name, tokens, noVowels: tokens.map(stripVowels) };
  });
}
function scoreAgainst(candTokens: string[], candNoVowels: string[], st: StationFuzzy): number {
  let score = 0;
  for (let i = 0; i < candTokens.length; i++) {
    const ct = candTokens[i], ctNV = candNoVowels[i];
    for (let j = 0; j < st.tokens.length; j++) {
      const t = st.tokens[j], tNV = st.noVowels[j];
      if (ct === t) score += 4;
      // Token prefix down to a single character — short initial-letter
      // abbreviations like "W Falls Ch" still need to score "w" against "west"
      // to break ties against stations that share only the longer tokens.
      else if (t.startsWith(ct)) score += 2;
      else if (ctNV.length >= 2 && ctNV === tNV) score += 4;
      else if (ctNV.length >= 3 && tNV.startsWith(ctNV)) score += 1;
    }
  }
  return score;
}
function fuzzyMatch(dest: string, index: StationFuzzy[]): string | undefined {
  const candTokens = tokenize(dest);
  if (candTokens.length === 0) return undefined;
  const candNoVowels = candTokens.map(stripVowels);
  let bestName: string | undefined;
  let best = 0, second = 0;
  for (const st of index) {
    const s = scoreAgainst(candTokens, candNoVowels, st);
    if (s > best) { second = best; best = s; bestName = st.name; }
    else if (s > second) { second = s; }
  }
  return (best >= 4 && best - second >= 2) ? bestName : undefined;
}

// ── fetch + store routines (called by both scheduled and cold-DO fallback) ──
async function fetchTripUpdates(env: Env): Promise<GtfsTrip[]> {
  const r = await fetch(`${WMATA_BASE}/gtfs/rail-gtfsrt-tripupdates.pb`, {
    headers: { api_key: env.WMATA_KEY },
  });
  if (!r.ok) throw new Error(`WMATA ${r.status} ${r.statusText} for gtfs tripupdates`);
  return parseTripUpdateFeed(new Uint8Array(await r.arrayBuffer()));
}
async function fetchVehiclePositions(env: Env): Promise<GtfsVehicle[]> {
  const r = await fetch(`${WMATA_BASE}/gtfs/rail-gtfsrt-vehiclepositions.pb`, {
    headers: { api_key: env.WMATA_KEY },
  });
  if (!r.ok) throw new Error(`WMATA ${r.status} ${r.statusText} for gtfs vehiclepositions`);
  return parseVehiclePositionFeed(new Uint8Array(await r.arrayBuffer()));
}
async function fetchAllPredictions(env: Env): Promise<Train[]> {
  const data = await wmataGet<{ Trains?: RawTrain[] }>(
    'StationPrediction.svc/json/GetPrediction/All', env.WMATA_KEY);
  return adaptPredictions(data.Trains ?? []);
}
async function fetchIncidents(env: Env): Promise<Incident[]> {
  const data = await wmataGet<{ Incidents?: RawIncident[] }>(
    'Incidents.svc/json/Incidents', env.WMATA_KEY);
  return adaptIncidents(data.Incidents ?? []);
}
async function fetchStations(env: Env): Promise<Station[]> {
  const data = await wmataGet<{ Stations?: RawStation[] }>(
    'Rail.svc/json/jStations', env.WMATA_KEY);
  return adaptStations(data.Stations ?? []);
}
async function fetchElevator(env: Env): Promise<ElevatorOutage[]> {
  const data = await wmataGet<{ ElevatorIncidents?: RawElevator[] }>(
    'Incidents.svc/json/ElevatorIncidents', env.WMATA_KEY);
  return adaptElevator(data.ElevatorIncidents ?? []);
}
// jStationTimes with no StationCode returns all 102 stations in one call.
async function fetchStationTimes(env: Env, codeToName: Map<string, string>): Promise<StationTimes> {
  const data = await wmataGet<{ StationTimes?: RawStationTime[] }>(
    'Rail.svc/json/jStationTimes', env.WMATA_KEY);
  return adaptStationTimes(data.StationTimes ?? [], codeToName);
}
// Resolve GetPrediction's raw/abbreviated destinations to canonical station
// names. Only used on the fallback path — the GTFS-RT path resolves dest
// straight from the destination station code.
//   1. destCode lookup against the canonical station list (most precise)
//   2. hardcoded short→long map (deterministic, fast)
//   3. fuzzy token+vowel-drop match against canonical station names
//   4. raw WMATA `dest` (last resort — logged so we can extend the map)
function enrichPredictions(
  trains: Train[], codeToName: Map<string, string>, fuzzyIndex: StationFuzzy[],
): Train[] {
  const fuzzyMemo = new Map<string, string | undefined>();
  const fuzzy = (dest: string): string | undefined => {
    if (fuzzyIndex.length === 0) return undefined;
    if (fuzzyMemo.has(dest)) return fuzzyMemo.get(dest);
    const result = fuzzyMatch(dest, fuzzyIndex);
    fuzzyMemo.set(dest, result);
    return result;
  };
  return trains.map((t) => {
    const fromCode = t.destCode ? codeToName.get(t.destCode) : undefined;
    const fromAbbrev = ABBREV_LOOKUP[t.dest.toLowerCase()];
    const fromFuzzy = (!fromCode && !fromAbbrev) ? fuzzy(t.dest) : undefined;
    if (!fromCode && !fromAbbrev && !fromFuzzy && !t.destCode) {
      console.warn('unmapped destination (fuzzy missed)', { dest: t.dest, line: t.line, loc: t.loc });
    }
    return { ...t, dest: fromCode || fromAbbrev || fromFuzzy || t.dest };
  });
}

// ── request validation ──────────────────────────────────────────────────────
// Codes path segment is `A01` or `A01,C01`. Accept up to 8 codes.
function parseCodes(seg: string): string[] | null {
  if (!/^[A-Z0-9]+(,[A-Z0-9]+){0,7}$/.test(seg)) return null;
  return seg.split(',');
}

// Route path relative to /api/wmata/, e.g. "board/A01". Anything outside
// /api/wmata comes back as null (not found).
function subPath(rawPath: string): string | null {
  const m = /^\/api\/wmata(?:\/(.*))?$/.exec(rawPath);
  return m ? (m[1] ?? '') : null;
}

// ── response helpers ────────────────────────────────────────────────────────
// No CORS headers: the app calls this API from the same origin.
function json(body: unknown, init: ResponseInit & { cacheControl?: string } = {}): Response {
  const { cacheControl, headers, ...rest } = init;
  return new Response(JSON.stringify(body), {
    ...rest,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...(cacheControl ? { 'Cache-Control': cacheControl } : {}),
      ...headers,
    },
  });
}

// Browser cache windows for the slower-changing data.
const CC_INCIDENTS = 'public, max-age=60, stale-while-revalidate=120';
const CC_STATIONS  = 'public, max-age=3600, stale-while-revalidate=86400';

// ── map tiles ───────────────────────────────────────────────────────────────
// The live map's street map: OpenStreetMap's standard tiles, fetched once and
// kept in Cloudflare's edge cache, so each tile is downloaded from OSM about
// once a month per data centre rather than once per visitor (their usage
// policy asks for caching). Browsers keep a copy for a week. Only tiles
// around the Metro area are served, so this can't be used as an open proxy.
const TILE_UPSTREAM = 'https://tile.openstreetmap.org';
// OSM asks for a User-Agent that identifies the app and where to find it.
const TILE_USER_AGENT = 'metro-map-tile-cache/1.0 (+https://metro.alexr-co.com)';
const CC_TILE = 'public, max-age=604800, s-maxage=2592000, stale-while-revalidate=2592000';
const TILE_AREA = { west: -78.0, east: -76.4, south: 38.5, north: 39.5 };
const TILE_ZOOMS = { min: 6, max: 19 };

/** Whether tile z/x/y is one we serve: a sane zoom, overlapping the Metro area. */
function tileAllowed(z: number, x: number, y: number): boolean {
  if (!Number.isInteger(z) || z < TILE_ZOOMS.min || z > TILE_ZOOMS.max) return false;
  const n = 2 ** z;
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= n || y >= n) return false;
  const lon = (i: number) => (i / n) * 360 - 180;
  const lat = (j: number) => Math.atan(Math.sinh(Math.PI * (1 - (2 * j) / n))) * 180 / Math.PI;
  return lon(x + 1) > TILE_AREA.west && lon(x) < TILE_AREA.east
    && lat(y) > TILE_AREA.south && lat(y + 1) < TILE_AREA.north;
}

async function serveTile(req: Request, ctx: ExecutionContext, z: number, x: number, y: number): Promise<Response> {
  if (!tileAllowed(z, x, y)) return new Response('Not found', { status: 404 });
  const key = new Request(new URL(`/api/tiles/${z}/${x}/${y}.png`, req.url).toString());
  const edge = caches.default;
  const hit = await edge.match(key);
  if (hit) return hit;
  const up = await fetch(`${TILE_UPSTREAM}/${z}/${x}/${y}.png`, { headers: { 'User-Agent': TILE_USER_AGENT } });
  if (!up.ok || !(up.headers.get('Content-Type') ?? '').startsWith('image/')) {
    console.warn('tile fetch failed', { z, x, y, status: up.status });
    return new Response('Tile unavailable', { status: 502, headers: { 'Cache-Control': 'no-store' } });
  }
  const res = new Response(up.body, {
    headers: { 'Content-Type': 'image/png', 'Cache-Control': CC_TILE, 'X-Content-Type-Options': 'nosniff' },
  });
  ctx.waitUntil(edge.put(key, res.clone()));
  return res;
}

// ── handler ─────────────────────────────────────────────────────────────────
// Only /api/* reaches this (run_worker_first in wrangler.toml); everything
// else is served from the static assets.
export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return json({ error: 'method_not_allowed' }, { status: 405, headers: { Allow: 'GET, HEAD' } });
    }

    const url = new URL(req.url);
    const tile = /^\/api\/tiles\/(\d{1,2})\/(\d{1,6})\/(\d{1,6})\.png$/.exec(url.pathname);
    if (tile) {
      try {
        return await serveTile(req, ctx, Number(tile[1]), Number(tile[2]), Number(tile[3]));
      } catch (err) {
        console.error('tile failed', { path: url.pathname, err: String(err) });
        return new Response('Tile unavailable', { status: 502, headers: { 'Cache-Control': 'no-store' } });
      }
    }

    const path = subPath(url.pathname);
    if (path === null) return json({ error: 'not_found' }, { status: 404 });

    try {
      const c = cache(env);

      if (path === 'stations' || path === 'stations/') {
        return json(await c.getStations(), { cacheControl: CC_STATIONS });
      }

      if (path === 'incidents' || path === 'incidents/') {
        return json(await c.getIncidents(), { cacheControl: CC_INCIDENTS });
      }

      const boardMatch = /^board\/([^/]+)\/?$/.exec(path);
      if (boardMatch) {
        const codes = parseCodes(boardMatch[1]);
        if (!codes) return json({ error: 'invalid_codes' }, { status: 400 });
        const withVehicles = url.searchParams.get('vehicles') === '1';
        // no-store: clients time each poll for just after the snapshot goes
        // stale, so a cached copy would only hand them the one they have.
        return json(await c.getBoard(codes, withVehicles), { cacheControl: 'no-store' });
      }

      const timesMatch = /^station-times\/([^/]+)\/?$/.exec(path);
      if (timesMatch) {
        const codes = parseCodes(timesMatch[1]);
        if (!codes) return json({ error: 'invalid_codes' }, { status: 400 });
        return json(await c.getStationTimes(codes), { cacheControl: CC_STATIONS });
      }

      if (path === 'elevator' || path === 'elevator/') {
        return json(await c.getElevator(null), { cacheControl: CC_INCIDENTS });
      }

      const elevMatch = /^elevator\/([^/]+)\/?$/.exec(path);
      if (elevMatch) {
        const codes = parseCodes(elevMatch[1]);
        if (!codes) return json({ error: 'invalid_codes' }, { status: 400 });
        return json(await c.getElevator(codes), { cacheControl: CC_INCIDENTS });
      }

      // Trivial liveness check, handy for uptime monitors.
      if (path === 'health' || path === '') {
        return json({ ok: true, ts: Date.now() }, { cacheControl: 'no-store' });
      }

      return json({ error: 'not_found', path }, { status: 404 });
    } catch (err) {
      console.error('handler failed', { path, err: String(err) });
      return json({ error: 'upstream_failed' }, { status: 502 });
    }
  },
} satisfies ExportedHandler<Env>;

// Exported for unit tests (worker/test); not part of the Worker's public API.
export {
  parseCodes, subPath, stationCode, tileAllowed,
  parseTripUpdateFeed, parseVehiclePositionFeed, tripsToTrains, toVehicles, carsByTrip,
  fuzzyMatch, buildFuzzyIndex, adaptStations,
};
export type { Station, Train, GtfsTrip, GtfsVehicle, Vehicle };
