/* Desktop map: the whole system at its real proportions over a street map,
   with every train in service drawn where it is. Centred on the selected
   station; drag to look around. Station markers pick a station; trains can be
   followed. */

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { LINES, type ElevatorOutage, type LineCode } from './lib/metro-data';
import { VIEW, ROUTES, MARKERS, BACKDROP } from './lib/system-map';
import { LABEL_PX, placeLabels } from './lib/map-labels';
import {
  dotRadiusPx, lineWidthPx, markerExtentPx, markerStrokePx, offsetPath, pillLengthPx, pillThicknessPx,
  pitchPx, ringRadiusPx, tileZoom, tilesFor, trainRadiusPx,
} from './lib/map-geometry';
import { STATION_XY, mapId, type Placed } from './lib/train-position';
import { useNowSecond } from './lib/now';

export interface MapTrain {
  p: Placed;
  heldMin: number | null;    // minutes stopped at a station mid-route, once that's long enough to call it held
  eta: string | null;        // "4 MIN" / "ARR" / "BRD" at the selected station, if it's on the board
}
type Status = 'loading' | 'live' | 'reconnecting' | 'error';

// Zoom levels as how many map units (150 to the km) fit across the map,
// after level 0, which fits the whole system in the window. The default fits
// downtown; the closest shows streets and buildings.
const ZOOM_WIDTHS = [4500, 2400, 1300, 750, 420, 220, 120];
const ZOOMS = ZOOM_WIDTHS.length + 1;
const DEFAULT_ZOOM = 4;
const FIT_PAD_PX = 28;          // space around the whole system at level 0
const LS_ZOOM = 'simply-wmata.mapzoom3';   // new key whenever the levels change
// Basemap: OpenStreetMap's standard tiles, through our Worker's edge cache
// (worker/index.ts), muted to match the theme by the filters below.
const TILE_URL = (z: number, x: number, y: number) => `/api/tiles/${z}/${x}/${y}.png`;
// Tiles one level coarser than the screen needs, drawn at twice the size:
// OpenStreetMap's standard style is busy, and the coarser level leaves out
// parking icons, small paths and most shop labels.
const TILE_COARSER = 1;
// Colour matrices for the tiles. Light: mostly desaturated and faded toward
// the app's warm paper. Dark: brightness inverted (same weights on every
// channel, so no colour cast), so land goes near the stage colour and labels
// turn light.
const MUTE_LIGHT = '0.139 0.155 0.016 0 0.655  0.046 0.248 0.016 0 0.645  0.046 0.155 0.109 0 0.62  0 0 0 1 0';
const MUTE_DARK = '-0.038 -0.129 -0.013 0 0.267  -0.038 -0.129 -0.013 0 0.257  -0.038 -0.129 -0.013 0 0.217  0 0 0 1 0';
const LINE_ORDER: LineCode[] = ['RD', 'OR', 'SV', 'BL', 'YL', 'GR'];
const DRAW_ORDER: LineCode[] = ['YL', 'GR', 'BL', 'SV', 'OR', 'RD'];
const GLOW: Record<LineCode, string> = {
  RD: '200,16,46', OR: '224,122,0', SV: '150,160,164', BL: '30,140,230', YL: '242,195,0', GR: '0,169,79',
};
const TRAIN_R = 6.5;           // the train symbol is drawn at this radius, then scaled
const TAG_CHAR_PX = 7.4;       // 11px with the tag's letter spacing
const RESIZE_SETTLE_MS = 200;  // a resize counts as over after this long without changes

// Badge corners around a station (alert first, then elevator), away from its label.
const CORNERS: [number, number][] = [[1, -1], [-1, -1], [1, 1], [-1, 1]];
function badgeCorners(side: [number, number] | undefined): [number, number][] {
  if (!side) return CORNERS;
  return [...CORNERS].sort((a, b) => (a[0] * side[0] + a[1] * side[1]) - (b[0] * side[0] + b[1] * side[1]));
}

