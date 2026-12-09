# Turns the real geography in geo.json (lat/lon) into SVG path data in map
# units: the DC boundary, rivers, parks and highways under the lines.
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

def _d(parts, close):
    s = []
    for p in parts:
        s.append('M' + 'L'.join(f'{round(x)},{round(y)}' for x, y in p) + ('Z' if close else ''))
    return ''.join(s)

def backdrop(f, box):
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
    def lines(ls):
        out = []
        for l in ls:
            run = []
            for p in (f(*q) for q in _densify(l)):
                if inside(p): run.append(p)
                else:
                    if len(run) > 1: out.append(run)
                    run = []
            if len(run) > 1: out.append(run)
        return _d([_simplify(r) for r in out], False)
    return {'dc': polys(geo['dc']), 'water': polys(geo['water']),
            'parks': polys(geo['parks']), 'roads': lines(geo['roads'])}
