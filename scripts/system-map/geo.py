# Turns the real geography in geo.json and streets.json (lat/lon) into SVG
# path data in map units: the DC boundary, rivers, parks, roads and streets
# under the lines, and the places to name.
import json, math, os

HERE = os.path.dirname(os.path.abspath(__file__))
TOLERANCE = 5.0   # simplify shapes to within this many map units

def _densify(line):
    return [tuple(p) for p in line]

def _simplify(pts, tol=TOLERANCE):   # Douglas–Peucker, iterative
    if len(pts) < 3: return pts
    keep = [False] * len(pts); keep[0] = keep[-1] = True; stack = [(0, len(pts) - 1)]
    while stack:
        i, j = stack.pop(); (ax, ay), (bx, by) = pts[i], pts[j]
        dx, dy = bx - ax, by - ay; L = math.hypot(dx, dy)
        best, bi = 0, -1
        for k in range(i + 1, j):   # distance to the chord (to its end, for a closed ring)
            px, py = pts[k][0] - ax, pts[k][1] - ay
            d = abs(px * dy - py * dx) / L if L else math.hypot(px, py)
            if d > best: best, bi = d, k
        if best > tol:
            keep[bi] = True; stack += [(i, bi), (bi, j)]
    return [p for p, k in zip(pts, keep) if k]

def _num(v, dp):
    return str(round(v)) if dp == 0 else f'{v:.{dp}f}'.rstrip('0').rstrip('.')

def _d(parts, close, dp=0):
    s = []
    for p in parts:
        s.append('M' + 'L'.join(f'{_num(x, dp)},{_num(y, dp)}' for x, y in p) + ('Z' if close else ''))
    return ''.join(s)

PLACE_KM = 6.0   # only places this close to a station are named

def backdrop(f, box, stations=()):
    """SVG path data for each layer, in map units. f: (lon, lat) → (x, y).
    box = (x0, y0, x1, y1): polygons are clamped to it (same fill inside it)
    and lines cut at it."""
    geo = json.load(open(os.path.join(HERE, 'geo.json')))
    x0, y0, x1, y1 = box
    inside = lambda p: x0 <= p[0] <= x1 and y0 <= p[1] <= y1
    def area(ring):
        pts = _simplify([f(*p) for p in _densify(ring)])
        if not any(inside(p) for p in pts): return None
        pts = [(min(max(x, x0), x1), min(max(y, y0), y1)) for x, y in pts]
        pts = _simplify(pts)
        a = sum(px * qy - qx * py for (px, py), (qx, qy) in zip(pts, pts[1:] + pts[:1])) / 2
        return pts if len(pts) > 2 and abs(a) > 150 else None   # drop specks
    def polys(rings):
        return _d([p for p in (area(r) for r in rings) if p], True)
    def lines(ls, tol=TOLERANCE, dp=0):
        out = []
        for l in ls:
            run = []
            for p in (f(*q) for q in _densify(l)):
                if inside(p): run.append(p)
                else:
                    if len(run) > 1: out.append(run)
                    run = []
            if len(run) > 1: out.append(run)
        return _d([_simplify(r, tol) for r in out], False, dp)
    places = []; seen = set()
    for name, lat, lon, _land in geo['places']:
        x, y = f(lon, lat)
        near = any(math.dist((x, y), s) < PLACE_KM * 150 for s in stations)
        if inside((x, y)) and near and name not in seen:
            seen.add(name); places.append({'text': name, 'x': round(x), 'y': round(y)})
    return {'dc': polys(geo['dc']), 'water': polys(geo['water']), 'parks': polys(geo['parks']),
            'roads': lines(geo['roads'], 1.0, 1), 'major': lines(geo['major'], 1.0, 1)}, places

def streets(f, cell):
    """Local streets as SVG path data per square of `cell` map units, keyed
    'i_j' (the square from i*cell, j*cell)."""
    data = json.load(open(os.path.join(HERE, 'streets.json')))['streets']
    cells = {}
    for l in data:
        pts = _simplify([f(*p) for p in l], 0.5)
        mx, my = pts[len(pts) // 2]
        cells.setdefault(f'{math.floor(mx / cell)}_{math.floor(my / cell)}', []).append(pts)
    return {k: _d(v, False, 1) for k, v in sorted(cells.items())}
