# Downloads the real geography under the map from the US Census Bureau's
# TIGERweb service (public domain) and saves a trimmed copy as geo.json, in
# lat/lon. build.py bends it onto the schematic; it never touches the network,
# so CI can rebuild the map offline. Rerun this only to refresh the data:
#   python3 scripts/system-map/fetch_geo.py
import json, os, urllib.parse, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
TIGER = 'https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb'
BBOX = '-77.75,38.62,-76.62,39.25'   # the whole system plus a margin (lon, lat)

def query(layer, fields, where='1=1'):
    q = urllib.parse.urlencode({
        'geometry': BBOX, 'geometryType': 'esriGeometryEnvelope', 'inSR': 4326,
        'spatialRel': 'esriSpatialRelIntersects', 'outSR': 4326, 'f': 'geojson',
        'maxAllowableOffset': 0.0002, 'returnGeometry': 'true', 'outFields': fields, 'where': where,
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
    # Interstates (the Beltway, I-66, I-95, I-270, I-395...), without HOV/express duplicates.
    roads = [r for f in query('Transportation/MapServer/2', 'NAME,RTTYP')
             if f['properties']['RTTYP'] == 'I'
             and not any(s in f['properties']['NAME'] for s in ('Hov', 'Express'))
             for r in lines(f['geometry'])]
    out = {'source': 'US Census Bureau TIGERweb (public domain)', 'bbox': BBOX,
           'dc': dc, 'water': water, 'parks': parks, 'roads': roads}
    with open(os.path.join(HERE, 'geo.json'), 'w') as fh:
        json.dump(out, fh, separators=(',', ':'))
    print({k: len(v) for k, v in out.items() if isinstance(v, list)})

if __name__ == '__main__':
    main()
