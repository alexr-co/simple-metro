/* Live map: the whole system at its real proportions over a map of the area,
   with every train in service drawn where it is. Centred on the selected
   station; drag to look around, pinch or scroll to zoom. Station markers pick a station; trains can be
   followed. */

import {
  useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState,
  type KeyboardEvent, type PointerEvent, type ReactNode,
} from 'react';
import { LINES, type ElevatorOutage, type LineCode } from './lib/metro-data';
import { ROUTES, MARKERS } from './lib/system-map';
import {
  DEFAULT_ZOOM, MAX_ZOOM, clampZoom, pointAt, viewAt, zoomAround, type Point,
} from './lib/map-view';
import { BADGE_PX, LABEL_PX, PLACE_PX, badgeSpot, placeLabels, placePlaces, stationLabelBox } from './lib/map-labels';
import {
  dotRadiusPx, lineWidthPx, markerExtentPx, markerStrokePx, offsetPath, pillLengthPx, pillThicknessPx,
  pitchPx, ringRadiusPx, trainRadiusPx,
} from './lib/map-geometry';
import { STATION_XY, mapId, trackAhead, type Placed } from './lib/train-position';
import { useNowSecond } from './lib/now';

export interface MapTrain {
  p: Placed;
  jumps: number;             // goes up when it's suddenly elsewhere: it fades in there
  heldMin: number | null;    // minutes stopped at a station mid-route, once that's long enough to call it held
  eta: string | null;        // "4 MIN" / "ARR" / "BRD" at the selected station, if it's on the board
}
type Status = 'loading' | 'live' | 'reconnecting' | 'error';

const LS_ZOOM = 'simply-wmata.mapzoom3';   // new key whenever the levels change
// The map of the area (roads, parks, place names) is big, so it loads with
// the map rather than with the app; local streets load a 3 km square at a
// time, only when zoomed in that far (src/lib/streets, from build.py).
type Backdrop = typeof import('./lib/system-backdrop');
const STREET_FILES = import.meta.glob<string>('./lib/streets/*.json', { import: 'd' });
const STREETS_MAX_W = 1300;     // local streets show from this zoom in (map units across)
const LINE_ORDER: LineCode[] = ['RD', 'OR', 'SV', 'BL', 'YL', 'GR'];
const DRAW_ORDER: LineCode[] = ['YL', 'GR', 'BL', 'OR', 'SV', 'RD'];
const GLOW: Record<LineCode, string> = {
  RD: '200,16,46', OR: '224,122,0', SV: '150,160,164', BL: '30,140,230', YL: '242,195,0', GR: '0,169,79',
};
// The badges beside stations, drawn the same on the map and in the legend.
const AlertMark = () => <><path d="M0 -7.5L8 6.5H-8Z" className="tri" /><path d="M0 -2.5V2M0 4.2V4.3" className="bang" /></>;
const OutageMark = () => <><rect x={-7} y={-7} width={14} height={14} rx={3} /><path d="M0 -5L3.5 -1.5H-3.5ZM0 5L-3.5 1.5H3.5Z" /></>;
const TRAIN_R = 6.5;           // the train symbol is drawn at this radius, then scaled
const TAG_CHAR_PX = 7.4;       // 11px with the tag's letter spacing
const RESIZE_SETTLE_MS = 200;  // a resize counts as over after this long without changes
const WHEEL_SETTLE_MS = 200;   // and so does zooming with the wheel or trackpad
// How fast scrolling zooms, per px scrolled. A trackpad pinch arrives as a
// scroll with ctrlKey set, in much smaller steps.
const WHEEL_SPEED = 0.002, WHEEL_PINCH_SPEED = 0.01;
const WHEEL_LINE_PX = 16;      // for browsers that report scrolling in lines
// Moving further than this is a drag, not a click. Fingers wobble more than mice.
const DRAG_PX = 5, TOUCH_DRAG_PX = 10;
// Fingers also need bigger targets. A station's grows only until it meets its
// nearest neighbour's.
const TOUCH = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
const TOUCH_STATION_PX = 20, TOUCH_TRAIN_PX = 14;
const LABEL_HIT_PX = TOUCH ? 5 : 2;   // around a station's name
const NEAREST = new Map(MARKERS.map((m) => [m.id,
  Math.min(...MARKERS.filter((o) => o !== m).map((o) => Math.hypot(o.x - m.x, o.y - m.y)))]));
