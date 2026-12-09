/* Station labels for the live map. The map is drawn at real proportions, so
   downtown stations are too close together to label them all; this picks
   which labels fit at the current zoom, and where. Labels keep a constant
   on-screen size, so zooming in makes room for more of them.

   Greedy: the selected station first, then line ends, then transfer
   stations, then the rest nearest the selected station first. Each tries the
   spots around its marker in turn and takes the first that overlaps no other
   label or station and crosses no line; the important ones may cross a line
   (the label's halo keeps it readable) rather than go missing, and the
   selected station is always named. */

import { BACKDROP, MARKERS, NAMES, ROUTES, type Marker } from './system-map';

export interface PlacedLabel {
  id: string;
  x: number; y: number;          // text anchor point, baseline
  anchor: 'start' | 'middle' | 'end';
  text: string;
  side: [number, number];        // which way the label sits from the station (−1/0/1 each)
}

export const LABEL_PX = 11;      // on-screen font size
export const PLACE_PX = 12;      // place names (WASHINGTON, VIRGINIA…), on screen
const PLACE_TRACK_PX = 3;
const CHAR_W = 0.62;             // monospace advance, as a fraction of font size
const TRACK_PX = 0.6;            // letter spacing
const GAP_PX = 4;                // between a marker and its label
const PAD_PX = 2;                // clearance around labels when testing overlaps

type Box = [number, number, number, number];   // x0, y0, x1, y1
const overlaps = (a: Box, b: Box) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];

/** Half the size of a marker, in map units, at marker scale g. */
export function markerExtent(m: Marker, g: number): number {
  return (m.kind === 'pill' ? m.len / 2 : m.r) * g;
}

// Every line segment, bucketed into a coarse grid for fast box queries.
const CELL = 120;
const SEGMENTS: [number, number, number, number][] = [];
const GRID = new Map<string, number[]>();
for (const rt of ROUTES) {
  for (let i = 1; i < rt.path.length; i++) {
    const [x0, y0] = rt.path[i - 1], [x1, y1] = rt.path[i];
    const id = SEGMENTS.push([x0, y0, x1, y1]) - 1;
    for (let cx = Math.floor(Math.min(x0, x1) / CELL); cx <= Math.floor(Math.max(x0, x1) / CELL); cx++) {
      for (let cy = Math.floor(Math.min(y0, y1) / CELL); cy <= Math.floor(Math.max(y0, y1) / CELL); cy++) {
        const k = `${cx},${cy}`;
        const list = GRID.get(k);
        if (list) list.push(id); else GRID.set(k, [id]);
      }
    }
  }
}

// Does segment (x0,y0)–(x1,y1) touch box b? Liang–Barsky clipping.
function segHitsBox([x0, y0, x1, y1]: [number, number, number, number], b: Box): boolean {
  let t0 = 0, t1 = 1;
  const dx = x1 - x0, dy = y1 - y0;
  for (const [p, q] of [[-dx, x0 - b[0]], [dx, b[2] - x0], [-dy, y0 - b[1]], [dy, b[3] - y0]]) {
    if (p === 0) { if (q < 0) return false; continue; }
    const t = q / p;
    if (p < 0) { if (t > t1) return false; if (t > t0) t0 = t; } else { if (t < t0) return false; if (t < t1) t1 = t; }
  }
  return true;
}

function crossesLine(b: Box): boolean {
  const seen = new Set<number>();
  for (let cx = Math.floor(b[0] / CELL); cx <= Math.floor(b[2] / CELL); cx++) {
    for (let cy = Math.floor(b[1] / CELL); cy <= Math.floor(b[3] / CELL); cy++) {
      for (const id of GRID.get(`${cx},${cy}`) ?? []) {
        if (seen.has(id)) continue;
        seen.add(id);
        if (segHitsBox(SEGMENTS[id], b)) return true;
      }
    }
  }
  return false;
}

// Spots to try around a marker, best first: right, left, the diagonals, above, below.
const SIDES: [number, number][] = [[1, 0], [-1, 0], [1, -1], [1, 1], [-1, -1], [-1, 1], [0, -1], [0, 1]];

/** Labels that fit at scale k (screen px per map unit) with markers drawn
    at scale g, keeping `selected` (a map id) first; and which place names
    (BACKDROP.places, by index) fit around them. */
export function placeLabels(k: number, g: number, selected: string): { labels: PlacedLabel[]; places: number[] } {
  const fs = LABEL_PX / k, gap = GAP_PX / k, pad = PAD_PX / k;
  const charW = fs * CHAR_W + TRACK_PX / k;
  const byId = new Map(MARKERS.map((m) => [m.id, m]));
  const sel = byId.get(selected);
  const dist = (m: Marker) => (sel ? Math.hypot(m.x - sel.x, m.y - sel.y) : 0);
  const rank = (m: Marker) => (m.id === selected ? 0 : NAMES[m.id]?.terminal ? 1 : m.kind === 'ring' ? 2 : 3);
  const order = [...MARKERS].sort((a, b) => rank(a) - rank(b) || dist(a) - dist(b));

  const taken: Box[] = MARKERS.map((m) => {
    const e = markerExtent(m, g) + pad;
    return [m.x - e, m.y - e, m.x + e, m.y + e];
  });
  const out: PlacedLabel[] = [];
  for (const m of order) {
    const text = NAMES[m.id]?.text;
    if (!text) continue;
    const e = markerExtent(m, g);
    const w = text.length * charW;
    const self = MARKERS.indexOf(m);
    let fallback: { label: PlacedLabel; box: Box } | null = null;
    let chosen: { label: PlacedLabel; box: Box } | null = null;
    let first: { label: PlacedLabel; box: Box } | null = null;
    for (const [sx, sy] of SIDES) {
      const diag = sx !== 0 && sy !== 0 ? 0.72 : 1;
      const ax = m.x + sx * (e * diag + gap);
      const midY = m.y + sy * (e * diag + gap + (sx === 0 ? fs * 0.5 : sy !== 0 ? fs * 0.25 : 0));
      const anchor = sx > 0 ? 'start' : sx < 0 ? 'end' : 'middle';
      const x0 = anchor === 'start' ? ax : anchor === 'end' ? ax - w : ax - w / 2;
      const box: Box = [x0 - pad, midY - fs * 0.5 - pad, x0 + w + pad, midY + fs * 0.5 + pad];
      const label: PlacedLabel = { id: m.id, x: ax, y: midY + fs * 0.36, anchor, text, side: [sx, sy] };
      first ??= { label, box };
      if (taken.some((t, i) => i !== self && overlaps(t, box))) continue;
      if (!crossesLine(box)) { chosen = { label, box }; break; }
      fallback ??= { label, box };
    }
    if (!chosen && rank(m) <= 2) chosen = fallback;
    if (!chosen && rank(m) === 0) chosen = first;   // the selected station is always named
    if (chosen) { out.push(chosen.label); taken.push(chosen.box); }
  }
  // Place names are faint background text: shown only where they're clear
  // of every station, label and line.
  const places: number[] = [];
  const pfs = PLACE_PX / k;
  BACKDROP.places.forEach((pl, i) => {
    const w = pl.text.length * (pfs * CHAR_W + PLACE_TRACK_PX / k);
    const box: Box = [pl.x - w / 2 - pad, pl.y - pfs * 0.8 - pad, pl.x + w / 2 + pad, pl.y + pfs * 0.2 + pad];
    if (!taken.some((t) => overlaps(t, box)) && !crossesLine(box)) { places.push(i); taken.push(box); }
  });
  return { labels: out, places };
}
