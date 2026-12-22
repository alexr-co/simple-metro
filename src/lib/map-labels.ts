/* Station labels for the live map. The map is drawn at real proportions, so
   downtown stations are too close together to label them all; this picks
   which labels fit at the current zoom, and where. Labels keep a constant
   on-screen size, so zooming in makes room for more of them.

   Greedy: the selected station first, then line ends, then transfer
   stations, then those in `ahead`, then the rest nearest the selected station first. Each tries the
   spots around its marker in turn and takes the first that overlaps no other
   label or station and crosses no line; the important ones may cross a line
   (the label's halo keeps it readable) rather than go missing, and the
   selected station is always named. */

import { MARKERS, NAMES, ROUTES, type Marker } from './system-map';
import { markerExtentPx } from './map-geometry';

export interface PlacedLabel {
  id: string;
  x: number; y: number;          // text anchor point, baseline
  anchor: 'start' | 'middle' | 'end';
  text: string;
  badges: number;                // how many badges follow the name
}

export const LABEL_PX = 11;      // on-screen font size
const CHAR_W = 0.62;             // monospace advance, as a fraction of font size
const TRACK_PX = 0.6;            // letter spacing
const GAP_PX = 4;                // between a marker and its label
const RING_PX = 11;              // the selected station's label also clears the ring around it
export const BADGE_PX = 13;      // a badge after a name (service alert, elevator out)
const BADGE_GAP_PX = 4;          // before each badge
const PAD_PX = 2;                // clearance around labels when testing overlaps

const badgesWidthPx = (n: number) => n * (BADGE_GAP_PX + BADGE_PX);

/** Centre of a label's i-th badge (from 0), which follow its name, at scale k. */
export function badgeSpot(l: PlacedLabel, i: number, k: number): { x: number; y: number } {
  const w = l.text.length * (LABEL_PX * 0.6 + TRACK_PX);     // the font's own advance, so the gap is even
  const end = l.anchor === 'start' ? w : l.anchor === 'end' ? 0 : w / 2;
  return { x: l.x + (end + badgesWidthPx(i) + BADGE_GAP_PX + BADGE_PX / 2) / k, y: l.y - (LABEL_PX * 0.36) / k };
}

type Box = [number, number, number, number];   // x0, y0, x1, y1
const overlaps = (a: Box, b: Box) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];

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

/** Labels that fit at scale k (screen px per map unit), keeping `selected`
    (a map id) first. With `bounds` (map units: x0, y0, x1, y1), labels also
    stay inside it: used for the whole-system view, which doesn't move.
    `badges` says how many badges follow a station's name, and stations in
    `ahead` are named before other ordinary ones. */
export function placeLabels(
  k: number, selected: string, bounds?: Box, badges: ReadonlyMap<string, number> = new Map(),
  ahead: ReadonlySet<string> = new Set(),
): PlacedLabel[] {
  const fs = LABEL_PX / k, pad = PAD_PX / k;
  const charW = fs * CHAR_W + TRACK_PX / k;
  const byId = new Map(MARKERS.map((m) => [m.id, m]));
  const sel = byId.get(selected);
  const dist = (m: Marker) => (sel ? Math.hypot(m.x - sel.x, m.y - sel.y) : 0);
  const rank = (m: Marker) => (m.id === selected ? 0 : NAMES[m.id]?.terminal ? 1 : m.kind === 'ring' ? 2 : ahead.has(m.id) ? 3 : 4);
  const order = [...MARKERS].sort((a, b) => rank(a) - rank(b) || dist(a) - dist(b));

  const taken: Box[] = MARKERS.map((m) => {
    const e = markerExtentPx(m, k) / k + pad;
    return [m.x - e, m.y - e, m.x + e, m.y + e];
  });
  const out: PlacedLabel[] = [];
  for (const m of order) {
    const text = NAMES[m.id]?.text;
    if (!text) continue;
    const e = markerExtentPx(m, k) / k;
    const n = badges.get(m.id) ?? 0, badgesW = badgesWidthPx(n) / k;
    const w = text.length * charW + badgesW;
    const gap = (m.id === selected ? GAP_PX + RING_PX : GAP_PX) / k;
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
      const label: PlacedLabel = {
        id: m.id, y: midY + fs * 0.36, anchor, text, badges: n,
        x: anchor === 'start' ? ax : anchor === 'end' ? ax - badgesW : ax - badgesW / 2,
      };
      const inside = !bounds || (box[0] >= bounds[0] && box[1] >= bounds[1] && box[2] <= bounds[2] && box[3] <= bounds[3]);
      if (inside) first ??= { label, box };
      if (!inside || taken.some((t, i) => i !== self && overlaps(t, box))) continue;
      if (!crossesLine(box)) { chosen = { label, box }; break; }
      fallback ??= { label, box };
    }
    if (!chosen && rank(m) <= 2) chosen = fallback;
    if (!chosen && rank(m) === 0) chosen = first;   // the selected station is always named
    if (chosen) { out.push(chosen.label); taken.push(chosen.box); }
  }
  return out;
}