const HIGHLIGHT_FADE_MS = 300; // keep in step with .mx-ahead in styles.css
const TAG_EDGE_PX = 8;         // a followed train's tag stays this far inside the map

function savedZoom(): number {
  const saved = localStorage.getItem(LS_ZOOM);
  const z = Number(saved);
  return saved !== null && Number.isFinite(z) ? clampZoom(z) : DEFAULT_ZOOM;
}
const saveZoom = (z: number) => localStorage.setItem(LS_ZOOM, String(Math.round(z * 100) / 100));

function AgeChip({ updatedAt }: { updatedAt: number }) {
  const now = useNowSecond();
  const sec = Math.max(0, now - Math.floor(updatedAt / 1000));
  return <>Positions as of {sec < 60 ? `${sec}s` : `${Math.floor(sec / 60)} min`} ago</>;
}

/** Shifts a train from the track's centre onto its own line. The two scales
    keep the line spacing out of the animated part, so trains glide between
    updates but stay on their lines while zooming. */
function OnLine({ side: [x, y], pitch, children }: { side: [number, number]; pitch: number; children: ReactNode }) {
  return (
    <g transform={`scale(${pitch})`}>
      <g className="mx-side" style={{ transform: `translate(${x}px, ${y}px)` }}>
        <g transform={`scale(${1 / pitch})`}>{children}</g>
      </g>
    </g>
  );
}

