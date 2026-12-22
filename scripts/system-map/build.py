# Builds src/lib/system-map.ts: the whole Metro network at its real
# proportions, in Web Mercator (the projection of web map tiles, so it lines
# up with the basemap). Stations sit at their real locations (latlon.json)
# and lines follow the real track (tracks.json). The app draws lines that
# share track side by side, and places station labels, at each zoom level.
#   python3 scripts/system-map/build.py
import json, math, os, sys
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from model import *   # noqa: E402,F403
import geo            # noqa: E402

LAT0, LON0 = 38.8983, -77.0281   # Metro Center is (0, 0)
R = 6378137                      # Web Mercator sphere radius, metres
SCALE = 0.15 * math.cos(math.radians(LAT0))   # map units per Mercator metre: 150 to the km here
def merc_y(lat): return math.log(math.tan(math.pi / 4 + math.radians(lat) / 2))
def proj(lat, lon):
    return (R * math.radians(lon - LON0) * SCALE, -R * (merc_y(lat) - merc_y(LAT0)) * SCALE)

LL = json.load(open(os.path.join(HERE, 'latlon.json')))
TRACKS = json.load(open(os.path.join(HERE, 'tracks.json')))['tracks']
def despike(pts, max_turn=120):
    """Drops points where the track doubles back on itself (WMATA's shapes
    sometimes go there-and-back for a few metres), which would draw spurs."""
    pts = [p for i, p in enumerate(pts) if i == 0 or math.dist(p, pts[i - 1]) > 0.05]
    changed = True
    while changed and len(pts) > 2:
        changed = False
        for i in range(1, len(pts) - 1):
            a, b, c = pts[i - 1], pts[i], pts[i + 1]
            h1 = math.atan2(b[1] - a[1], b[0] - a[0]); h2 = math.atan2(c[1] - b[1], c[0] - b[0])
            turn = abs((math.degrees(h2 - h1) + 180) % 360 - 180)
            if turn > max_turn:
                del pts[i]; changed = True; break
    return pts
RAW = {k: despike([proj(*p) for p in v]) for k, v in TRACKS.items()}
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

def centreline(r):
    """The route's points ([x, y, station code or None]) and, for each piece
    between two points, its slot on shared track (0 alone; −0.5/0.5 for two
    lines; −1/0/1 for three), which the app turns into a sideways offset."""
    codes = ROUTES[r]; line = LINE_OF[r]
    path = []; slots = []
    for i, c in enumerate(codes):
        x, y = P[mid(c)]; path.append([round(x, 1), round(y, 1), c])
        if i < len(codes) - 1:
            slot = seg_offset(line, c, codes[i + 1]) / PITCH
            for qx, qy in track(mid(c), mid(codes[i + 1])):
                slots.append(slot); path.append([round(qx, 1), round(qy, 1), None])
            slots.append(slot)
    return path, slots

LINES = {r: centreline(r) for r in ROUTES}

# Where lines part, their tracks run together for a while before they split.
# There the lines stay side by side in the slots given here, then ease back to
# their own once the tracks are apart. Each parting: the station, then two
# branches of {route: slot}, each with a station further along it. The slots
# carry on from the shared track, so nothing crosses, except west of East Falls
# Church: Silver runs on Orange's south side but leaves to the north, so it
# crosses over where it turns off. A pair of slots is a gradual move from one to
# the other: there Orange moves onto its own track, to meet West Falls Church's
# marker, and Silver passes beside it.
PARTINGS = [
    ('K05', ('K06', {'OR': (-0.5, 0)}), ('N01', {'SV_G': (0.5, 1), 'SV_D': (0.5, 1)})),
    ('C05', ('K01', {'OR': -1, 'SV_G': 0, 'SV_D': 0}), ('C06', {'BL': 1})),
    ('C07', ('F03', {'YL': 0.5}), ('C06', {'BL': -0.5})),
    ('C13', ('C14', {'YL': 0.5}), ('J02', {'BL': -0.5})),
    ('D03', ('F04', {'GR': 0.5}), ('C07', {'YL': -0.5})),
    ('D08', ('D09', {'OR': -1, 'SV_D': 0}), ('G01', {'BL': 1, 'SV_G': 0})),
]
APART = 15      # tracks this far apart (100 m) no longer need separate slots
EASE = 45       # and the lines take this long to ease back
MOVE = 200      # length of a gradual move between two slots
STEP = 5        # spacing of the points added for it

def smooth(t):
    t = min(1, max(0, t)); return t * t * (3 - 2 * t)

def outward(r, st, to):
    """Route r from station st towards `to`: its points, slots, and whether that's backwards."""
    path, slots = LINES[r]; ids = [c and mid(c) for *_, c in path]
    i, back = ids.index(mid(st)), ids.index(mid(to)) < ids.index(mid(st))
    return (path[:i + 1][::-1], slots[:i][::-1], back) if back else (path[i:], slots[i:], back)

