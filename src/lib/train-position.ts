/* Where to draw each train on the system map, and how map trains relate to
   the arrivals board. Pure functions over the generated map (system-map.ts). */

import { ROUTES, MAP_ALIAS, MARKERS, PROJ, type MapRoute } from './system-map';
import type { Incident, LineCode, Station, Train, Vehicle } from './metro-data';

/** The map's station id for a platform code (transfer stations have two codes). */
export const mapId = (code: string): string => MAP_ALIAS[code] ?? code;

/** Station marker centres by map id. */
export const STATION_XY: ReadonlyMap<string, { x: number; y: number }> =
  new Map(MARKERS.map((m) => [m.id, { x: m.x, y: m.y }]));

const LINES_AT = new Map<string, Set<LineCode>>();     // by platform code
for (const r of ROUTES) for (const c of r.stations) LINES_AT.set(c, (LINES_AT.get(c) ?? new Set()).add(r.line));

/** Stations with every line the map runs through them. WMATA's station list
    leaves some out (Yellow north of Fort Totten, Silver to New Carrollton). */
export const withMapLines = (stations: Station[]): Station[] => stations.map((s) => ({
  ...s, lines: [...new Set([...s.lines, ...s.codes.flatMap((c) => [...(LINES_AT.get(c) ?? [])])])],
}));

// A route walked in one direction: its track's centre line with cumulative
// distances, and how far along it each station is.
interface Directed {
  track: MapRoute;
  line: LineCode;
  dir: 0 | 1;
  stations: string[];                 // map ids, in travel order
  path: [number, number][];
  cum: number[];
  at: Map<string, number>;            // map id → distance along path
}

function direct(route: MapRoute, dir: 0 | 1): Directed {
  const pts = dir === 0 ? route.path : [...route.path].reverse();
  const path: [number, number][] = [];
  const cum: number[] = [];
  const at = new Map<string, number>();
  const stations: string[] = [];
  pts.forEach(([x, y, code], i) => {
    cum.push(i === 0 ? 0 : cum[i - 1] + Math.hypot(x - path[i - 1][0], y - path[i - 1][1]));
    path.push([x, y]);
    if (code) {
      const id = mapId(code);
      if (!at.has(id)) { at.set(id, cum[i]); stations.push(id); }
    }
  });
  return { track: route, line: route.line, dir, stations, path, cum, at };
}

const DIRECTED: Directed[] = ROUTES.flatMap((r) => [direct(r, 0), direct(r, 1)]);

/** End stations of every route; trains wait there between trips, so a long stop isn't a hold. */
const TERMINALS = new Set(DIRECTED.flatMap((d) => [d.stations[0], d.stations[d.stations.length - 1]]));
export const isTerminal = (id: string): boolean => TERMINALS.has(id);

// Which way, and how many slots, a line is shifted from the track's centre at
// distance s (as offsetPath in map-geometry.ts draws it). At a bend or a
// station it's the average of the pieces either side.
function sideAt({ track, dir, path, cum }: Directed, s: number): [number, number] {
  let x = 0, y = 0, n = 0;
  for (let i = 1; i < path.length; i++) {
    if (cum[i] < s - 1e-6 || cum[i - 1] > s + 1e-6) continue;
    const dx = path[i][0] - path[i - 1][0], dy = path[i][1] - path[i - 1][1], len = Math.hypot(dx, dy) || 1e-9;
    // Slots are to the right of direction 0, so to the left of direction 1.
    const slot = dir === 0 ? track.slots[i - 1] : -track.slots[track.slots.length - i];
    x += (-dy / len) * slot; y += (dx / len) * slot; n++;
  }
  return n ? [x / n, y / n] : [0, 0];
}

function pointAt(d: Directed, s: number): { x: number; y: number; angle: number; side: [number, number] } {
  const { path, cum } = d;
  let i = 1;
  while (i < path.length - 1 && cum[i] < s) i++;
  const seg = cum[i] - cum[i - 1] || 1;
  const k = Math.min(1, Math.max(0, (s - cum[i - 1]) / seg));
  const [x0, y0] = path[i - 1];
  const [x1, y1] = path[i];
  return { x: x0 + (x1 - x0) * k, y: y0 + (y1 - y0) * k, angle: Math.atan2(y1 - y0, x1 - x0) * 180 / Math.PI, side: sideAt(d, s) };
}

