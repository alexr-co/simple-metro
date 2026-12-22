/* Where the live map is looking: how far in it's zoomed, and what it's
   centred on. Zoom is a number from 0 (the whole system fits the window) to
   MAX_ZOOM (a few blocks). The buttons step between whole levels; pinching
   and scrolling land anywhere in between. */

import { VIEW } from './system-map';

export interface Size { w: number; h: number }
export interface Point { x: number; y: number }
/** W × H map units are in view, centred on (cx, cy), at k screen px per unit. */
export interface MapView { W: number; H: number; k: number; cx: number; cy: number }

// Map units (150 to the km) across the map at levels 1, 2, 3… The default
// fits downtown.
const ZOOM_WIDTHS = [4500, 2400, 1300, 750, 420, 220];
export const MAX_ZOOM = ZOOM_WIDTHS.length;
export const DEFAULT_ZOOM = 4;
const FIT_PAD_PX = 28;          // space around the whole system at level 0
const PAN_PAD_PX = 180;         // how far past the outermost stations you can drag, on screen:
                                // room for the longest name (Franconia–Springfield)

export const clampZoom = (z: number) => Math.min(MAX_ZOOM, Math.max(0, z));

// Level 0 fits the stations into the window both ways, with a margin.
function fitWidth(size: Size): number {
  const k = Math.min((size.w - 2 * FIT_PAD_PX) / VIEW.w, (size.h - 2 * FIT_PAD_PX) / VIEW.h);
  return size.w / Math.max(k, 1e-3);
}
const widthAt = (level: number, size: Size) => (level === 0 ? fitWidth(size) : ZOOM_WIDTHS[level - 1]);

/** Map units across the window at a zoom. Between levels, equal steps of zoom
    scale the map by equal amounts. */
export function widthForZoom(zoom: number, size: Size): number {
  const lo = Math.min(MAX_ZOOM - 1, Math.floor(zoom)), t = zoom - lo;
  if (t === 0) return widthAt(lo, size);
  return widthAt(lo, size) ** (1 - t) * widthAt(lo + 1, size) ** t;
}

/** The zoom that shows W map units across (the inverse of widthForZoom). */
export function zoomForWidth(W: number, size: Size): number {
  for (let lo = 0; lo < MAX_ZOOM; lo++) {
    const a = widthAt(lo, size), b = widthAt(lo + 1, size);
    if (W > b) return clampZoom(lo + Math.log(a / W) / Math.log(a / b));
  }
  return MAX_ZOOM;
}

const clampAxis = (c: number, span: number, lo: number, len: number) =>
  span >= len ? lo + len / 2 : Math.min(Math.max(c, lo + span / 2), lo + len - span / 2);

/** The view at a zoom, centred as near to `target` as the map's edges allow.
    Level 0 always shows the whole system, centred. Closer in, the view can go
    a margin past the outermost stations, so their names fit; the margin grows
    over the first level so that zooming all the way out doesn't jump. */
export function viewAt(zoom: number, target: Point, size: Size): MapView {
  if (size.w <= 0) return { W: 1, H: 0, k: 1, cx: target.x, cy: target.y };
  const W = widthForZoom(zoom, size), k = size.w / W, H = size.h / k;
  const pad = (PAN_PAD_PX * Math.min(1, zoom)) / k;
  return {
    W, H, k,
    cx: clampAxis(target.x, W, VIEW.x - pad, VIEW.w + 2 * pad),
    cy: clampAxis(target.y, H, VIEW.y - pad, VIEW.h + 2 * pad),
  };
}

/** The map point under a spot on screen (px from the window's top left). */
export const pointAt = (view: MapView, at: Point, size: Size): Point => ({
  x: view.cx + (at.x - size.w / 2) / view.k,
  y: view.cy + (at.y - size.h / 2) / view.k,
});

/** The zoom and centre that put `point` under a spot on screen, at (about) a scale. */
export function zoomAround(point: Point, at: Point, k: number, size: Size): { zoom: number; center: Point } {
  const zoom = zoomForWidth(size.w / k, size);
  const k2 = size.w / widthForZoom(zoom, size);
  const v = viewAt(zoom, { x: point.x - (at.x - size.w / 2) / k2, y: point.y - (at.y - size.h / 2) / k2 }, size);
  return { zoom, center: { x: v.cx, y: v.cy } };
}
