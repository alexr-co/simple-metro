# Builds src/lib/system-map.ts: the whole Metro network at its real
# proportions. Stations sit at their real locations (latlon.json), lines
# follow the real track (tracks.json), and lines sharing track are drawn side
# by side. Station labels are placed by the app at each zoom level.
#   python3 scripts/system-map/build.py
import json, math, os, sys
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from model import *   # noqa: E402,F403
import geo            # noqa: E402

S = 150                          # map units per km
LAT0, LON0 = 38.8983, -77.0281   # Metro Center is (0, 0)
KX = 111.32 * math.cos(math.radians(LAT0)) * S
KY = 110.57 * S
def proj(lat, lon): return ((lon - LON0) * KX, -(lat - LAT0) * KY)

LL = json.load(open(os.path.join(HERE, 'latlon.json')))
TRACKS = json.load(open(os.path.join(HERE, 'tracks.json')))['tracks']
RAW = {k: [proj(*p) for p in v] for k, v in TRACKS.items()}
def raw(a, b):
    k = f'{a}|{b}'
    return RAW[k] if k in RAW else RAW[f'{b}|{a}'][::-1]

def nearest(poly, p):
    """(segment index, closest point) of polyline poly to point p."""
    best = None
    for i, (a, b) in enumerate(zip(poly, poly[1:])):
        dx, dy = b[0] - a[0], b[1] - a[1]; L2 = dx * dx + dy * dy or 1e-9
        t = min(1, max(0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L2))
        q = (a[0] + t * dx, a[1] + t * dy); d = math.dist(p, q)
        if best is None or d < best[0]: best = (d, i, q)
    return best[1], best[2]

# Each station sits on its track: WMATA's station coordinates are the
# station's centre, often a little off the rails. Where tracks cross (a
# transfer) it's the average, and the lines meet under the station's ring.
_snaps = {}
for codes in ROUTES.values():
    for a, b in zip(codes, codes[1:]):
        A, B = mid(a), mid(b); T = raw(A, B)
        _snaps.setdefault(A, set()).add(nearest(T, proj(*LL[A]))[1])
        _snaps.setdefault(B, set()).add(nearest(T, proj(*LL[B]))[1])
P = {m: (sum(q[0] for q in v) / len(v), sum(q[1] for q in v) / len(v)) for m, v in _snaps.items()}

def track(a, b):
    """Track points strictly between stations a and b (map ids), in map units."""
    T = raw(a, b)
    ia, _ = nearest(T, P[a]); ib, _ = nearest(T, P[b])
    # Points right next to a station would kink the line where the station's
    # (averaged) spot isn't exactly on this track.
    inner = [q for q in T[ia + 1:ib + 1] if math.dist(q, P[a]) > 12 and math.dist(q, P[b]) > 12]
    full = geo._simplify([P[a]] + inner + [P[b]], 1.0)
    return full[1:-1]

# Which lines share each stretch between two stations, for side-by-side offsets.
seg_lines = {}
for r, codes in ROUTES.items():
    for a, b in zip(codes, codes[1:]):
        seg_lines.setdefault(frozenset((mid(a), mid(b))), set()).add(LINE_OF[r])
def seg_offset(line, a, b):
    ls = sorted(seg_lines[frozenset((mid(a), mid(b)))], key=RANK.index)
    return (ls.index(line) - (len(ls) - 1) / 2) * PITCH

def inter(p1, d1, p2, d2):   # intersection of lines p1 + t·d1 and p2 + s·d2
    den = d1[0] * d2[1] - d1[1] * d2[0]
    if abs(den) < 1e-9: return None
    t = ((p2[0] - p1[0]) * d2[1] - (p2[1] - p1[1]) * d2[0]) / den
    return (p1[0] + t * d1[0], p1[1] + t * d1[1])

