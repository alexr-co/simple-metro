# Bends real geography (geo.json, lat/lon) onto the schematic, so the DC
# boundary, rivers, parks and highways sit in the right place relative to the
# stations even though the schematic isn't to scale.
#
# The warp is a thin-plate spline fitted through every station: each station's
# real location maps to (almost exactly) its spot on the schematic, and the
# land in between stretches smoothly. Long straight edges are cut into short
# pieces first so they bend with it.
import json, math, os

HERE = os.path.dirname(os.path.abspath(__file__))
LAT0, LON0 = 38.9, -77.03
SMOOTH = 0.05     # TPS regularisation: 0 = pass exactly through every station
STEP = 0.002      # densify edges to this many degrees before warping
TOLERANCE = 1.2   # simplify warped shapes to within this many map units

def _proj(lon, lat):   # km east / south of downtown
    return ((lon - LON0) * 111.32 * math.cos(math.radians(LAT0)), -(lat - LAT0) * 110.57)

def _u(r2):
    return 0.0 if r2 == 0 else r2 * math.log(r2) / 2   # r² log r

def _solve(a, b):
    n = len(a); m = [row[:] + [b[i]] for i, row in enumerate(a)]
    for i in range(n):
        p = max(range(i, n), key=lambda r: abs(m[r][i])); m[i], m[p] = m[p], m[i]
        for r in range(n):
            if r != i and m[r][i]:
                f = m[r][i] / m[i][i]; m[r] = [x - f * y for x, y in zip(m[r], m[i])]
    return [m[i][n] / m[i][i] for i in range(n)]

def warp_fn(pairs):
    """pairs: [((lon, lat), (x, y))] → function (lon, lat) → (x, y)."""
    pts = [_proj(*ll) for ll, _ in pairs]; n = len(pts)
    a = [[0.0] * (n + 3) for _ in range(n + 3)]
    for i, (xi, yi) in enumerate(pts):
        for j, (xj, yj) in enumerate(pts):
            a[i][j] = _u((xi - xj) ** 2 + (yi - yj) ** 2) + (SMOOTH if i == j else 0)
        a[i][n] = a[n][i] = 1; a[i][n + 1] = a[n + 1][i] = xi; a[i][n + 2] = a[n + 2][i] = yi
    wx = _solve(a, [q[0] for _, q in pairs] + [0, 0, 0])
    wy = _solve(a, [q[1] for _, q in pairs] + [0, 0, 0])
    def f(lon, lat):
        x, y = _proj(lon, lat)
        ux = wx[n] + wx[n + 1] * x + wx[n + 2] * y; uy = wy[n] + wy[n + 1] * x + wy[n + 2] * y
        for i, (px, py) in enumerate(pts):
            u = _u((x - px) ** 2 + (y - py) ** 2); ux += wx[i] * u; uy += wy[i] * u
        return ux, uy
    return f

def _densify(line):
    out = []
    for (x0, y0), (x1, y1) in zip(line, line[1:]):
        k = max(1, int(math.hypot(x1 - x0, y1 - y0) / STEP))
        out += [(x0 + (x1 - x0) * i / k, y0 + (y1 - y0) * i / k) for i in range(k)]
    return out + [tuple(line[-1])]

def _simplify(pts):   # Douglas–Peucker, iterative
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
        if best > TOLERANCE:
            keep[bi] = True; stack += [(i, bi), (bi, j)]
    return [p for p, k in zip(pts, keep) if k]

def _d(parts, close):
    s = []
    for p in parts:
        s.append('M' + 'L'.join(f'{round(x)},{round(y)}' for x, y in p) + ('Z' if close else ''))
    return ''.join(s)

def backdrop(pairs, box):
    """SVG path data for each layer, in map units. box = (x0, y0, x1, y1):
    polygons are clamped to it (same fill inside it) and lines cut at it."""
    geo = json.load(open(os.path.join(HERE, 'geo.json')))
    f = warp_fn(pairs); x0, y0, x1, y1 = box
    inside = lambda p: x0 <= p[0] <= x1 and y0 <= p[1] <= y1
    def area(ring):
        pts = _simplify([f(*p) for p in _densify(ring)])
        if not any(inside(p) for p in pts): return None
        pts = [(min(max(x, x0), x1), min(max(y, y0), y1)) for x, y in pts]
        pts = _simplify(pts)
        a = sum(px * qy - qx * py for (px, py), (qx, qy) in zip(pts, pts[1:] + pts[:1])) / 2
        return pts if len(pts) > 2 and abs(a) > 20 else None   # drop specks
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
