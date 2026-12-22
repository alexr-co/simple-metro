import { describe, expect, it } from 'vitest';
import { MAX_ZOOM, pointAt, viewAt, widthForZoom, zoomAround, zoomForWidth } from './map-view';
import { STATION_XY } from './train-position';
import { VIEW } from './system-map';

const PHONE = { w: 390, h: 520 }, LANDSCAPE = { w: 520, h: 300 }, DESKTOP = { w: 1000, h: 800 };
const downtown = STATION_XY.get('A01')!;

describe('map zoom', () => {
  it.each([PHONE, LANDSCAPE, DESKTOP])('closes in steadily and converts back, at %o', (size) => {
    let last = Infinity;
    for (let z = 0; z <= MAX_ZOOM; z += 0.25) {
      const W = widthForZoom(z, size);
      expect(W).toBeLessThan(last);
      expect(zoomForWidth(W, size)).toBeCloseTo(z, 6);
      last = W;
    }
  });

  it('stops at both ends', () => {
    expect(zoomForWidth(1e6, PHONE)).toBe(0);
    expect(zoomForWidth(1, PHONE)).toBe(MAX_ZOOM);
  });

  it('shows the whole system at level 0, wherever it was looking', () => {
    const v = viewAt(0, downtown, PHONE);
    expect(v.W).toBeGreaterThan(VIEW.w);
    expect(v.H).toBeGreaterThan(VIEW.h);
    expect(v.cx).toBeCloseTo(VIEW.x + VIEW.w / 2);
  });

  it('keeps the spot under the fingers in place while zooming', () => {
    const at = { x: 90, y: 400 };
    const before = viewAt(4, downtown, PHONE);
    const p = pointAt(before, at, PHONE);
    const { zoom, center } = zoomAround(p, at, before.k * 1.7, PHONE);
    const after = viewAt(zoom, center, PHONE);
    expect(after.k).toBeCloseTo(before.k * 1.7, 6);
    expect(pointAt(after, at, PHONE).x).toBeCloseTo(p.x, 6);
    expect(pointAt(after, at, PHONE).y).toBeCloseTo(p.y, 6);
  });
});