def part(st, one, other):
    ref, _, _ = outward(next(iter(one[1])), st, one[0]); ref = [p[:2] for p in ref]
    def gap(q):
        w = nearest(ref, q)[1]; return math.dist(q, w), w
    # How far along the other branch the tracks are still close.
    pts, _, _ = outward(next(iter(other[1])), st, other[0]); shared = 0
    for a, b in zip(pts, pts[1:]):
        n = max(1, math.ceil(math.dist(a[:2], b[:2]) / STEP)); near = True
        for k in range(1, n + 1):
            q = [a[t] + (b[t] - a[t]) * k / n for t in (0, 1)]
            near = gap(q)[0] < APART
            if not near: break
            shared += math.dist(a[:2], b[:2]) / n
        if not near: break
    new = {}
    for branch, (to, want) in enumerate((one, other)):
        for r, slot in want.items():
            pts, slots, back = outward(r, st, to)
            out, outs, s = [pts[0]], [], 0
            for i, (a, b) in enumerate(zip(pts, pts[1:])):
                L = math.dist(a[:2], b[:2])
                n = max(1, math.ceil(L / STEP)) if s < shared + EASE else 1
                for k in range(1, n + 1):
                    q = [a[t] + (b[t] - a[t]) * k / n for t in (0, 1)]
                    if branch and not b[2] and s + L * k / n <= shared:
                        # The same track, surveyed twice: use one centre line for both.
                        d, w = gap(q); f = min(1, max(0, (8 - d) / 6))
                        q = [q[t] + (w[t] - q[t]) * f for t in (0, 1)]
                    along = s + L * (k - 0.5) / n
                    t = smooth((along - shared) / EASE)
                    s0, s1 = slot if isinstance(slot, tuple) else (slot, slot)
                    here = s0 + (s1 - s0) * smooth(along / MOVE)
                    out.append([*q, b[2] if k == n else None])
                    outs.append(here + (slots[i] - here) * t)
                s += L
            # Drop the added points that turned out not to matter.
            keep, keeps, i = [out[0]], [], 0
            while i < len(outs):
                j = i + 1
                while j < len(outs) and outs[j] == outs[i] and not out[j][2]: j += 1
                run = geo._simplify([tuple(p[:2]) for p in out[i:j + 1]], 0.2)
                keep += [[*p, None] for p in run[1:-1]] + [out[j]]; keeps += [outs[i]] * (len(run) - 1)
                i = j
            keep = [[round(x, 1), round(y, 1), c] for x, y, c in keep]; keeps = [round(v, 3) for v in keeps]
            path, own = LINES[r]; at = [c and mid(c) for *_, c in path].index(mid(st))
            new[r] = (keep[::-1] + path[at + 1:], keeps[::-1] + own[at:]) if back else (path[:at] + keep, own[:at] + keeps)
    LINES.update(new)
for p_ in PARTINGS: part(*p_)

# Station markers: a dot on one line, a pill across parallel lines, a ring
# where lines cross or meet. spread = how many line-widths the pill or ring
# must span (the app sizes them in screen pixels); ang = the pill's direction.
info = {}
for r, codes in ROUTES.items():
    for i, c in enumerate(codes):
        s_ = info.setdefault(mid(c), {'lines': set(), 'pairs': set(), 'codes': set(), 'slots': set(), 'dirs': []})
        s_['lines'].add(LINE_OF[r]); s_['codes'].add(c)
        s_['pairs'].add((mid(codes[i - 1]) if i else None, mid(codes[i + 1]) if i < len(codes) - 1 else None))
for r, (path, slots) in LINES.items():
    for i, (x, y, c) in enumerate(path):
        if not c: continue
        s_ = info[mid(c)]
        for j in (i - 1, i):
            if 0 <= j < len(slots): s_['slots'].add(slots[j])
        a_, b_ = path[max(i - 1, 0)], path[min(i + 1, len(path) - 1)]
        s_['dirs'].append(math.atan2(b_[1] - a_[1], b_[0] - a_[0]))
def marker(m):
    s_ = info[m]; x, y = P[m]
    ring = len(s_['codes']) > 1 or (len(set(s_['pairs'])) > 1 and len(s_['lines']) > 1)
    spread = max(s_['slots']) - min(s_['slots'])
    base = {'id': m, 'x': round(x, 1), 'y': round(y, 1)}
    if ring: return {**base, 'kind': 'ring', 'spread': spread}
    if spread == 0: return {**base, 'kind': 'dot'}
    d = s_['dirs'][0]
    return {**base, 'kind': 'pill', 'spread': spread, 'ang': round(math.degrees(d) + 90, 1)}
MK = {m: marker(m) for m in info}
TERMINALS = {mid(c) for codes in ROUTES.values() for c in (codes[0], codes[-1])}

