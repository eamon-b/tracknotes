"""Cut a demo area's route, waypoints and km marks out of the generated trail JSON.

Run from the repo root of a checkout that has public/data/generated/ built:
  python3 mockups/basemap/extract.py <generated-dir>
"""
import json, sys

GEN = sys.argv[1] if len(sys.argv) > 1 else 'public/data/generated'
AREAS = {  # name: (source, north, south, west, east)
    'overland': ('overland.json', -41.38, -42.27, 145.45, 146.62),
    'tararua': ('te_araroa.json', -40.30, -41.20, 174.85, 175.85),
}

for name, (src, n, s, w, e) in AREAS.items():
    d = json.load(open(f'{GEN}/{src}'))
    inb = lambda p: s <= p['lat'] <= n and w <= p['lon'] <= e
    segs, cur = [], []
    for p in d['track'].get('displayPoints') or d['track']['points']:
        if inb(p):
            cur.append([round(p['lon'], 5), round(p['lat'], 5)])
        elif cur:
            segs.append(cur); cur = []
    if cur:
        segs.append(cur)
    wps = [x for x in d['waypoints'] + (d.get('offTrailWaypoints') or []) if inb(x)]
    pts, km, k = d['track']['points'], [], int(d['track']['points'][0]['dist']) + 1
    for a, b in zip(pts, pts[1:]):
        while a['dist'] <= k <= b['dist']:
            t = (k - a['dist']) / max(1e-9, b['dist'] - a['dist'])
            p = {'lat': a['lat'] + t * (b['lat'] - a['lat']), 'lon': a['lon'] + t * (b['lon'] - a['lon'])}
            if inb(p):
                km.append({'type': 'Feature', 'properties': {'km': k, 'five': k % 5 == 0},
                           'geometry': {'type': 'Point', 'coordinates': [round(p['lon'], 5), round(p['lat'], 5)]}})
            k += 1
    out = {
        'line': {'type': 'Feature', 'properties': {}, 'geometry': {'type': 'MultiLineString', 'coordinates': segs}},
        'waypoints': {'type': 'FeatureCollection', 'features': [
            {'type': 'Feature', 'properties': {'name': x['name'], 'type': x['type']},
             'geometry': {'type': 'Point', 'coordinates': [x['lon'], x['lat']]}} for x in wps]},
        'km': {'type': 'FeatureCollection', 'features': km},
    }
    json.dump(out, open(f'mockups/basemap/data/{name}.json', 'w'))
    print(name, len(segs), 'segments', len(wps), 'waypoints', len(km), 'km marks')
