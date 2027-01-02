#!/usr/bin/env python3
"""What is in a set of point clouds, before building from them.

    python3 scripts/lidar/cloud_info.py --epsg 7856 tile.laz... > files.txt

Prints one argument for bush_map.py a line ("path", or "path@28356" for a file in
the other Australian datum), and on stderr each survey's files, points per square
metre and datum. Fails on a file in another zone, or that does not state its
datum (Tasmania's do not) unless `--undeclared 28355` says what those are in.
"""
import argparse
import collections
import re
import sys

import laspy

GDA = {"GDA94": 28300, "GDA2020": 7800}
MGA = {base + zone for base in GDA.values() for zone in range(46, 60)}


USER_DEFINED = 32767
GEODETIC = {4283: "GDA94", 7844: "GDA2020"}


def epsg(header):
    """The EPSG code of the file's projection, and what the file says of it.

    From its GeoTIFF key; where that says "user-defined" (the ACT's), from its
    datum and zone keys; else from an MGA name in its WKT or GeoTIFF citations.
    """
    keys = {k.id: k.value_offset for v in header.vlrs for k in getattr(v, "geo_keys", [])}
    text = " ".join(
        v.string if hasattr(v, "string") else " ".join(v.strings)
        for v in header.vlrs
        if hasattr(v, "string") or hasattr(v, "strings")
    )
    said = f"keys {keys}, text {text!r}"
    code = keys.get(3072)  # ProjectedCSTypeGeoKey
    if code and code != USER_DEFINED:
        return code, said
    datum = GEODETIC.get(keys.get(2048))  # GeographicTypeGeoKey
    zone = keys.get(3074, 0) - 16000  # ProjectionGeoKey: 160zz is UTM zone zz north, 161zz south
    if datum and 146 <= zone <= 159:
        return GDA[datum] + zone - 100, said
    found = {(d.upper(), int(z)) for d, z in re.findall(r"(GDA94|GDA2020)[\W_]+MGA[\W_]*(?:zone[\W_]*)?(\d\d)\b", text, re.I)}
    if len(found) == 1:
        ((datum, zone),) = found
        return GDA[datum] + zone, said
    return None, said


p = argparse.ArgumentParser()
p.add_argument("--epsg", type=int, required=True)
p.add_argument("--undeclared", type=int)
p.add_argument("laz", nargs="+")
o = p.parse_args()
surveys = collections.defaultdict(lambda: [0, 0, 0.0])
bad = False
for path in sorted(o.laz):
    with laspy.open(path) as f:
        h = f.header
    code, said = epsg(h)
    code = code or o.undeclared
    if code != o.epsg and not (code in MGA and o.epsg in MGA and code % 100 == o.epsg % 100):
        print(f"{path}: {code or 'unknown projection'}, not {o.epsg}; {said}", file=sys.stderr)
        bad = True
    s = surveys[(path.rsplit("/", 1)[-1].split("-")[0], code)]
    s[0] += 1
    s[1] += h.point_count
    s[2] += (h.maxs[0] - h.mins[0]) * (h.maxs[1] - h.mins[1])
    print(path if code == o.epsg else f"{path}@{code}")
for (name, code), (n, points, area) in sorted(surveys.items(), key=str):
    print(f"{name}: {n} files, {points / area:.1f} points/m2, EPSG:{code}", file=sys.stderr)
sys.exit(bad)