TEMPLATE = """/* The whole Metro system at its real proportions, in map units: Web
   Mercator (like web map tiles), scaled to 150 units to the km downtown, y
   down, Metro Center at 0,0. GENERATED by scripts/system-map/build.py; edit
   that, not this.

   Stations sit at their real locations and lines follow the real track
   (WMATA GTFS). Lines sharing track are offset sideways by the app, which
   also sizes markers and places labels (src/lib/map-geometry.ts,
   src/lib/map-labels.ts). Station ids are WMATA platform codes; transfer
   stations use their first code (MAP_ALIAS maps the second one). */
import type {{ LineCode }} from './metro-data';

/** The stations' extent, with a small margin. */
export const VIEW = {view};

/** lat/lon → map units: x = r·(lon − lon0)·scale, y = −r·(mercY(lat) − mercY(lat0))·scale,
    with angles in radians and mercY(φ) = ln tan(π/4 + φ/2). */
export const PROJ = {proj};

/** Second platform code at transfer stations → the map's station id. */
export const MAP_ALIAS: Record<string, string> = {alias};

export interface MapRoute {{
  line: LineCode;
  /** Platform codes in GTFS direction 0 order. */
  stations: string[];
  /** The track's centre line: [x, y, platform code or null between stations]. */
  path: [number, number, string | null][];
  /** For each piece of path, this line's slot on shared track (0 alone, ±0.5 for two, −1/0/1 for three).
      Where lines part it eases from one to the other. */
  slots: number[];
}}
/** One per service pattern (Silver has two eastern ends). */
export const ROUTES: MapRoute[] = {routes};

/** Station markers. spread: line slots a pill or ring spans; ang: a pill's direction, degrees. */
export type Marker =
  | {{ id: string; kind: 'dot'; x: number; y: number }}
  | {{ id: string; kind: 'ring'; x: number; y: number; spread: number }}
  | {{ id: string; kind: 'pill'; x: number; y: number; spread: number; ang: number }};
export const MARKERS: Marker[] = {markers};

/** Station names, for the app's label placement. */
export const NAMES: Record<string, {{ text: string; terminal: boolean }}> = {names};

/** Station coordinates [lat, lon] from WMATA. */
export const LATLON: Record<string, [number, number]> = {lat};
"""

STREET_CELL = 450   # 3 km

def emit(path):
    J = lambda o: json.dumps(o, ensure_ascii=False, separators=(',', ':'))
    r1 = lambda v: round(v, 1)
    xs = [m['x'] for m in MK.values()]; ys = [m['y'] for m in MK.values()]
    M = 150
    x0, y0, x1, y1 = min(xs) - M, min(ys) - M, max(xs) + M, max(ys) + M
    routes = [{'line': LINE_OF[k], 'stations': ROUTES[k], 'path': LINES[k][0], 'slots': LINES[k][1]} for k in ROUTES]
    markers = [MK[m] for m in sorted(MK)]
    names = {m: {'text': NAMES[m], 'terminal': m in TERMINALS} for m in sorted(MK)}
    codes = {c for v in ROUTES.values() for c in v}
    missing = sorted(c for c in codes if c not in LL); assert not missing, missing
    lat = {c: LL[c] for c in sorted(codes | set(ALIAS) | set(ALIAS.values())) if c in LL}
    ts = TEMPLATE.format(view=J({'x': r1(x0), 'y': r1(y0), 'w': r1(x1 - x0), 'h': r1(y1 - y0)}),
                         proj=J({'lat0': LAT0, 'lon0': LON0, 'r': R, 'scale': SCALE}),
                         alias=J(ALIAS), routes=J(routes), markers=J(markers), names=J(names), lat=J(lat))
    pad = 1500   # past the view, so zoomed-out and panned edges are still filled
    f = lambda lon, la: proj(la, lon)
    backdrop, places = geo.backdrop(f, (x0 - pad, y0 - pad, x1 + pad, y1 + pad), [(m['x'], m['y']) for m in markers])
    open(path, 'w').write(ts)
    # The area map is big, so it's its own module: the app loads it only
    # when the desktop map opens.
    bd = '''// Generated by scripts/system-map/build.py from US Census TIGER data
// (public domain). Do not edit.

/** The map of the area under the lines, as SVG path data: the DC line,
    water, parks, freeways and major roads. */
export const BACKDROP: { dc: string; water: string; parks: string; roads: string; major: string } = ''' + J(backdrop) + ''';

/** Cities, towns and communities to name, biggest first. */
export const PLACES: { text: string; x: number; y: number }[] = ''' + J(places) + ''';

/** Local streets come in squares of this many map units (src/lib/streets/i_j.json). */
export const STREET_CELL = ''' + str(STREET_CELL) + ';\n'
    open(os.path.join(os.path.dirname(path), 'system-backdrop.ts'), 'w').write(bd)
    sdir = os.path.join(os.path.dirname(path), 'streets')
    os.makedirs(sdir, exist_ok=True)
    cells = geo.streets(f, STREET_CELL)
    for old in os.listdir(sdir):
        if old.endswith('.json') and old[:-5] not in cells: os.remove(os.path.join(sdir, old))
    for k, d in cells.items():
        open(os.path.join(sdir, k + '.json'), 'w').write(J({'d': d}) + '\n')
    print('wrote', path, len(markers), 'stations', len(places), 'places', len(cells), 'street squares')

if __name__ == '__main__':
    emit(os.path.join(HERE, '..', '..', 'src', 'lib', 'system-map.ts'))