/** lat/lon → map units. */
const mercY = (lat: number) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
export const project = (lat: number, lon: number): { x: number; y: number } => ({
  x: PROJ.r * ((lon - PROJ.lon0) * Math.PI / 180) * PROJ.scale,
  y: -PROJ.r * (mercY(lat) - mercY(PROJ.lat0)) * PROJ.scale,
});

// How far along the track a GPS fix is, between distances s0 and s1 (the
// previous and next stations): the closest point of that stretch. null
// without a fix.
function gpsDistance(v: Vehicle, d: Directed, s0: number, s1: number): number | null {
  if (v.lat == null || v.lon == null) return null;
  const { x, y } = project(v.lat, v.lon);
  let best: { dist: number; s: number } | null = null;
  for (let i = 1; i < d.path.length; i++) {
    if (d.cum[i] < s0 || d.cum[i - 1] > s1) continue;
    const [x0, y0] = d.path[i - 1], [x1, y1] = d.path[i];
    const dx = x1 - x0, dy = y1 - y0, len2 = dx * dx + dy * dy;
    const t = len2 === 0 ? 0 : Math.min(1, Math.max(0, ((x - x0) * dx + (y - y0) * dy) / len2));
    const dist = Math.hypot(x0 + dx * t - x, y0 + dy * t - y);
    if (!best || dist < best.dist) best = { dist, s: d.cum[i - 1] + (d.cum[i] - d.cum[i - 1]) * t };
  }
  return best ? best.s : null;
}

// Between stations, keep trains visibly off the station markers.
const MIN_FRACTION = 0.15;
const MAX_FRACTION = 0.85;

export interface Placed {
  v: Vehicle;
  x: number; y: number;     // on the track's centre
  side: [number, number];   // from there to its own line, in line spacings
  angle: number;            // direction of travel, degrees (0 = east, 90 = south)
  at: string | null;        // map id of the station it's stopped at
  next: string;             // map id of the station it's at or heading to
  s: number;                // distance along its directed route
  route: Directed;
}

function pickRoute(v: Vehicle): Directed | null {
  const stop = mapId(v.stop);
  const cands = DIRECTED.filter((d) => d.line === v.line && d.dir === v.dir && d.at.has(stop));
  if (v.dest) {
    const byDest = cands.find((d) => d.stations[d.stations.length - 1] === mapId(v.dest!));
    if (byDest) return byDest;
    // Turning back early: any of the line's routes that gets that far.
    const past = cands.find((d) => d.at.has(mapId(v.dest!)));
    if (past) return past;
  }
  return cands[0] ?? null;
}

/** Where a train sits on the map, or null if its stop isn't on its line's route. */
export function placeVehicle(v: Vehicle): Placed | null {
  const route = pickRoute(v);
  if (!route) return null;
  const next = mapId(v.stop);
  const sNext = route.at.get(next)!;
  const idx = route.stations.indexOf(next);
  if (v.at || idx <= 0) {
    return { v, ...pointAt(route, sNext), at: next, next, s: sNext, route };
  }
  const prev = route.stations[idx - 1];
  const sPrev = route.at.get(prev)!;
  const gps = gpsDistance(v, route, sPrev, sNext);
  const f = gps == null ? 0.5 : (gps - sPrev) / (sNext - sPrev || 1);
  const s = sPrev + (sNext - sPrev) * Math.min(MAX_FRACTION, Math.max(MIN_FRACTION, f));
  return { v, ...pointAt(route, s), at: null, next, s, route };
}

// Further than a train can go between two snapshots: 1 km, in map units.
const JUMP = 150;

/** Trains that are suddenly somewhere else, which happens when the feed gives
    a train's id to another trip or corrects its position. */