def offset_route(r):
    """The route's own track: the shared centreline shifted sideways by its slot."""
    codes = ROUTES[r]; line = LINE_OF[r]
    pts = []; subs = []   # (point, station code or None); offset of each piece after a point
    for i, c in enumerate(codes):
        pts.append((P[mid(c)], c))
        if i < len(codes) - 1:
            d = seg_offset(line, c, codes[i + 1])
            for q in track(mid(c), mid(codes[i + 1])):
                subs.append(d); pts.append((q, None))
            subs.append(d)
    out = []
    def add(x, y, c):
        pt = (round(x, 1), round(y, 1), c)
        if not out or out[-1][:2] != pt[:2]: out.append(pt)
        elif c: out[-1] = pt
    for i, (p, c) in enumerate(pts):
        segs = []
        if i > 0: segs.append((pts[i - 1][0], p, subs[i - 1]))
        if i < len(pts) - 1: segs.append((p, pts[i + 1][0], subs[i]))
        offs = []
        for a, b, d in segs:
            dx, dy = b[0] - a[0], b[1] - a[1]; L = math.hypot(dx, dy) or 1e-9
            n = (-dy / L, dx / L)
            offs.append(((a[0] + n[0] * d, a[1] + n[1] * d), (dx, dy), n, d))
        if len(offs) == 1:
            _, _, n, d = offs[0]; add(p[0] + n[0] * d, p[1] + n[1] * d, c); continue
        (q1, d1, n1, o1), (q2, d2, n2, o2) = offs
        x = inter(q1, d1, q2, d2)
        if o1 == o2 and (x is None or math.dist(x, p) > 2.5 * abs(o1) + 0.5):
            # nearly straight (or a hairpin): shift along the averaged normal
            nx, ny = n1[0] + n2[0], n1[1] + n2[1]; L = math.hypot(nx, ny) or 1e-9
            add(p[0] + nx / L * o1, p[1] + ny / L * o1, c)
        elif o1 != o2:
            # the slot changes here (lines join or leave): a short jog under the station
            add(p[0] + n1[0] * o1, p[1] + n1[1] * o1, c); add(p[0] + n2[0] * o2, p[1] + n2[1] * o2, c)
        else:
            add(x[0], x[1], c)
    return out

OFF = {r: offset_route(r) for r in ROUTES}

# Station markers: a dot on one line, a pill across parallel lines, a ring
# where lines cross or meet.
info = {}
for r, codes in ROUTES.items():
    for i, c in enumerate(codes):
        s = info.setdefault(mid(c), {'lines': set(), 'pairs': set(), 'codes': set()})
        s['lines'].add(LINE_OF[r]); s['codes'].add(c)
        s['pairs'].add((mid(codes[i - 1]) if i else None, mid(codes[i + 1]) if i < len(codes) - 1 else None))
pos_by_line = {}
for r, v in OFF.items():
    for x, y, c in v:
        if c: pos_by_line.setdefault(mid(c), {})[LINE_OF[r]] = (x, y)
def marker(m):
    s = info[m]; pts = list(pos_by_line[m].values())
    ring = len(s['codes']) > 1 or (len(set(s['pairs'])) > 1 and len(s['lines']) > 1)
    cx = sum(p[0] for p in pts) / len(pts); cy = sum(p[1] for p in pts) / len(pts)
    if len(s['lines']) == 1 and not ring:
        return {'kind': 'dot', 'x': round(cx, 1), 'y': round(cy, 1), 'r': 5.5}
    spread = max(math.hypot(p[0] - cx, p[1] - cy) for p in pts)
    if ring:
        return {'kind': 'ring', 'x': round(cx, 1), 'y': round(cy, 1), 'r': round(max(10, spread + 6.5), 1)}
    far = max(((a, b) for a in pts for b in pts), key=lambda ab: math.dist(*ab))
    ang = math.degrees(math.atan2(far[1][1] - far[0][1], far[1][0] - far[0][0]))
    return {'kind': 'pill', 'x': round(cx, 1), 'y': round(cy, 1), 'len': round(2 * spread + 12, 1), 'ang': round(ang, 1)}
MK = {m: marker(m) for m in info}
TERMINALS = {mid(c) for codes in ROUTES.values() for c in (codes[0], codes[-1])}

