# Downloads WMATA's static rail GTFS and saves the track between each pair of
# neighbouring stations as tracks.json (lat/lon), for build.py; each runs from
# the track point nearest one station to the point nearest the other. Needs a WMATA
# API key in WMATA_KEY (or in .dev.vars). Rerun only to refresh the geometry:
#   python3 scripts/system-map/fetch_tracks.py
import csv, io, json, math, os, sys, urllib.request, zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from model import ROUTES, LINE_OF, mid   # noqa: E402

URL = 'https://api.wmata.com/gtfs/rail-gtfs-static.zip'
NEAR_KM = 0.3       # a shape "passes" a station if it comes this close
GTFS_ROUTE = {'RD': 'RED', 'OR': 'ORANGE', 'SV': 'SILVER', 'BL': 'BLUE', 'YL': 'YELLOW', 'GR': 'GREEN'}

def key():
    k = os.environ.get('WMATA_KEY')
    if not k:
        try:
            for line in open(os.path.join(HERE, '..', '..', '.dev.vars')):
                if line.startswith('WMATA_KEY='):
                    k = line.split('=', 1)[1].strip().strip('"\'')
        except FileNotFoundError:
            pass
    if not k: raise SystemExit('Set WMATA_KEY (or add it to .dev.vars).')
    return k

def km(a, b):
    return math.hypot((a[1] - b[1]) * 111.32 * math.cos(math.radians(a[0])), (a[0] - b[0]) * 110.57)

def main():
    req = urllib.request.Request(URL, headers={'api_key': key()})
    with urllib.request.urlopen(req, timeout=120) as r:
        z = zipfile.ZipFile(io.BytesIO(r.read()))
    rows = csv.DictReader(io.TextIOWrapper(z.open('shapes.txt'), 'utf-8-sig'))
    pts = {}
    for s in rows:
        pts.setdefault(s['shape_id'], []).append((int(s['shape_pt_sequence']), float(s['shape_pt_lat']), float(s['shape_pt_lon'])))
    route_of = {t['shape_id']: t['route_id'] for t in csv.DictReader(io.TextIOWrapper(z.open('trips.txt'), 'utf-8-sig'))}
    shapes = {}   # GTFS route id → its shapes, longest first
    for sid, v in pts.items():
        if sid in route_of: shapes.setdefault(route_of[sid], []).append([(la, lo) for _, la, lo in sorted(v)])
    for v in shapes.values(): v.sort(key=len, reverse=True)
    ll = json.load(open(os.path.join(HERE, 'latlon.json')))
    out = {}
    for r, codes in ROUTES.items():
        for a, b in zip(codes, codes[1:]):
            k = f'{mid(a)}|{mid(b)}'
            if k in out or f'{mid(b)}|{mid(a)}' in out: continue
            pa, pb = ll[a], ll[b]
            cands = []   # (length, stretch) for every shape that serves both stations
            for sh in shapes[GTFS_ROUTE[LINE_OF[r]]]:   # only this line's own track
                ia = min(range(len(sh)), key=lambda i: km(sh[i], pa))
                ib = min(range(len(sh)), key=lambda i: km(sh[i], pb))
                if km(sh[ia], pa) < NEAR_KM and km(sh[ib], pb) < NEAR_KM and ia != ib:
                    seg = sh[ia:ib + 1] if ia < ib else sh[ib:ia + 1][::-1]
                    cands.append((sum(km(p, q) for p, q in zip(seg, seg[1:])), seg))
            if not cands: raise SystemExit(f'no track found for {k}')
            # Not a detour (some patterns loop through other stations), and of
            # those the most detailed: a few patterns are coarse, nearly straight.
            shortest = min(c[0] for c in cands)
            if shortest > 1.6 * km(pa, pb) + 0.4: raise SystemExit(f'track for {k} looks like a detour')
            seg = max((c for c in cands if c[0] <= shortest * 1.15 + 0.05), key=lambda c: len(c[1]))[1]
            out[k] = [[round(la, 5), round(lo, 5)] for la, lo in seg]
    json.dump({'source': 'WMATA rail GTFS (shapes.txt)', 'tracks': out},
              open(os.path.join(HERE, 'tracks.json'), 'w'), separators=(',', ':'))
    print(len(out), 'station pairs,', sum(len(v) for v in out.values()), 'points')

if __name__ == '__main__':
    main()