export function jumped(before: Placed[], after: Placed[]): string[] {
  const was = new Map(before.map((p) => [p.v.id, p]));
  return after.filter((p) => {
    const b = was.get(p.v.id);
    return b && Math.hypot(p.x - b.x, p.y - b.y) > JUMP;
  }).map((p) => p.v.id);
}

/** The track a train still has to cover: from where it is to its last stop,
    which can be short of the end of the line. null once it's there. */
export function trackAhead(p: Placed): MapRoute | null {
  const { track, dir, cum, at, stations } = p.route;
  const total = cum[cum.length - 1];
  const end = (p.v.dest ? at.get(mapId(p.v.dest)) : undefined) ?? at.get(stations[stations.length - 1])!;
  if (end <= p.s) return null;
  // The track is drawn in direction 0, so that lines sharing it stay on their own sides.
  const from = dir === 0 ? p.s : total - end, to = dir === 0 ? end : total - p.s;
  const path: MapRoute['path'] = [], slots: number[] = [];
  let s = 0;
  for (let i = 0; i < track.path.length - 1; i++) {
    const [x0, y0] = track.path[i], [x1, y1] = track.path[i + 1];
    const len = Math.hypot(x1 - x0, y1 - y0), a = Math.max(from, s), b = Math.min(to, s + len);
    if (b - a > 1e-6) {
      const on = (d: number): [number, number, null] => [x0 + ((x1 - x0) * (d - s)) / len, y0 + ((y1 - y0) * (d - s)) / len, null];
      if (path.length === 0) path.push(on(a));
      path.push(on(b));
      slots.push(track.slots[i]);
    }
    s += len;
  }
  return path.length > 1 ? { line: track.line, stations: [], path, slots } : null;
}

/** Stations strictly between a placed train and `station` (map id) on its way
    there, or null if the train isn't heading to that station. */
export function stopsBefore(p: Placed, station: string): number | null {
  const sT = p.route.at.get(station);
  if (sT == null) return null;
  if (p.at === station) return 0;
  if (p.s >= sT) return null;
  let n = 0;
  for (const [id, s] of p.route.at) if (id !== p.at && s > p.s && s < sT) n++;
  return n;
}

const minRank = (m: string): number => {
  if (m === 'BRD') return -2;
  if (m === 'ARR') return -1;
  const n = parseInt(m, 10);
  return Number.isNaN(n) ? 999 : n;
};

/** Pair arrival rows with the map trains they describe. Predictions carry no
    train id, so rows for one line, direction and destination at one platform
    are matched in order to that line's trains heading there, nearest first. */
export function matchRows(rows: Train[], placed: Placed[]): Map<Train, Placed> {
  const out = new Map<Train, Placed>();
  const groups = new Map<string, Train[]>();
  for (const r of rows) {
    if (!r.line) continue;
    const k = `${r.loc}|${r.group}|${r.line}|${r.destCode ? mapId(r.destCode) : ''}`;
    const g = groups.get(k);
    if (g) g.push(r); else groups.set(k, [r]);
  }
  const used = new Set<string>();
  for (const g of groups.values()) {
    const { line, loc, group, destCode } = g[0];
    const station = mapId(loc);
    const dir = group === '2' ? 1 : 0;
    const dest = destCode ? mapId(destCode) : null;
    const cands = placed
      .map((p) => ({ p, n: p.v.line === line && p.v.dir === dir && !used.has(p.v.id) &&
        (!dest || !p.v.dest || mapId(p.v.dest) === dest) ? stopsBefore(p, station) : null }))
      .filter((c): c is { p: Placed; n: number } => c.n != null)
      .sort((a, b) => (a.p.at === station ? -1 : 0) - (b.p.at === station ? -1 : 0) ||
        (a.p.route.at.get(station)! - a.p.s) - (b.p.route.at.get(station)! - b.p.s));
    const sorted = [...g].sort((a, b) => minRank(a.min) - minRank(b.min));
    sorted.forEach((r, i) => {
      const c = cands[i];
      if (!c) return;
      out.set(r, c.p);
      used.add(c.p.v.id);
    });
  }
  return out;
}

