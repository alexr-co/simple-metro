/* Sizes and shapes for the live map that depend on the zoom. The map's
   geometry is in map units (system-map.ts), but lines, stations and trains
   are sized in screen pixels, so they stay readable from the whole-system
   view down to street level. k is always screen pixels per map unit. */

import { PROJ, type MapRoute, type Marker } from './system-map';

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

// Each size grows with the zoom between a floor and a ceiling (in px).
export const lineWidthPx = (k: number) => clamp(5 * k, 2.2, 6);
/** Distance between neighbouring lines on shared track, px. */
export const pitchPx = (k: number) => lineWidthPx(k) + 1;
export const dotRadiusPx = (k: number) => clamp(5.5 * k, 2.6, 6);
export const markerStrokePx = (k: number) => clamp(2 * k, 1, 2);
export const trainRadiusPx = (k: number) => clamp(6.5 * k, 4.5, 8);
const pillHalfPx = (k: number) => clamp(6 * k, 2.6, 6.5);
const ringMinPx = (k: number) => clamp(10 * k, 3.5, 10);

/** A pill's length (across the lines), px. */
export const pillLengthPx = (m: Extract<Marker, { kind: 'pill' }>, k: number) =>
  m.spread * pitchPx(k) + 2 * pillHalfPx(k);
export const pillThicknessPx = (k: number) => 2 * pillHalfPx(k);
export const ringRadiusPx = (m: Extract<Marker, { kind: 'ring' }>, k: number) =>
  Math.max(ringMinPx(k), (m.spread * pitchPx(k)) / 2 + pillHalfPx(k));

/** Half the size of a marker, px. */
export function markerExtentPx(m: Marker, k: number): number {
  if (m.kind === 'dot') return dotRadiusPx(k);
  if (m.kind === 'ring') return ringRadiusPx(m, k);
  return pillLengthPx(m, k) / 2;
}

/** A route's own track: its centre line shifted sideways by slot × d map units.
    Corners are mitred (or averaged where nearly straight); where the slot
    changes (lines join or leave shared track) there's a short jog at the
    station, hidden under its marker. */
export function offsetPath(route: MapRoute, d: number): [number, number][] {
  const { path, slots } = route;
  const out: [number, number][] = [];
  const push = (x: number, y: number) => {
    const last = out[out.length - 1];
    if (!last || Math.abs(last[0] - x) > 1e-6 || Math.abs(last[1] - y) > 1e-6) out.push([x, y]);
  };
  const normal = (i: number): [number, number, number, number] => {   // nx, ny, dx, dy of piece i
    const dx = path[i + 1][0] - path[i][0], dy = path[i + 1][1] - path[i][1];
    const len = Math.hypot(dx, dy) || 1e-9;
    return [-dy / len, dx / len, dx, dy];
  };
  for (let i = 0; i < path.length; i++) {
    const [px, py] = path[i];
    const before = i > 0 ? i - 1 : null, after = i < path.length - 1 ? i : null;
    if (before == null || after == null) {
      const j = (before ?? after)!;
      const [nx, ny] = normal(j), o = slots[j] * d;
      push(px + nx * o, py + ny * o);
      continue;
    }
    const [n1x, n1y, d1x, d1y] = normal(before), [n2x, n2y, d2x, d2y] = normal(after);
    const o1 = slots[before] * d, o2 = slots[after] * d;
    if (o1 !== o2) {
      push(px + n1x * o1, py + n1y * o1);
      push(px + n2x * o2, py + n2y * o2);
      continue;
    }
    // Mitre: where the two shifted pieces meet.
    const ax = px + n1x * o1, ay = py + n1y * o1, bx = px + n2x * o1, by = py + n2y * o1;
    const den = d1x * d2y - d1y * d2x;
    if (Math.abs(den) > 1e-9) {
      const t = ((bx - ax) * d2y - (by - ay) * d2x) / den;
      const mx = ax + t * d1x, my = ay + t * d1y;
      if (Math.hypot(mx - px, my - py) <= 2.5 * Math.abs(o1)) { push(mx, my); continue; }
    }
    const sx = n1x + n2x, sy = n1y + n2y, sl = Math.hypot(sx, sy) || 1e-9;
    push(px + (sx / sl) * o1, py + (sy / sl) * o1);
  }
  return out;
}

// ── Basemap tiles (Web Mercator, 256px, z/x/y). ──
const RAD = Math.PI / 180;
const mercY = (lat: number) => Math.log(Math.tan(Math.PI / 4 + (lat * RAD) / 2));
/** The whole world's width in map units. */
const WORLD = 2 * Math.PI * PROJ.r * PROJ.scale;
const WORLD_X0 = -PROJ.r * (180 + PROJ.lon0) * RAD * PROJ.scale;           // map x of longitude −180
const WORLD_Y0 = -PROJ.r * (Math.PI - mercY(PROJ.lat0)) * PROJ.scale;      // map y of the top edge

export interface Tile { z: number; x: number; y: number; left: number; top: number; size: number }

/** The tile zoom whose pixels best match the screen at scale k. */
export const tileZoom = (k: number, maxZoom = 18) =>
  clamp(Math.round(Math.log2((WORLD * k) / 256)), 0, maxZoom);

/** Tiles at zoom z covering the box [x0, y0, x1, y1] (map units). */
export function tilesFor(z: number, x0: number, y0: number, x1: number, y1: number): Tile[] {
  const n = 2 ** z, size = WORLD / n;
  const tx0 = clamp(Math.floor((x0 - WORLD_X0) / size), 0, n - 1), tx1 = clamp(Math.floor((x1 - WORLD_X0) / size), 0, n - 1);
  const ty0 = clamp(Math.floor((y0 - WORLD_Y0) / size), 0, n - 1), ty1 = clamp(Math.floor((y1 - WORLD_Y0) / size), 0, n - 1);
  const out: Tile[] = [];
  for (let y = ty0; y <= ty1; y++) {
    for (let x = tx0; x <= tx1; x++) out.push({ z, x, y, left: WORLD_X0 + x * size, top: WORLD_Y0 + y * size, size });
  }
  return out;
}