TEMPLATE = """/* The whole Metro system at its real proportions, in map units (150 to the
   km, y down, Metro Center at 0,0). GENERATED by scripts/system-map/build.py;
   edit that, not this.

   Stations sit at their real locations and lines follow the real track
   (WMATA GTFS); lines sharing track are drawn {pitch} units apart. Station ids
   are WMATA platform codes; transfer stations use their first code (MAP_ALIAS
   maps the second one). Labels are placed by the app (src/lib/map-labels.ts). */
import type {{ LineCode }} from './metro-data';

export const VIEW = {view};

/** lat/lon → map units: x = (lon − lon0)·kx, y = −(lat − lat0)·ky. */
export const PROJ = {proj};

/** Second platform code at transfer stations → the map's station id. */
export const MAP_ALIAS: Record<string, string> = {alias};

export interface MapRoute {{
  line: LineCode;
  /** Platform codes in GTFS direction 0 order. */
  stations: string[];
  /** The line's own (offset) track: [x, y, platform code or null between stations]. */
  path: [number, number, string | null][];
}}
/** One per service pattern (Silver has two eastern ends). */
export const ROUTES: MapRoute[] = {routes};

export type Marker =
  | {{ id: string; kind: 'dot' | 'ring'; x: number; y: number; r: number }}
  | {{ id: string; kind: 'pill'; x: number; y: number; len: number; ang: number }};
export const MARKERS: Marker[] = {markers};

/** Station names, for the app's label placement. */
export const NAMES: Record<string, {{ text: string; terminal: boolean }}> = {names};

/** Station coordinates [lat, lon] from WMATA, used to place trains between stations. */
export const LATLON: Record<string, [number, number]> = {lat};
"""

def emit(path):
    J = lambda o: json.dumps(o, ensure_ascii=False, separators=(',', ':'))
    r1 = lambda v: round(v, 1)
    xs = [m['x'] for m in MK.values()]; ys = [m['y'] for m in MK.values()]
    M = 300   # room for end-of-line labels
    x0, y0, x1, y1 = min(xs) - M, min(ys) - M, max(xs) + M, max(ys) + M
    routes = [{'line': LINE_OF[k], 'stations': ROUTES[k], 'path': [[x, y, c] for x, y, c in OFF[k]]} for k in ROUTES]
    markers = []
    for m, k in sorted(MK.items()):
        d = {'id': m, **k}
        markers.append(d)
    names = {m: {'text': NAMES[m], 'terminal': m in TERMINALS} for m in sorted(MK)}
    codes = {c for v in ROUTES.values() for c in v}
    missing = sorted(c for c in codes if c not in LL); assert not missing, missing
    lat = {c: LL[c] for c in sorted(codes | set(ALIAS) | set(ALIAS.values())) if c in LL}
    ts = TEMPLATE.format(pitch=PITCH, view=J({'x': r1(x0), 'y': r1(y0), 'w': r1(x1 - x0), 'h': r1(y1 - y0)}),
                         proj=J({'lat0': LAT0, 'lon0': LON0, 'kx': round(KX, 3), 'ky': round(KY, 3)}),
                         alias=J(ALIAS), routes=J(routes), markers=J(markers), names=J(names), lat=J(lat))
    pad = 1500   # past the view, so zoomed-out and panned edges are still filled
    backdrop = geo.backdrop(lambda lon, la: proj(la, lon), (x0 - pad, y0 - pad, x1 + pad, y1 + pad))
    backdrop.update(
        places=[{'text': t, 'x': r1(proj(la, lo)[0]), 'y': r1(proj(la, lo)[1])} for t, la, lo in PLACES],
        waterNames=[{'text': t, 'x': r1(proj(la, lo)[0]), 'y': r1(proj(la, lo)[1]), 'angle': a} for t, la, lo, a in WATER])
    ts += '''
/** Real geography under the lines (US Census TIGER data) as SVG path data,
    plus place and river names. */
export const BACKDROP: {
  dc: string; water: string; parks: string; roads: string;
  places: { text: string; x: number; y: number }[];
  waterNames: { text: string; x: number; y: number; angle: number }[];
} = ''' + J(backdrop) + ';\n'
    open(path, 'w').write(ts)
    print('wrote', path, len(markers), 'stations')

if __name__ == '__main__':
    emit(os.path.join(HERE, '..', '..', 'src', 'lib', 'system-map.ts'))
