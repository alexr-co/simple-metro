import { describe, expect, it } from 'vitest';
import { placeLabels, placePlaces, badgeSpot, BADGE_PX, LABEL_PX, PLACE_PX } from './map-labels';
import { MARKERS, NAMES, VIEW } from './system-map';
import { PLACES } from './system-backdrop';

// Screen px per map unit for a 1000px-wide map at a given visible width.
const scale = (width: number) => 1000 / width;
const box = (lb: ReturnType<typeof placeLabels>[number], k: number) => {
  const fs = LABEL_PX / k, w = lb.text.length * (fs * 0.62 + 0.6 / k);
  const x0 = lb.anchor === 'start' ? lb.x : lb.anchor === 'end' ? lb.x - w : lb.x - w / 2;
  return [x0, lb.y - fs * 0.86, x0 + w, lb.y + fs * 0.14];
};

describe('placeLabels', () => {
  it('labels every station when zoomed in close', () => {
    expect(placeLabels(scale(300), 'A01')).toHaveLength(MARKERS.length);
  });

  it('keeps labels from overlapping one another', () => {
    for (const width of [VIEW.w, 2400, 750]) {
      const k = scale(width);
      const boxes = placeLabels(k, 'A01').map((lb) => box(lb, k));
      for (let i = 0; i < boxes.length; i++) {
        for (let j = i + 1; j < boxes.length; j++) {
          const [a, b] = [boxes[i], boxes[j]];
          expect(a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3]).toBe(false);
        }
      }
    }
  });

  it('leaves room for badges after a name', () => {
    const badges = new Map([['A01', 2], ['C02', 1], ['D01', 1], ['D02', 1], ['E03', 1]]);
    for (const width of [2400, 750, 420]) {
      const k = scale(width), labels = placeLabels(k, 'A01', undefined, badges);
      const r = BADGE_PX / 2 / k;
      for (const lb of labels) {
        expect(lb.badges).toBe(badges.get(lb.id) ?? 0);
        for (let i = 0; i < lb.badges; i++) {
          const { x, y } = badgeSpot(lb, i, k);
          for (const other of labels) {
            const [x0, y0, x1, y1] = box(other, k);
            if (other !== lb) expect(x - r < x1 && x0 < x + r && y - r < y1 && y0 < y + r).toBe(false);
          }
          for (const m of MARKERS) expect(Math.hypot(m.x - x, m.y - y)).toBeGreaterThan(r);
        }
      }
    }
  });

  it('names stations in `ahead` before others with the same badges', () => {
    const k = scale(2400), badges = new Map(MARKERS.map((m) => [m.id, 1]));
    const count = (ahead: Set<string>, of: Set<string>) =>
      placeLabels(k, 'A01', undefined, badges, ahead).filter((lb) => of.has(lb.id)).length;
    const named = new Set(placeLabels(k, 'A01', undefined, badges).map((lb) => lb.id));
    const dropped = new Set(MARKERS.map((m) => m.id).filter((id) => !named.has(id)));
    expect(dropped.size).toBeGreaterThan(0);
    expect(count(new Set(), dropped)).toBe(0);
    expect(count(dropped, dropped)).toBeGreaterThan(0);
  });

  it('drops labels when zoomed out, but keeps line ends and the selected station', () => {
    const labels = placeLabels(scale(VIEW.w), 'C03');   // Farragut West, in the crowded core
    const ids = new Set(labels.map((lb) => lb.id));
    expect(labels.length).toBeLessThan(MARKERS.length);
    expect(ids.has('C03')).toBe(true);
    for (const [id, n] of Object.entries(NAMES)) if (n.terminal) expect(ids.has(id)).toBe(true);
  });

  it('keeps labels inside the given bounds', () => {
    const k = scale(VIEW.w * 1.1);
    const b: [number, number, number, number] = [VIEW.x, VIEW.y, VIEW.x + VIEW.w, VIEW.y + VIEW.h];
    for (const lb of placeLabels(k, 'A01', b)) {
      const [x0, y0, x1, y1] = box(lb, k);
      expect(x0 >= b[0] && y0 >= b[1] && x1 <= b[2] && y1 <= b[3]).toBe(true);
    }
  });
});

describe('placePlaces', () => {
  const box = (x: number, y: number, w: number, fs: number) => [x - w / 2, y - fs, x + w / 2, y] as const;
  it('names places without covering station names or each other', () => {
    for (const width of [VIEW.w, 2400, 750]) {
      const k = 1300 / width;
      const labels = placeLabels(k, 'A01');
      const places = placePlaces(k, labels, PLACES);
      expect(places.length).toBeGreaterThan(0);
      const fs = PLACE_PX / k, lfs = LABEL_PX / k;
      const pb = places.map((p) => box(p.x, p.y, p.text.length * fs * 0.6, fs));
      const lb = labels.map((l) => {
        const w = l.text.length * lfs * 0.62;
        const x0 = l.anchor === 'start' ? l.x : l.anchor === 'end' ? l.x - w : l.x - w / 2;
        return [x0, l.y - lfs, x0 + w, l.y] as const;
      });
      const hit = (a: readonly number[], b: readonly number[]) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
      pb.forEach((a, i) => {
        for (const b of lb) expect(hit(a, b)).toBe(false);
        pb.forEach((b, j) => { if (i !== j) expect(hit(a, b)).toBe(false); });
      });
    }
  });

  it('names only a few big places when zoomed right out', () => {
    const k = 1300 / VIEW.w;
    expect(placePlaces(k, placeLabels(k, 'A01'), PLACES).length).toBeLessThanOrEqual(10);
  });
});