/** Short "where is it" text for an arrival row: "at Dupont Circle", "next stop", "3 stops away". */
export function whereText(p: Placed, station: string, nameOf: (id: string) => string): string | null {
  if (p.at === station) return null;
  if (p.at) return `at ${nameOf(p.at)}`;
  const n = stopsBefore(p, station);
  if (n == null) return null;
  return n === 0 ? 'next stop' : n === 1 ? '1 stop away' : `${n} stops away`;
}

// Extra names incidents use for some stations.
const INCIDENT_ALIASES: Record<string, string[]> = {
  C10: ['national airport', 'reagan'], N10: ['dulles'], B01: ['gallery place', 'chinatown'],
  E01: ['mt vernon', 'mount vernon'], D03: ["l'enfant", 'lenfant'],
};
// Alerts spell out words that station names shorten ("Georgia Avenue").
const SHORT: Record<string, string> = {
  avenue: 'ave', street: 'st', square: 'sq', center: 'ctr', road: 'rd', heights: 'hgts', mount: 'mt',
};
const norm = (s: string) => s.toLowerCase().replace(/[‘’]/g, "'").replace(/[–—\-/]/g, ' ').replace(/\s+/g, ' ')
  .replace(/\b(?:avenue|street|square|center|road|heights|mount)\b/g, (w) => SHORT[w]);
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Problems that affect every station from one to the other, unlike "trains
// operate between Ashburn & Downtown Largo".
const STRETCH = /single track|no (?:\w+ ){0,3}service|shuttle|buses|suspended|closed|closure|delays/;
const SERVICE_PATTERN = /\b(?:operat\w*|run|running)(?: only)? $/;

/** The stations from a to b along one of the lines, both included. */
function stretch(a: string, b: string, lines: LineCode[]): string[] {
  for (const r of ROUTES) {
    if (!lines.includes(r.line)) continue;
    const ids = r.stations.map(mapId), i = ids.indexOf(a), j = ids.indexOf(b);
    if (i >= 0 && j >= 0) return ids.slice(Math.min(i, j), Math.max(i, j) + 1);
  }
  return [];
}

/** Map ids of the stations service alerts are about, limited to each alert's
    lines: the ones they name, and the ones along a stretch of track with a
    problem ("single tracking between X & Y"). */
export function incidentStations(incidents: Incident[], stations: Station[]): Set<string> {
  const out = new Set<string>();
  for (const inc of incidents) {
    const text = norm(inc.text);
    const found: { id: string; from: number; to: number }[] = [];
    for (const st of stations) {
      if (!st.lines.some((l) => inc.lines.includes(l))) continue;
      const id = mapId(st.codes[0]);
      const first = st.name.split(/[–/-]/)[0].trim();   // the live list uses plain hyphens
      const names = new Set([norm(st.name), ...(first.length >= 5 ? [norm(first)] : []), ...(INCIDENT_ALIASES[id] ?? []).map(norm)]);
      for (const n of names) {
        for (const m of text.matchAll(new RegExp(`\\b${escapeRe(n)}\\b`, 'g'))) found.push({ id, from: m.index, to: m.index + n.length });
      }
    }
    // "Pentagon" inside "Pentagon City" isn't a mention of Pentagon.
    const hits = found.filter((h) =>
      !found.some((o) => o.from <= h.from && o.to >= h.to && o.to - o.from > h.to - h.from));
    for (const h of hits) out.add(h.id);

    for (const m of text.matchAll(/\bbetween /g)) {
      const a = hits.find((h) => h.from === m.index + m[0].length);
      const b = a && hits.find((h) => h.from > a.to && /^ (?:stations? )?(?:&|and) $/.test(text.slice(a.to, h.from)));
      if (!a || !b || SERVICE_PATTERN.test(text.slice(0, m.index))) continue;
      const end = text.indexOf('. ', b.to);
      const sentence = text.slice(text.lastIndexOf('. ', m.index) + 1, end < 0 ? undefined : end);
      if (STRETCH.test(sentence)) for (const id of stretch(a.id, b.id, inc.lines)) out.add(id);
    }
  }
  return out;
}
