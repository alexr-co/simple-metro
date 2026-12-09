# Downloads the real geography under the map from the US Census Bureau's
# TIGERweb service (public domain) and saves trimmed copies in lat/lon:
#   geo.json      the DC line, water, parks, main roads, and place names
#   streets.json  local streets within STREET_KM of a station
# build.py turns them into map data; it never touches the network, so CI can
# rebuild the map offline. Rerun this only to refresh the data:
#   python3 scripts/system-map/fetch_geo.py
import json, math, os, urllib.parse, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
TIGER = 'https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb'
BBOX = '-77.75,38.62,-76.62,39.25'   # the whole system plus a margin (lon, lat)

STREET_KM = 3.0                      # local streets are kept this close to a station

def query(layer, fields, where='1=1', bbox=BBOX, offset=0.0002, geometry=True):
    q = urllib.parse.urlencode({
        'geometry': bbox, 'geometryType': 'esriGeometryEnvelope', 'inSR': 4326,
        'spatialRel': 'esriSpatialRelIntersects', 'outSR': 4326, 'f': 'geojson',
        'maxAllowableOffset': offset, 'returnGeometry': 'true' if geometry else 'false',
        'outFields': fields, 'where': where,
    })
    with urllib.request.urlopen(f'{TIGER}/{layer}/query?{q}', timeout=60) as r:
        d = json.load(r)
    if 'error' in d or d.get('exceededTransferLimit'):
        raise SystemExit(f'{layer}: {d.get("error") or "too many features"}')
    return d['features']

def lines(g):
    """Every ring or line of a (Multi)Polygon / (Multi)LineString, rounded."""
    t, c = g['type'], g['coordinates']
    parts = {'Polygon': c, 'MultiPolygon': [r for p in c for r in p],
             'LineString': [c], 'MultiLineString': c}[t]
    return [[[round(x, 5), round(y, 5)] for x, y, *_ in part] for part in parts]

def main():
    states = query('State_County/MapServer/0', 'STUSAB')
    dc = [r for f in states if f['properties']['STUSAB'] == 'DC' for r in lines(f['geometry'])]
    # Rivers, lakes and bays big enough to see (m² of water).
    water = [r for f in query('Hydro/MapServer/1', 'NAME,AREAWATER', 'AREAWATER>150000')
             for r in lines(f['geometry'])]
    # National Park Service land: the big parks, plus the Mall.
    parks = [r for f in query('Special_Land_Use_Areas/MapServer/0', 'NAME,AREALAND')
             if (f['properties']['AREALAND'] or 0) > 250000 or f['properties']['NAME'] == 'National Mall'
             for r in lines(f['geometry'])]
    # Freeways (interstates, parkways), without HOV/express duplicates.
    skip = lambda f: any(s in (f['properties']['NAME'] or '') for s in ('Hov', 'HOV', 'Express', 'Ramp'))
    roads = [r for f in query('Transportation/MapServer/2', 'NAME,RTTYP', offset=0.0001)
             if not skip(f) for r in lines(f['geometry'])]
    # Major roads: US and state routes, and the main avenues.
    major = [r for f in query('Transportation/MapServer/6', 'NAME,MTFCC', offset=0.0001)
             if not skip(f) for r in lines(f['geometry'])]
    # Cities, towns and named communities (Census places), with a point to label.
    places = []
    for layer in ('Places_CouSub_ConCity_SubMCD/MapServer/18', 'Places_CouSub_ConCity_SubMCD/MapServer/19'):
        for f in query(layer, 'BASENAME,AREALAND,INTPTLAT,INTPTLON', geometry=False):
            p = f['properties']
            places.append([p['BASENAME'], round(float(p['INTPTLAT']), 5), round(float(p['INTPTLON']), 5),
                           int(p['AREALAND'] or 0)])
    places.sort(key=lambda p: -p[3])
    out = {'source': 'US Census Bureau TIGERweb (public domain)', 'bbox': BBOX,
           'dc': dc, 'water': water, 'parks': parks, 'roads': roads, 'major': major, 'places': places}
    with open(os.path.join(HERE, 'geo.json'), 'w') as fh:
        json.dump(out, fh, separators=(',', ':'))
    print({k: len(v) for k, v in out.items() if isinstance(v, list)})
    streets()

def streets():
    """Local streets near stations, fetched in chunks of the map area."""
    st = list(json.load(open(os.path.join(HERE, 'latlon.json'))).values())
    def near(lat, lon):
        kx = 111.32 * math.cos(math.radians(lat))
        return any(math.hypot((lon - b) * kx, (lat - a) * 110.57) < STREET_KM for a, b in st)
    w, s_, e, n = map(float, BBOX.split(','))
    out = []; step = 0.1
    lon = w
    while lon < e:
        lat = s_
        while lat < n:
            # Skip chunks with no station anywhere near.
            if any(lat - 0.05 < a < lat + step + 0.05 and lon - 0.06 < b < lon + step + 0.06 for a, b in st):
                box = f'{lon},{lat},{min(lon + step, e)},{min(lat + step, n)}'
                for f in query('Transportation/MapServer/8', 'MTFCC', bbox=box, offset=0.00003):
                    for l in lines(f['geometry']):
                        m = l[len(l) // 2]
                        if near(m[1], m[0]) and w <= m[0] < e and s_ <= m[1] < n:
                            out.append(l)
            lat += step
        lon += step
    # Features crossing a chunk edge come back twice.
    uniq = list({json.dumps(l): l for l in out}.values())
    with open(os.path.join(HERE, 'streets.json'), 'w') as fh:
        json.dump({'source': 'US Census Bureau TIGERweb (public domain)', 'km': STREET_KM, 'streets': uniq},
                  fh, separators=(',', ':'))
    print('streets', len(uniq))

if __name__ == '__main__':
    main()
