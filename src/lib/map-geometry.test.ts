import { describe, expect, it } from 'vitest';
import { lineWidthPx, offsetPath, pitchPx } from './map-geometry';
import { ROUTES } from './system-map';

type Pt = [number, number];
const distToLine = (p: Pt, line: Pt[]) => {
  let min = Infinity;
  for (let i = 1; i < line.length; i++) {
    const [a, b] = [line[i - 1], line[i]], dx = b[0] - a[0], dy = b[1] - a[1];
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1e-9)));
    min = Math.min(min, Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy));
  }
  return min;
};

describe('offsetPath', () => {
  // Lines may cross, but never run along on top of each other, also where they part.
  it.each([0.1, 0.3, 1, 3])('keeps every line visible at %f px per map unit', (k) => {
    const drawn = ROUTES.map((r) => offsetPath(r, pitchPx(k) / k));
    const hidden: string[] = [];
    ROUTES.forEach((a, i) => ROUTES.forEach((b, j) => {
      if (a.line === b.line) return;
      let run = 0, longest = 0;                      // px in a row under the other line
      const step = 2 / k;
      for (let n = 1; n < drawn[i].length; n++) {
        const [p, q] = [drawn[i][n - 1], drawn[i][n]], len = Math.hypot(q[0] - p[0], q[1] - p[1]);
        for (let s = 0; s < len; s += step) {
          const at: Pt = [p[0] + (q[0] - p[0]) * s / len, p[1] + (q[1] - p[1]) * s / len];
          run = distToLine(at, drawn[j]) * k < lineWidthPx(k) / 2 ? run + Math.min(step, len - s) * k : 0;
          longest = Math.max(longest, run);
        }
      }
      if (longest > 15) hidden.push(`${a.line} under ${b.line}: ${Math.round(longest)}px`);
    }));
    expect(hidden).toEqual([]);
  });
});
