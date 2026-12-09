import { describe, expect, it } from 'vitest';
import { placeLabels, LABEL_PX } from './map-labels';
import { MARKERS, NAMES, VIEW } from './system-map';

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