// ── place names ─────────────────────────────────────────────────────────────
// Cities, towns and communities, set quieter than station names and placed
// after them: biggest place first, each centred on its point if that spot
// clears every station, station label, line and name already placed.

export const PLACE_PX = 12;           // on-screen font size
const PLACE_CHAR_W = 0.6;            // proportional font: average advance
const PLACE_TRACK_PX = 1.5;          // letter spacing (names are set in capitals)
const PLACE_PAD_PX = 14;             // keeps names well apart from everything

export interface Place { text: string; x: number; y: number }
export interface PlacedPlace { text: string; x: number; y: number }

/** Box of a placed station label and its badges, with `pad` map units around it. */
export function stationLabelBox(l: PlacedLabel, k: number, pad: number): Box {
  const fs = LABEL_PX / k, w = l.text.length * (fs * CHAR_W + TRACK_PX / k);
  const x0 = l.anchor === 'start' ? l.x : l.anchor === 'end' ? l.x - w : l.x - w / 2;
  const midY = l.y - fs * 0.36;
  return [x0 - pad, midY - fs / 2 - pad, x0 + w + badgesWidthPx(l.badges) / k + pad, midY + fs / 2 + pad];
}

/** Place names that fit at scale k around the given station labels. Only the
    biggest places are tried when zoomed far out. */
export function placePlaces(k: number, labels: PlacedLabel[], places: Place[], bounds?: Box): PlacedPlace[] {
  const fs = PLACE_PX / k, pad = PLACE_PAD_PX / k;
  const charW = fs * PLACE_CHAR_W + PLACE_TRACK_PX / k;
  const limit = k < 0.15 ? 10 : k < 0.4 ? 30 : Infinity;   // how many to name
  const taken: Box[] = [
    ...MARKERS.map((m): Box => { const e = markerExtentPx(m, k) / k; return [m.x - e, m.y - e, m.x + e, m.y + e]; }),
    ...labels.map((l) => stationLabelBox(l, k, PAD_PX / k)),
  ];
  const out: PlacedPlace[] = [];
  for (const p of places) {
    if (out.length >= limit) break;
    const text = p.text.toUpperCase();
    const w = text.length * charW;
    // On its point if that's clear, else a little above or below it.
    for (const dy of [0, -2.2 * fs, 2.2 * fs]) {
      const y = p.y + dy;
      const box: Box = [p.x - w / 2 - pad, y - fs / 2 - pad, p.x + w / 2 + pad, y + fs / 2 + pad];
      if (bounds && (box[0] < bounds[0] || box[1] < bounds[1] || box[2] > bounds[2] || box[3] > bounds[3])) continue;
      const tight: Box = [p.x - w / 2, y - fs / 2, p.x + w / 2, y + fs / 2];
      if (taken.some((t) => overlaps(t, box)) || crossesLine(tight)) continue;
      out.push({ text, x: p.x, y: y + fs * 0.36 });
      taken.push(box);
      break;
    }
  }
  return out;
}