function savedZoom(): number {
  const z = Number(localStorage.getItem(LS_ZOOM));
  return Number.isInteger(z) && z >= 0 && z < ZOOMS && localStorage.getItem(LS_ZOOM) !== null ? z : DEFAULT_ZOOM;
}

function AgeChip({ updatedAt }: { updatedAt: number }) {
  const now = useNowSecond();
  const sec = Math.max(0, now - Math.floor(updatedAt / 1000));
  return <>Positions as of {sec < 60 ? `${sec}s` : `${Math.floor(sec / 60)} min`} ago</>;
}

export default function SystemMap({
  trains, station, nameOf, onPickStation, alertStations, outages, status, hasData, updatedAt,
  hovered, selected, onHover, onSelect, dark,
}: {
  trains: MapTrain[];
  station: string;                       // map id of the selected station
  nameOf: (id: string) => string;
  onPickStation: (id: string) => void;
  alertStations: Set<string>;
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
  // Stage size, for the zoom scale. While the window is being resized the
  // view follows the size directly: gliding there (the transition used for
  // zooming and switching stations) would restart every frame and wobble.
  const stageRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [resizing, setResizing] = useState(false);
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    let settle: ReturnType<typeof setTimeout> | undefined;
    const ro = new ResizeObserver(([e]) => {
      setSize({ w: e.contentRect.width, h: e.contentRect.height });
      setResizing(true);
      clearTimeout(settle);
      settle = setTimeout(() => setResizing(false), RESIZE_SETTLE_MS);
    });
    ro.observe(el);
    return () => { ro.disconnect(); clearTimeout(settle); };
  }, []);

  const [zoom, setZoomState] = useState(savedZoom);
  const setZoom = (z: number) => {
    const next = Math.min(ZOOMS - 1, Math.max(0, z));
    setZoomState(next);
    localStorage.setItem(LS_ZOOM, String(next));
  };

  // Where the view is centred: the selected station, unless the map has been
  // dragged. Switching stations re-centres.
  const [center, setCenter] = useState<{ x: number; y: number } | null>(null);
  const [centeredOn, setCenteredOn] = useState(station);
  if (centeredOn !== station) { setCenteredOn(station); setCenter(null); }

  // Level 0 fits the stations into the window both ways, with a margin.
  const fitK = size.w > 0
    ? Math.min((size.w - 2 * FIT_PAD_PX) / VIEW.w, (size.h - 2 * FIT_PAD_PX) / VIEW.h)
    : 1;
  const W = zoom === 0 ? size.w / fitK : ZOOM_WIDTHS[zoom - 1];
  const k = size.w > 0 ? size.w / W : 1;
  const H = size.h / k;
  const target = center ?? STATION_XY.get(station) ?? { x: 0, y: 0 };
  const clampAxis = (c: number, span: number, lo: number, len: number) =>
    span >= len ? lo + len / 2 : Math.min(Math.max(c, lo + span / 2), lo + len - span / 2);
  const cx = clampAxis(target.x, W, VIEW.x, VIEW.w);
  const cy = clampAxis(target.y, H, VIEW.y, VIEW.h);

  // Drag to pan. Pointer capture starts only once the pointer has moved, so
  // a plain click still reaches the station or train under it.
  const drag = useRef<{ id: number; sx: number; sy: number; cx: number; cy: number; moved: boolean } | null>(null);
  const [dragging, setDragging] = useState(false);
  const suppressClick = useRef(false);
  const onPointerDown = (e: PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0) return;
    drag.current = { id: e.pointerId, sx: e.clientX, sy: e.clientY, cx, cy, moved: false };
  };
  const onPointerMove = (e: PointerEvent<SVGSVGElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const dx = e.clientX - d.sx, dy = e.clientY - d.sy;
    if (!d.moved && Math.abs(dx) + Math.abs(dy) < 5) return;
    if (!d.moved) { d.moved = true; setDragging(true); e.currentTarget.setPointerCapture(e.pointerId); }
    setCenter({ x: d.cx - dx / k, y: d.cy - dy / k });
  };
  const endDrag = () => {
    if (drag.current?.moved) {
      suppressClick.current = true;
      setTimeout(() => { suppressClick.current = false; }, 0);
    }
    drag.current = null;
    setDragging(false);
  };
  const click = (fn: () => void) => () => { if (!suppressClick.current) fn(); };
  const keyActivate = (fn: () => void) => (e: KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fn(); }
  };

  const sel = trains.find((t) => t.p.v.id === selected) ?? null;
  const focusLine = sel?.p.v.line ?? null;
  const stale = status === 'reconnecting' || status === 'error';
  // Lines, stations and trains have on-screen sizes; in map units they're px / k.
  const r = trainRadiusPx(k) / k;
  const f = r / TRAIN_R;
  // Line offsets and labels are recomputed only when the scale changes
  // noticeably (not every frame of a window resize).
  const kq = Math.exp(Math.round(Math.log(k) * 12) / 12);
  const tracks = useMemo(() => ROUTES.map((rt) => offsetPath(rt, pitchPx(kq) / kq)), [kq]);
  // At level 0 the view doesn't move, so labels are kept inside it.
  const fitBox = zoom === 0
    ? [cx - W / 2, cy - H / 2, cx + W / 2, cy + H / 2].map((v) => Math.round(v)) as [number, number, number, number]
    : null;
  const fitKey = fitBox?.join(',') ?? '';
  // eslint-disable-next-line react-hooks/exhaustive-deps -- fitBox is captured via fitKey
  const labels = useMemo(() => placeLabels(kq, station, fitBox ?? undefined), [kq, station, fitKey]);
  const labelSide = new Map(labels.map((lb) => [lb.id, lb.side]));
  const outageIds = new Set(outages.map((o) => mapId(o.station)));
  const outageText = (id: string) => outages.filter((o) => mapId(o.station) === id)
    .map((o) => o.location).join('; ');
  const sorted = [...trains].sort((a, b) =>
    LINE_ORDER.indexOf(a.p.v.line) - LINE_ORDER.indexOf(b.p.v.line) || a.p.v.dir - b.p.v.dir || a.p.s - b.p.s);
  const selXY = STATION_XY.get(station);
  const markerById = new Map(MARKERS.map((m) => [m.id, m]));
  const selMarker = markerById.get(station);

  // Basemap tiles for the visible area (and a margin), plus a coarser layer
  // underneath that fills in while the sharp tiles load.
  const tz = Math.max(0, tileZoom(k) - TILE_COARSER);
  const mx = W * 0.15, my = H * 0.15;
  const tiles = size.w > 0
    ? [...tilesFor(Math.max(0, tz - 2), cx - W / 2 - mx, cy - H / 2 - my, cx + W / 2 + mx, cy + H / 2 + my),
       ...tilesFor(tz, cx - W / 2 - mx, cy - H / 2 - my, cx + W / 2 + mx, cy + H / 2 + my)]
    : [];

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
          <button type="button" onClick={() => setZoom(zoom - 1)} disabled={zoom === 0} aria-label="Zoom out">−</button>
          <button type="button" onClick={() => setZoom(zoom + 1)} disabled={zoom === ZOOMS - 1} aria-label="Zoom in">+</button>
          <button type="button" className="wide" onClick={() => { setCenter(null); setZoom(DEFAULT_ZOOM); }}>Recenter</button>
        </div>
      </div>

      <div className={'mx-stage' + (dark ? ' dark' : '') + (dragging ? ' dragging' : '') + (resizing ? ' resizing' : '')}
           ref={stageRef}>
        {size.w > 0 && (
          <svg width="100%" height="100%" onPointerDown={onPointerDown} onPointerMove={onPointerMove}
               onPointerUp={endDrag} onPointerCancel={endDrag}
               role="group" aria-label={`Map of Metro lines centred on ${nameOf(station)}`}>
            <g className="mx-view" style={{
              transform: `translate(${size.w / 2}px, ${size.h / 2}px) scale(${k}) translate(${-cx}px, ${-cy}px)`,
            }}>
              <g className="mx-backdrop" aria-hidden="true">
                <path className="dc" d={BACKDROP.dc} />
                <path className="park" d={BACKDROP.parks} />
                <path className="water" d={BACKDROP.water} />
                <path className="road" d={BACKDROP.roads} />
              </g>
              <filter id="mx-mute" colorInterpolationFilters="sRGB">
                <feColorMatrix type="matrix" values={dark ? MUTE_DARK : MUTE_LIGHT} />
              </filter>
              <g className="mx-tiles" aria-hidden="true" filter="url(#mx-mute)">
                {tiles.map((t) => (
                  <image key={`${t.z}/${t.x}/${t.y}`} href={TILE_URL(t.z, t.x, t.y)}
                         x={t.left} y={t.top} width={t.size * 1.002} height={t.size * 1.002} preserveAspectRatio="none" />
                ))}
              </g>
              <g className={'mx-lines' + (focusLine ? ' focus' : '')} aria-hidden="true">
                {DRAW_ORDER.flatMap((l) => ROUTES.map((rt, i) => rt.line === l && (
                  <polyline key={i} points={tracks[i].map(([x, y]) => `${x},${y}`).join(' ')}
                            stroke={LINES[l].color} strokeWidth={lineWidthPx(k) / k} className={focusLine === l ? 'on' : ''} />
                )))}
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
              {/* Service alerts and elevator outages beside their stations. */}
              <g aria-hidden="true">
                {[...alertStations].map((id) => {
                  const xy = STATION_XY.get(id); if (!xy) return null;
                  const m = markerById.get(id); if (!m) return null;
                  const e = markerExtentPx(m, k) / k + 6 * f;
                  const [dx, dy] = badgeCorners(labelSide.get(id))[0];
                  return (
                    <g key={'a' + id} transform={`translate(${xy.x + dx * e} ${xy.y + dy * e}) scale(${f})`} className="mx-alertmark">
                      <title>{`Service alert: ${nameOf(id)}`}</title>
                      <path d="M0 -7.5L8 6.5H-8Z" className="tri" />
                      <path d="M0 -2.5V2M0 4.2V4.3" className="bang" />
                    </g>
                  );
                })}
                {[...outageIds].map((id) => {
                  const xy = STATION_XY.get(id); if (!xy) return null;
                  const m = markerById.get(id); if (!m) return null;
                  const e = markerExtentPx(m, k) / k + 6 * f;
                  const [dx, dy] = badgeCorners(labelSide.get(id))[alertStations.has(id) ? 1 : 0];
                  return (
                    <g key={'e' + id} transform={`translate(${xy.x + dx * e} ${xy.y + dy * e}) scale(${f})`} className="mx-outmark">
                      <title>{`Elevator out at ${nameOf(id)}: ${outageText(id)}`}</title>
                      <rect x={-7} y={-7} width={14} height={14} rx={3} />
                      <path d="M0 -5L3.5 -1.5H-3.5ZM0 5L-3.5 1.5H3.5Z" />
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
                  <circle key={m.id} cx={m.x} cy={m.y} r={Math.max(10, markerExtentPx(m, k) + 5) / k} className="mx-sthit"
                          onClick={click(() => onPickStation(m.id))}>
                    <title>{nameOf(m.id)}</title>
                  </circle>
                ))}
              </g>
              <g className={stale ? 'mx-trains stale' : 'mx-trains'}>
                {sorted.map((t) => {
                  const { v, x, y, angle } = t.p;
                  const isSel = v.id === selected, isHov = v.id === hovered;
                  const ln = LINES[v.line];
                  const held = t.heldMin != null;
                  const dest = v.dest ? nameOf(mapId(v.dest)) : nameOf(t.p.route.stations[t.p.route.stations.length - 1]);
                  const where = held ? `Held at ${nameOf(t.p.at!)} · ${t.heldMin} min`
                    : t.p.at ? `At ${nameOf(t.p.at)}` : `Next: ${nameOf(t.p.next)}`;
                  const line1 = `${ln.name[0]} · ${dest} · ${v.cars ? `${v.cars} car` : ''}${t.eta ? ` · ${t.eta}` : ''}`
                    .replace(/ · $/, '').replace(' ·  · ', ' · ');
                  const glow = dark
                    ? `drop-shadow(0 0 3.5px rgba(${GLOW[v.line]},0.9)) drop-shadow(0 0 10px rgba(${GLOW[v.line]},0.4))`
                    : `drop-shadow(0 0.8px 1.5px rgba(22,20,13,0.4)) drop-shadow(0 0 6px rgba(${GLOW[v.line]},0.4))`;
                  const dim = focusLine && v.line !== focusLine;
                  // Tag on the right of the train, or the left near the right edge.
                  const tagW = Math.max(line1.length, where.length) * TAG_CHAR_PX + 22;
                  const screenX = (x - cx) * k + size.w / 2;
                  const flip = screenX + (r + 10) * k + tagW > size.w - 12;
                  const toggle = () => onSelect(isSel ? null : v.id);
                  return (
                    <g key={v.id} className={'mx-mtrain' + (dim ? ' dim' : '')} style={{ transform: `translate(${x}px, ${y}px)` }}
                       role="button" tabIndex={0} aria-pressed={isSel}
                       aria-label={`${ln.name} line train to ${dest}, ${where.toLowerCase()}`}
                       onClick={click(toggle)} onKeyDown={keyActivate(toggle)}
                       onMouseEnter={() => onHover(v.id)} onMouseLeave={() => onHover(null)}
                       onFocus={() => onHover(v.id)} onBlur={() => onHover(null)}>
                      {(isSel || isHov) && <circle r={r * 2.6} className="ring" strokeWidth={(isSel ? 2.2 : 1.2) * f} />}
                      <path className="arrow" transform={`rotate(${angle}) scale(${f})`} d="M9 -4L16 0L9 4Z" />
                      <circle r={r} className={held ? 'dot held' : 'dot'} style={{
                        fill: held ? 'var(--stage)' : ln.color,
                        stroke: held ? ln.color : undefined,
                        strokeWidth: (held ? 3 : 1.5) * f,
                        filter: glow,
                      }} />
                      {isSel && (
                        <g transform={`translate(${flip ? -(r + 10) : r + 10} 0) scale(${1 / k})`} className="mx-tag">
                          <rect x={flip ? -tagW : 0} y={-21} width={tagW} height={42} rx={8} />
                          <text x={flip ? -tagW + 11 : 11} y={-4}>{line1.toUpperCase()}</text>
                          <text x={flip ? -tagW + 11 : 11} y={13} className={held ? 'held' : 'sub'}>{where.toUpperCase()}</text>
                        </g>
                      )}
                    </g>
                  );
                })}
              </g>
            </g>
          </svg>
        )}
        <div className="mx-attrib">
          © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> contributors
        </div>
        {chip && <div className="mx-mapchip">{chip}</div>}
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
          <span><svg width="13" height="13" viewBox="-8 -8 16 16" aria-hidden="true"><path d="M0 -7.5L8 6.5H-8Z" fill="#d97706" /></svg>Service alert</span>
          <span><i className="k-out" />Elevator out</span>
        </div>
        <span>Click a station for its arrivals · click a train to follow it · drag to move</span>
      </div>
    </section>
  );
}