export default function SystemMap({
  trains, batch, station, nameOf, onPickStation, alertStations, lineAlertStations, outages, status, hasData, updatedAt,
  hovered, selected, onHover, onSelect, dark,
}: {
  trains: MapTrain[];
  batch: number;                         // when this changes, trains fade in rather than glide
  station: string;                       // map id of the selected station
  nameOf: (id: string) => string;
  onPickStation: (id: string) => void;
  alertStations: Set<string>;            // stations a service alert is about
  lineAlertStations: Set<string>;        // other stations on a line with one
  outages: ElevatorOutage[];
  status: Status;
  hasData: boolean;                      // train positions have arrived at least once
  updatedAt: number | null;
  hovered: string | null;
  selected: string | null;
  onHover: (id: string | null) => void;
  onSelect: (id: string | null) => void;
  dark: boolean;
}) {
  // Stage size, for the zoom scale. The header above the map can change height
  // when another station is picked; the map glides through that. While the
  // window is being resized, though, the
  // view follows the size directly: gliding there (the transition used for
  // zooming and switching stations) would restart every frame and wobble.
  const stageRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [resizing, setResizing] = useState(false);
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    let settle: ReturnType<typeof setTimeout> | undefined;
    let win = '';
    const ro = new ResizeObserver(([e]) => {
      setSize({ w: e.contentRect.width, h: e.contentRect.height });
      const now = `${window.innerWidth}x${window.innerHeight}`;
      if (now === win) return;
      win = now;
      setResizing(true);
      clearTimeout(settle);
      settle = setTimeout(() => setResizing(false), RESIZE_SETTLE_MS);
    });
    ro.observe(el);
    return () => { ro.disconnect(); clearTimeout(settle); };
  }, []);

  const [zoom, setZoomState] = useState(savedZoom);
  const setZoom = (z: number) => { setZoomState(clampZoom(z)); saveZoom(clampZoom(z)); };

  // Where the view is centred: the selected station, unless the map has been
  // dragged. Switching stations re-centres.
  const [center, setCenter] = useState<Point | null>(null);
  const [centeredOn, setCenteredOn] = useState(station);
  if (centeredOn !== station) { setCenteredOn(station); setCenter(null); }

  const { W, H, k, cx, cy } = viewAt(zoom, center ?? STATION_XY.get(station) ?? { x: 0, y: 0 }, size);

  // The view as of the latest gesture event, which can be ahead of the last
  // render when several events arrive in one frame.
  const now = useRef({ zoom, center: { x: cx, y: cy }, size });
  useLayoutEffect(() => { now.current = { zoom, center: { x: cx, y: cy }, size }; });
  const look = useCallback((next: { zoom: number; center: Point }) => {
    now.current = { ...now.current, ...next };
    setZoomState(next.zoom);
    setCenter(next.center);
  }, []);
  const currentView = () => viewAt(now.current.zoom, now.current.center, now.current.size);
  const onStage = (e: { clientX: number; clientY: number }): Point => {
    const box = stageRef.current!.getBoundingClientRect();
    return { x: e.clientX - box.left - stageRef.current!.clientLeft, y: e.clientY - box.top - stageRef.current!.clientTop };
  };

  // One finger (or the mouse) drags the map; two pinch it. Either way the map
  // points under the fingers when the gesture began stay under them. Pointer
  // capture starts only once the pointer has moved, so a plain click still
  // reaches the station or train under it.
  const pointers = useRef(new Map<number, Point>());
  const gesture = useRef<{ start: Point; point: Point; dist: number; k: number; moved: boolean } | null>(null);
  const [dragging, setDragging] = useState(false);
  const suppressClick = useRef(false);
  // The middle of the fingers, and how far apart they are (0 for one).
  const grip = () => {
    const [a, b = a] = [...pointers.current.values()];
    return { mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, dist: Math.hypot(a.x - b.x, a.y - b.y) };
  };
  // Starts over whenever a finger is added or lifted, so the map doesn't jump.
  const beginGesture = (moved: boolean) => {
    const { mid, dist } = grip(), view = currentView();
    gesture.current = { start: mid, point: pointAt(view, mid, now.current.size), dist, k: view.k, moved };
  };
  const onPointerDown = (e: PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0 || pointers.current.size === 2) return;
    pointers.current.set(e.pointerId, onStage(e));
    const pinching = pointers.current.size === 2;
    if (pinching) {
      for (const id of pointers.current.keys()) e.currentTarget.setPointerCapture(id);
      setDragging(true);
    }
    beginGesture(pinching);
  };
  const onPointerMove = (e: PointerEvent<SVGSVGElement>) => {
    const g = gesture.current;
    if (!g || !pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, onStage(e));
    const { mid, dist } = grip();
    if (!g.moved) {
      if (Math.hypot(mid.x - g.start.x, mid.y - g.start.y) < (e.pointerType === 'touch' ? TOUCH_DRAG_PX : DRAG_PX)) return;
      g.moved = true;
      setDragging(true);
      e.currentTarget.setPointerCapture(e.pointerId);
    }
    if (g.dist > 0 && dist > 0) {
      look(zoomAround(g.point, mid, (g.k * dist) / g.dist, now.current.size));
    } else {
      const { size: s, zoom: z } = now.current;
      const v = viewAt(z, { x: g.point.x - (mid.x - s.w / 2) / g.k, y: g.point.y - (mid.y - s.h / 2) / g.k }, s);
      look({ zoom: z, center: { x: v.cx, y: v.cy } });
    }
  };
  const onPointerEnd = (e: PointerEvent<SVGSVGElement>) => {
    if (!pointers.current.delete(e.pointerId)) return;
    if (gesture.current?.dist) saveZoom(now.current.zoom);
    if (pointers.current.size > 0) { beginGesture(true); return; }
    if (gesture.current?.moved) {
      suppressClick.current = true;
      setTimeout(() => { suppressClick.current = false; }, 0);
    }
    gesture.current = null;
    setDragging(false);
  };

  // Scrolling zooms around the pointer, and so does pinching a trackpad: that
  // comes as a scroll too, except in Safari, which has its own gesture events.
  // Added by hand because React's wheel listeners can't stop the page zooming.
  const [wheeling, setWheeling] = useState(false);
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    let settle: ReturnType<typeof setTimeout> | undefined;
    const zoomBy = (factor: number, e: { clientX: number; clientY: number }) => {
      const { zoom: z, center: c, size: s } = now.current;
      if (s.w <= 0 || pointers.current.size > 0) return;
      const box = el.getBoundingClientRect();
      const at = { x: e.clientX - box.left - el.clientLeft, y: e.clientY - box.top - el.clientTop };
      const view = viewAt(z, c, s);
      const next = zoomAround(pointAt(view, at, s), at, view.k * factor, s);
      clearTimeout(settle);
      settle = setTimeout(() => { setWheeling(false); saveZoom(now.current.zoom); }, WHEEL_SETTLE_MS);
      if (next.zoom === z) return;     // already all the way in or out
      setWheeling(true);
      look(next);
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const px = e.deltaY * (e.deltaMode === 1 ? WHEEL_LINE_PX : 1);
      zoomBy(Math.exp(-px * (e.ctrlKey ? WHEEL_PINCH_SPEED : WHEEL_SPEED)), e);
    };
    let lastScale = 1;
    const onGesture = (ev: Event) => {
      ev.preventDefault();
      const e = ev as Event & { scale: number; clientX: number; clientY: number };
      if (e.type === 'gesturechange') zoomBy(e.scale / lastScale, e);
      lastScale = e.type === 'gesturestart' ? 1 : e.scale;
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    el.addEventListener('gesturestart', onGesture);
    el.addEventListener('gesturechange', onGesture);
    return () => {
      clearTimeout(settle);
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('gesturestart', onGesture);
      el.removeEventListener('gesturechange', onGesture);
    };
  }, [look]);
  // Clicking a train follows it; a click anywhere else on the map (a station
  // too) reaches the map itself, which stops following.
  const click = (fn: () => void) => () => { if (!suppressClick.current) fn(); };
  const keyActivate = (fn: () => void) => (e: KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fn(); }
  };

  const stationHitPx = (m: (typeof MARKERS)[number]) => Math.max(10, markerExtentPx(m, k) + 5,
    TOUCH ? Math.min(TOUCH_STATION_PX, (NEAREST.get(m.id)! * k) / 2) : 0);

  const sel = trains.find((t) => t.p.v.id === selected) ?? null;
  const focusLine = sel?.p.v.line ?? null;
  // The followed train's track ahead lights up. When it's no longer followed,
  // its track stays drawn until it has faded out.
  const followed = sel?.p ?? null;
  const [lastFollowed, setLastFollowed] = useState<Placed | null>(null);
  const [fading, setFading] = useState<Placed[]>([]);
  if (followed !== lastFollowed) {
    setLastFollowed(followed);
    if (followed?.v.id !== lastFollowed?.v.id) {
      setFading([...fading, ...(lastFollowed ? [lastFollowed] : [])].filter((p) => p.v.id !== followed?.v.id));
    }
  }
  useEffect(() => {
    if (fading.length === 0) return;
    const t = setTimeout(() => setFading([]), HIGHLIGHT_FADE_MS + 100);
    return () => clearTimeout(t);
  }, [fading]);
  const stale = status === 'reconnecting' || status === 'error';
  // Lines, stations and trains have on-screen sizes; in map units they're px / k.
  const r = trainRadiusPx(k) / k;
  const f = r / TRAIN_R;
  // Badges after a station's name: a service alert, then an elevator outage.
  const outageIds = useMemo(() => new Set(outages.map((o) => mapId(o.station))), [outages]);
  const badges = useMemo(() => {
    const n = new Map<string, number>();
    for (const ids of [alertStations, lineAlertStations, outageIds]) for (const id of ids) n.set(id, (n.get(id) ?? 0) + 1);
    return n;
  }, [alertStations, lineAlertStations, outageIds]);
  const ahead = useMemo(() => new Set([...alertStations, ...outageIds]), [alertStations, outageIds]);
  // Line offsets and labels are recomputed only when the scale changes
  // noticeably (not every frame of a window resize).
  const kq = Math.exp(Math.round(Math.log(k) * 12) / 12);
  const pitch = pitchPx(kq) / kq;
  const tracks = useMemo(() => ROUTES.map((rt) => offsetPath(rt, pitch)), [pitch]);
  // At level 0 the view doesn't move, so labels are kept inside it.
  const fitBox = zoom === 0
    ? [cx - W / 2, cy - H / 2, cx + W / 2, cy + H / 2].map((v) => Math.round(v)) as [number, number, number, number]
    : null;
  const fitKey = fitBox?.join(',') ?? '';
  // eslint-disable-next-line react-hooks/exhaustive-deps -- fitBox is captured via fitKey
  const labels = useMemo(() => placeLabels(kq, station, fitBox ?? undefined, badges, ahead), [kq, station, fitKey, badges, ahead]);
  const labelById = new Map(labels.map((lb) => [lb.id, lb]));
  const outageText = (id: string) => outages.filter((o) => mapId(o.station) === id)
    .map((o) => o.location).join('; ');
  const sorted = [...trains].sort((a, b) =>
    LINE_ORDER.indexOf(a.p.v.line) - LINE_ORDER.indexOf(b.p.v.line) || a.p.v.dir - b.p.v.dir || a.p.s - b.p.s);
  const describe = (t: MapTrain) => {
    const { v } = t.p, held = t.heldMin != null;
    const dest = v.dest ? nameOf(mapId(v.dest)) : nameOf(t.p.route.stations[t.p.route.stations.length - 1]);
    const where = held ? `Held at ${nameOf(t.p.at!)} · ${t.heldMin} min`
      : t.p.at ? `At ${nameOf(t.p.at)}` : `Next: ${nameOf(t.p.next)}`;
    return { held, dest, where };
  };
  // The followed train's tag: on its right, or its left near the right edge.
  // Where neither side has room (a phone), it goes underneath.
  const tagFor = (t: MapTrain) => {
    const { v, x, y } = t.p, { held, dest, where } = describe(t);
    const line1 = [LINES[v.line].name[0], dest, v.cars ? `${v.cars} car` : '', t.eta ?? ''].filter(Boolean).join(' · ');
    const tagW = Math.max(line1.length, where.length) * TAG_CHAR_PX + 22;
    const screenX = (x - cx) * k + size.w / 2, gap = (r + 10) * k;
    const fitsRight = screenX + gap + tagW <= size.w - 12, fitsLeft = screenX - gap - tagW >= TAG_EDGE_PX;
    const tagX = fitsRight ? gap : fitsLeft ? -gap - tagW
      : Math.max(TAG_EDGE_PX - screenX, Math.min(-tagW / 2, size.w - TAG_EDGE_PX - tagW - screenX));
    const tagY = fitsRight || fitsLeft ? 0 : r * 2.6 * k + 29;
    return (
      <g key={`${batch} ${v.id} ${t.jumps}`} className="mx-tagpos" aria-hidden="true" style={{ transform: `translate(${x}px, ${y}px)` }}>
        <OnLine side={t.p.side} pitch={pitch}>
          <g transform={`scale(${1 / k}) translate(${tagX} ${tagY})`} className="mx-tag">
            <rect y={-21} width={tagW} height={42} rx={8} />
            <text x={11} y={-4}>{line1.toUpperCase()}</text>
            <text x={11} y={13} className={held ? 'held' : 'sub'}>{where.toUpperCase()}</text>
          </g>
        </OnLine>
      </g>
    );
  };
  // Where a badge goes: after the station's name. Where there's no room for
  // the name, above the station: an alert to the right, an outage to the left.
  const badgeAt = (id: string, kind: 'alert' | 'outage'): string | null => {
    const lb = labelById.get(id), m = markerById.get(id);
    if (!m) return null;
    if (lb) {
      const { x, y } = badgeSpot(lb, kind === 'outage' && lb.badges > 1 ? 1 : 0, k);
      return `translate(${x} ${y}) scale(${BADGE_PX / 16 / k})`;
    }
    const e = markerExtentPx(m, k) / k + 6 * f;
    return `translate(${m.x + (kind === 'alert' ? e : -e)} ${m.y - e}) scale(${f})`;
  };
  const selXY = STATION_XY.get(station);
  const markerById = new Map(MARKERS.map((m) => [m.id, m]));
  const selMarker = markerById.get(station);

  // The area map, and the squares of local streets in (and just around) view.
  const [bd, setBd] = useState<Backdrop | null>(null);
  useEffect(() => { let live = true; void import('./lib/system-backdrop').then((m) => { if (live) setBd(m); }); return () => { live = false; }; }, []);
  const places = useMemo(() => (bd ? placePlaces(kq, labels, bd.PLACES, fitBox ?? undefined) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fitBox is captured via fitKey
    [bd, kq, labels, fitKey]);
  const [streets, setStreets] = useState<Record<string, string>>({});
  const cellKeys: string[] = [];
  if (bd && size.w > 0 && W <= STREETS_MAX_W) {
    const c = bd.STREET_CELL, m = 0.25;
    for (let i = Math.floor((cx - W * (0.5 + m)) / c); i <= Math.floor((cx + W * (0.5 + m)) / c); i++) {
      for (let j = Math.floor((cy - H * (0.5 + m)) / c); j <= Math.floor((cy + H * (0.5 + m)) / c); j++) {
        if (`./lib/streets/${i}_${j}.json` in STREET_FILES) cellKeys.push(`${i}_${j}`);
      }
    }
  }
  const cellsWanted = cellKeys.join(' ');
  const requested = useRef(new Set<string>());   // each square is fetched once
  useEffect(() => {
    for (const key of cellsWanted ? cellsWanted.split(' ') : []) {
      if (requested.current.has(key)) continue;
      requested.current.add(key);
      void STREET_FILES[`./lib/streets/${key}.json`]()
        .then((d) => setStreets((s) => ({ ...s, [key]: d })))
        .catch(() => requested.current.delete(key));   // try again next time it's in view
    }
  }, [cellsWanted]);
  // How much road detail suits this zoom (see .mx-backdrop in styles.css).
  const detail = W > STREETS_MAX_W ? 'far' : W > 750 ? 'mid' : W > 300 ? 'near' : 'close';

  let chip: ReactNode = null;
  if (!hasData) chip = status === 'error' ? 'Train positions unavailable' : 'Loading train positions…';
  else if (stale && updatedAt != null) chip = <AgeChip updatedAt={updatedAt} />;
  const closed = hasData && status === 'live' && trains.length === 0;

  return (
    <section className="mx-map" aria-label="Live train map" onKeyDown={(e) => { if (e.key === 'Escape') onSelect(null); }}>
      <div className="mx-maphead">
        <div className="mx-maptitle">
          <h2>Live train positions</h2>
          <span>{hasData ? `${trains.length} trains · ` : ''}{nameOf(station)}</span>
        </div>
        <div className="mx-mapbtns">
          <button type="button" onClick={() => setZoom(Math.ceil(zoom - 0.05) - 1)} disabled={zoom === 0} aria-label="Zoom out">−</button>
          <button type="button" onClick={() => setZoom(Math.floor(zoom + 0.05) + 1)} disabled={zoom === MAX_ZOOM} aria-label="Zoom in">+</button>
          <button type="button" className="wide" onClick={() => { setCenter(null); setZoom(DEFAULT_ZOOM); }}>Recenter</button>
        </div>
      </div>

      <div className={'mx-stage' + (dark ? ' dark' : '') + (dragging ? ' dragging' : '') + (wheeling ? ' wheeling' : '') + (resizing ? ' resizing' : '')}
           ref={stageRef}>
        {size.w > 0 && (
          <svg width="100%" onPointerDown={onPointerDown} onPointerMove={onPointerMove}
               onPointerUp={onPointerEnd} onPointerCancel={onPointerEnd}
               onClick={click(() => onSelect(null))}
               role="group" aria-label={`Map of Metro lines centred on ${nameOf(station)}`}>
            <g className="mx-view" style={{
              // Measured up from the bottom, which stays put when the header changes height.
              transform: `translate(${size.w / 2}px, calc(100lvh - ${size.h / 2}px)) scale(${k}) translate(${-cx}px, ${-cy}px)`,
            }}>
              <g className={`mx-backdrop ${detail}`} aria-hidden="true">
                {bd && <>
                  <path className="dc" d={bd.BACKDROP.dc} />
                  <path className="park" d={bd.BACKDROP.parks} />
                  <path className="water" d={bd.BACKDROP.water} />
                  {cellKeys.map((key) => streets[key] ? <path key={key} className="street" d={streets[key]} /> : null)}
                  <path className="major" d={bd.BACKDROP.major} />
                  <path className="road" d={bd.BACKDROP.roads} />
                </>}
              </g>
              <g className="mx-places" aria-hidden="true" fontSize={PLACE_PX / k} letterSpacing={1.5 / k}
                 strokeWidth={3 / k}>
                {places.map((p) => <text key={p.text} x={p.x} y={p.y} textAnchor="middle">{p.text}</text>)}
              </g>
              <g className={'mx-lines' + (focusLine ? ' focus' : '')} aria-hidden="true">
                {DRAW_ORDER.flatMap((l) => ROUTES.map((rt, i) => rt.line === l && (
                  <polyline key={i} points={tracks[i].map(([x, y]) => `${x},${y}`).join(' ')}
                            stroke={LINES[l].color} strokeWidth={lineWidthPx(k) / k} className={focusLine === l ? 'on' : ''} />
                )))}
                {[...fading, ...(followed ? [followed] : [])].map((p) => {
                  const ahead = trackAhead(p);
                  if (!ahead) return null;
                  const points = offsetPath(ahead, pitch).map(([x, y]) => `${x},${y}`).join(' ');
                  return (
                    <g key={p.v.id} className={'mx-ahead' + (p === followed ? '' : ' out')} stroke={LINES[ahead.line].color}>
                      <polyline className="glow" points={points} strokeWidth={(lineWidthPx(k) * 2.6) / k} />
                      <polyline points={points} strokeWidth={(lineWidthPx(k) * 1.15) / k} />
                    </g>
                  );
                })}
              </g>
              <g className="mx-stations" aria-hidden="true" style={{ strokeWidth: markerStrokePx(k) / k }}>
                {MARKERS.map((m) => {
                  if (m.kind === 'pill') {
                    const len = pillLengthPx(m, k) / k, th = pillThicknessPx(k) / k;
                    return <rect key={m.id} x={-len / 2} y={-th / 2} width={len} height={th} rx={th / 2}
                                 transform={`translate(${m.x} ${m.y}) rotate(${m.ang})`} />;
                  }
                  const rr = (m.kind === 'ring' ? ringRadiusPx(m, k) : dotRadiusPx(k)) / k;
                  return <circle key={m.id} cx={m.x} cy={m.y} r={rr} className={m.kind} />;
                })}
              </g>
              <g className="mx-labels" aria-hidden="true" fontSize={LABEL_PX / k} letterSpacing={0.6 / k}
                 strokeWidth={3 / k}>
                {labels.map((lb) => (
                  <text key={lb.id} x={lb.x} y={lb.y} textAnchor={lb.anchor}>{lb.text}</text>
                ))}
              </g>
              {/* Station names pick their station too, and so do the badges after them. */}
              <g aria-hidden="true">
                {labels.map((lb) => {
                  const [x0, y0, x1, y1] = stationLabelBox(lb, k, LABEL_HIT_PX / k);
                  return (
                    <rect key={lb.id} x={x0} y={y0} width={x1 - x0} height={y1 - y0} className="mx-labelhit"
                          onClick={click(() => onPickStation(lb.id))}>
                      <title>{nameOf(lb.id)}</title>
                    </rect>
                  );
                })}
              </g>
              {/* Service alerts and elevator outages, after station names. */}
              <g aria-hidden="true">
                {[...alertStations].map((id) => {
                  const at = badgeAt(id, 'alert');
                  return at && (
                    <g key={'a' + id} transform={at} className="mx-alertmark" onClick={click(() => onPickStation(id))}>
                      <title>{`Service alert: ${nameOf(id)}`}</title>
                      <AlertMark />
                    </g>
                  );
                })}
                {/* On a line with an alert: a quieter badge, and only after a name. */}
                {[...lineAlertStations].filter((id) => labelById.has(id)).map((id) => (
                  <g key={'l' + id} transform={badgeAt(id, 'alert') ?? undefined} className="mx-alertmark line"
                     onClick={click(() => onPickStation(id))}>
                    <title>{`Service alert on this line: ${nameOf(id)}`}</title>
                    <AlertMark />
                  </g>
                ))}
                {[...outageIds].map((id) => {
                  const at = badgeAt(id, 'outage');
                  return at && (
                    <g key={'e' + id} transform={at} className="mx-outmark" onClick={click(() => onPickStation(id))}>
                      <title>{`Elevator out at ${nameOf(id)}: ${outageText(id)}`}</title>
                      <OutageMark />
                    </g>
                  );
                })}
              </g>
              {selXY && (
                <g aria-hidden="true" transform={`translate(${selXY.x} ${selXY.y})`} className="mx-selst">
                  <circle r={((selMarker ? markerExtentPx(selMarker, k) : 6) + 9) / k} className="pulse" />
                  <circle r={((selMarker ? markerExtentPx(selMarker, k) : 6) + 9) / k} />
                </g>
              )}
              {/* Station hit targets. Mouse only: the station picker is the keyboard route. */}
              <g>
                {MARKERS.map((m) => (
                  <circle key={m.id} cx={m.x} cy={m.y} r={stationHitPx(m) / k} className="mx-sthit"
                          onClick={click(() => onPickStation(m.id))}>
                    <title>{nameOf(m.id)}</title>
                  </circle>
                ))}
              </g>
              <g key={batch} className={stale ? 'mx-trains stale' : 'mx-trains'}>
                {sorted.map((t) => {
                  const { v, x, y, angle } = t.p;
                  const isSel = v.id === selected, isHov = v.id === hovered;
                  const ln = LINES[v.line];
                  const { held, dest, where } = describe(t);
                  const glow = dark
                    ? `drop-shadow(0 0 3.5px rgba(${GLOW[v.line]},0.9)) drop-shadow(0 0 10px rgba(${GLOW[v.line]},0.4))`
                    : `drop-shadow(0 0.8px 1.5px rgba(22,20,13,0.4)) drop-shadow(0 0 6px rgba(${GLOW[v.line]},0.4))`;
                  const dim = focusLine && v.line !== focusLine;
                  const toggle = () => onSelect(isSel ? null : v.id);
                  return (
                    <g key={`${v.id} ${t.jumps}`} className={'mx-mtrain' + (dim ? ' dim' : '')} style={{ transform: `translate(${x}px, ${y}px)` }}
                       role="button" tabIndex={0} aria-pressed={isSel}
                       aria-label={`${ln.name} line train to ${dest}, ${where.toLowerCase()}`}
                       onClick={(e) => { e.stopPropagation(); click(toggle)(); }} onKeyDown={keyActivate(toggle)}
                       onPointerEnter={(e) => { if (e.pointerType === 'mouse') onHover(v.id); }}
                       onPointerLeave={() => onHover(null)}
                       onFocus={(e) => { if (e.currentTarget.matches(':focus-visible')) onHover(v.id); }} onBlur={() => onHover(null)}>
                      <OnLine side={t.p.side} pitch={pitch}>
                      {TOUCH && <circle r={TOUCH_TRAIN_PX / k} className="hit" />}
                      {(isSel || isHov) && <circle r={r * 2.6} className="ring" strokeWidth={(isSel ? 2.2 : 1.2) * f} />}
                      <path className="arrow" transform={`rotate(${angle}) scale(${f})`} d="M8.5 -5L18 0L8.5 5Z" />
                      <circle r={r} className={held ? 'dot held' : 'dot'} style={{
                        fill: held ? 'var(--stage)' : ln.color,
                        stroke: held ? ln.color : undefined,
                        strokeWidth: (held ? 3 : 1.5) * f,
                        filter: glow,
                      }} />
                      </OnLine>
                    </g>
                  );
                })}
              </g>
              {sel && tagFor(sel)}
            </g>
          </svg>
        )}
        {chip && <div className={'mx-mapchip' + (hasData ? '' : ' loading')}>{chip}</div>}
        {closed && (
          <div className="mx-mapclosed">
            <div className="t">No trains running right now</div>
            <div className="s">Arrivals will show here once service starts.</div>
          </div>
        )}
      </div>

      <div className="mx-maplegend">
        <div className="keys">
          <span><i className="k-train" />Train</span>
          <span><i className="k-held" />Held</span>
          <span><svg width="15" height="15" viewBox="-9 -9 18 18" aria-hidden="true" className="mx-alertmark"><AlertMark /></svg>Service alert</span>
          <span><svg width="15" height="15" viewBox="-8 -8 16 16" aria-hidden="true" className="mx-outmark"><OutageMark /></svg>Elevator out</span>
        </div>
        <span className="hint">Click a station or train · drag to move · scroll to zoom</span>
      </div>
    </section>
  );
}
