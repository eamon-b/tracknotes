#!/usr/bin/env python3
"""LiDAR point clouds -> the bush map's layers: vegetation thickness, cliffs, boulders.

    python3 scripts/lidar/bush_map.py --out DIR --epsg 2193 tile1.laz tile2.laz ...

Writes GeoJSON (WGS84) to DIR: vegetation.geojson (polygons, `c` 0..5, 5 drawn as 4),
cliffs.geojson (polygons, `h` = drop in metres), boulders.geojson (points, `h`)
and contours.geojson (lines, `elevation`). Needs numpy, scipy, laspy[lazrs] and GDAL's command
line tools. See docs/architecture/build-scripts.md for how to read the output.

Works in sections of SECTION metres, and draws in blocks of BLOCK metres from
grids kept on disk, so a trail of any length fits in memory: about 100 bytes a
point of one section, and 22 for each point kept ready for the next.
`--route trail.json --within 500` keeps to a strip along a trail.
"""
import argparse
import json
import os
import shutil
import subprocess
from collections import OrderedDict
from pathlib import Path

import laspy
import numpy as np
from scipy import ndimage as ndi

SECTION = 1000  # metres
MARGIN = 80  # metres read round each section, wider than any filter reaches: no seams
BLOCK, COLLAR = 4000, 200  # metres: drawn at a time, and the overlap its shapes are traced with
KEEP_POINTS = 120e6  # read and kept for the neighbouring sections
CELL = 1.0  # ground and rock grid, metres
VEG_CELL = 2.0  # vegetation grid, metres

# Vegetation: of the pulses that got down to BODY_TOP, the share stopped
# between BODY_BOTTOM and BODY_TOP above ground, i.e. by what you push through.
BODY_BOTTOM, BODY_TOP = 0.4, 2.5
THICKNESS = (0.15, 0.3, 0.45, 0.6)  # lower bounds of classes 1..4
CANOPY_HEIGHT = 4.0  # returns above this are tree crowns
OPEN_COVER = 0.1  # less crown and body cover than this is open ground
VEG_WINDOW = 5  # smoothing, in vegetation cells
MIN_PULSES = 1.5  # per vegetation cell after smoothing; fewer is "unknown"
MIN_PATCH = 60  # m2; smaller vegetation patches are merged away

# Cliffs: a rock step at least CLIFF_HEIGHT high across CLIFF_REACH metres.
CLIFF_REACH = 2.0
CLIFF_SLOPE = 55.0  # degrees
CLIFF_HEIGHT = 3.0
CLIFF_LENGTH = 6.0

# Boulders: solid bumps the laser never gets through.
BOULDER_HEIGHT, BOULDER_MAX_HEIGHT = 1.0, 8.0
BOULDER_AREA = (3, 120)  # m2
BOULDER_WINDOW = 15  # cells: the ground around a bump, wider than any boulder
ROUGHNESS = 0.35  # metres: spread of heights in one cell of rock
THICK_AROUND = 0.35  # share of thick scrub around a spot, above which boulders are not looked for
GROUND_AROUND = 0.4  # share of cells round a boulder with a ground return

CONTOUR_INTERVAL = 5  # metres

SEA_LEVEL = 1.0  # metres: ground lower than this, over SEA_AREA or more, is sea or lagoon
SEA_AREA = 10000  # m2

GROUND, BUILDING, WATER, NOISE = 2, 6, 9, (7, 18)


def transform(points, source, target):
    """x y pairs from one EPSG code to another, by GDAL."""
    text = "\n".join(f"{x:.9f} {y:.9f}" for x, y in points)
    args = ["gdaltransform", "-s_srs", f"EPSG:{source}", "-t_srs", f"EPSG:{target}", "-output_xy"]
    out = subprocess.run(args, input=text, capture_output=True, text=True, check=True).stdout
    return np.array([line.split() for line in out.strip().split("\n")], float)


class Cloud:
    """The point files, read as sections ask for them.

    A file may be in another datum of the same zone ("path@28356"): it is moved by
    the shift at its middle, which over one tile is the same to a centimetre.
    """

    def __init__(self, files, epsg, wanted):
        self.wanted, self.cache, self.files = wanted, OrderedDict(), []
        for f in files:
            path, _, source = f.partition("@")
            with laspy.open(path) as r:
                lo, hi = r.header.mins[:2], r.header.maxs[:2]
            shift = np.zeros(2)
            if source and int(source) != epsg:
                mid = (lo + hi) / 2
                shift = transform([mid], source, epsg)[0] - mid
            self.files.append((path, lo + shift, hi + shift, shift))
        self.lo = np.min([f[1] for f in self.files], 0)
        self.hi = np.max([f[2] for f in self.files], 0)

    def load(self, path, shift):
        if path in self.cache:
            self.cache.move_to_end(path)
            return self.cache[path]
        parts = []
        with laspy.open(path) as r:
            for las in r.chunk_iterator(5_000_000):
                c = np.asarray(las.classification)
                x, y = np.asarray(las.x) + shift[0], np.asarray(las.y) + shift[1]
                withheld = np.asarray(getattr(las, "withheld", np.zeros(len(c), bool))).astype(bool)
                ok = ~np.isin(c, NOISE) & ~withheld & self.wanted(x, y)
                last = np.asarray(las.return_number) >= np.asarray(las.number_of_returns)
                parts.append((x[ok], y[ok], np.asarray(las.z)[ok].astype("f4"), c[ok], last[ok]))
        self.cache[path] = [np.concatenate(v) for v in zip(*parts)]
        while len(self.cache) > 1 and sum(len(v[0]) for v in self.cache.values()) > KEEP_POINTS:
            self.cache.popitem(last=False)
        return self.cache[path]

    def read(self, x0, y0, x1, y1):
        """Every point in a box, or None. Tiles may overlap: a point is counted once."""
        parts, boxes = [], []
        for path, lo, hi, shift in self.files:
            if lo[0] >= x1 or hi[0] < x0 or lo[1] >= y1 or hi[1] < y0:
                continue
            v = self.load(path, shift)
            ok = (v[0] >= x0) & (v[0] < x1) & (v[1] >= y0) & (v[1] < y1)
            parts.append([a[ok] for a in v])
            boxes.append((lo, hi))
        if not parts:
            return None
        v = [np.concatenate(a) for a in zip(*parts)]
        if any(
            (np.minimum(a[1], b[1]) - np.maximum(a[0], b[0]) > 1).all()
            for i, a in enumerate(boxes)
            for b in boxes[:i]
        ):
            o = np.lexsort((v[2], v[1], v[0]))
            same = np.zeros(len(o), bool)
            same[1:] = (np.diff(v[0][o]) == 0) & (np.diff(v[1][o]) == 0) & (np.diff(v[2][o]) == 0)
            v = [a[o[~same]] for a in v]
        return dict(zip(("x", "y", "z", "c", "last"), v)) if len(v[0]) else None


class Grid:
    def __init__(self, x0, y1, w, h, cell):
        self.x0, self.y1, self.cell = x0, y1, cell
        self.shape = (int(np.ceil(h / cell)), int(np.ceil(w / cell)))

    def index(self, x, y):
        col = np.clip(((x - self.x0) / self.cell).astype(int), 0, self.shape[1] - 1)
        row = np.clip(((self.y1 - y) / self.cell).astype(int), 0, self.shape[0] - 1)
        return row * self.shape[1] + col

    def count(self, i, weights=None):
        return np.bincount(i, weights, self.shape[0] * self.shape[1]).reshape(self.shape)

    def low(self, i, z):
        out = np.full(self.shape[0] * self.shape[1], np.inf, "f4")
        np.minimum.at(out, i, z)
        return out.reshape(self.shape)

    def xy(self, row, col):
        return self.x0 + (col + 0.5) * self.cell, self.y1 - (row + 0.5) * self.cell


def surveyed(p, g):
    """Where the survey has any returns, small holes closed. Everything else is
    filled in to keep the filters happy and must not reach the map."""
    n = g.count(g.index(p["x"], p["y"])) > 0
    return ndi.binary_closing(np.pad(n, 10), iterations=8)[10:-10, 10:-10]


def fill(a, missing):
    """Interpolate gaps: nearest value, then relaxed so slopes run through."""
    near = ndi.distance_transform_edt(missing, return_distances=False, return_indices=True)
    out = a[tuple(near)].astype("f4")
    for _ in range(40):
        out = np.where(missing, ndi.uniform_filter(out, 3), out)
    return out


def ground_model(p, g):
    m = p["c"] == GROUND
    i = g.index(p["x"][m], p["y"][m])
    n = g.count(i)
    z = np.where(n > 0, g.count(i, p["z"][m]) / np.maximum(n, 1), 0)
    return fill(z, n == 0), n > 0


def vegetation(p, dtm, g, vg):
    hag = p["z"] - dtm.ravel()[g.index(p["x"], p["y"])]
    use = ~np.isin(p["c"], (BUILDING, WATER))
    i = vg.index(p["x"], p["y"])
    smooth = lambda sel: ndi.gaussian_filter(vg.count(i[use & sel]).astype("f4"), VEG_WINDOW / 2.5)
    under = smooth(hag <= BODY_TOP)
    body = smooth((hag > BODY_BOTTOM) & (hag <= BODY_TOP))
    crown = smooth(hag > CANOPY_HEIGHT)
    share = body / np.maximum(under, 1e-6)
    cover = (crown + body) / np.maximum(crown + under, 1e-6)
    # c: 0 open ground, 1 open forest floor, 2..4 thicker, 255 unknown.
    c = np.digitize(share, THICKNESS).astype("u1") + 1
    c[(cover < OPEN_COVER) & (share < THICKNESS[0])] = 0
    c[under < MIN_PULSES] = 255
    return c


def cliffs(dtm, g):
    """Cells of steep ground with a real drop, and the drop across each."""
    r = int(round(CLIFF_REACH / g.cell))
    disc = np.hypot(*np.mgrid[-r : r + 1, -r : r + 1]) <= r
    drop = ndi.maximum_filter(dtm, footprint=disc) - ndi.minimum_filter(dtm, footprint=disc)
    gy, gx = np.gradient(dtm, g.cell)
    steep = np.degrees(np.arctan(np.hypot(gx, gy))) > CLIFF_SLOPE
    steep &= drop >= CLIFF_HEIGHT
    steep = ndi.binary_closing(steep, np.ones((3, 3)))
    return steep, drop


def boulders(p, dtm, seen, veg, g, vg, steep):
    """Small solid bumps, from the last return of each pulse. Rock stops every
    pulse at one smooth surface; a bush stops them over its depth and lets some
    through. In thick scrub the two look alike, so boulders are only looked for
    where the vegetation around is thin and real ground was seen: they are
    missed rather than made up.
    """
    use = p["last"] & ~np.isin(p["c"], (BUILDING, WATER))
    i, z = g.index(p["x"][use], p["y"][use]), p["z"][use]
    crown = z - dtm.ravel()[i] > BOULDER_MAX_HEIGHT
    stopped_above = g.count(i[crown])
    i, z = i[~crown], z[~crown]
    n = g.count(i)
    mean = g.count(i, z) / np.maximum(n, 1)
    rough = np.sqrt(g.count(i, (z - mean.ravel()[i]) ** 2) / np.maximum(n, 1))
    top = np.where(n > 0, mean, dtm)
    r = BOULDER_WINDOW // 2
    disc = np.hypot(*np.mgrid[-r : r + 1, -r : r + 1]) <= r
    bump = top - ndi.grey_opening(top, footprint=disc)
    rock = (n >= 3) & (rough < ROUGHNESS) & (stopped_above <= n)
    # Thin vegetation: most of the ring around is not thick. The boulder's own
    # returns read as "thick", so judge by the surroundings, not the spot.
    k = int(round(vg.cell / g.cell))
    thick = ((veg >= 3).repeat(k, 0).repeat(k, 1))[: g.shape[0], : g.shape[1]]
    thin = ndi.uniform_filter(thick.astype("f4"), 3 * BOULDER_WINDOW) < THICK_AROUND
    # A boulder's sides are steeper than its top, so its edge cells may be rougher.
    solid = ndi.binary_dilation(rock & (bump > BOULDER_HEIGHT * 0.6), np.ones((3, 3))) & (bump > 0.4) & thin
    solid &= ~ndi.binary_dilation(steep, iterations=2)
    around = ndi.uniform_filter(seen.astype("f4"), BOULDER_WINDOW)
    lab, _ = ndi.label(solid)
    out = []
    for j, s in enumerate(ndi.find_objects(lab), 1):
        m = lab[s] == j
        area, h = m.sum() * g.cell**2, float(bump[s][m].max())
        if not (BOULDER_AREA[0] <= area <= BOULDER_AREA[1] and BOULDER_HEIGHT <= h <= BOULDER_MAX_HEIGHT):
            continue
        if m.mean() < 0.45 or (rock[s] & m).sum() < 0.4 * m.sum():  # stringy (a log), or mostly not rock
            continue
        r0, c0 = ndi.center_of_mass(m)
        r0, c0 = s[0].start + r0, s[1].start + c0
        if around[int(r0), int(c0)] < GROUND_AROUND:
            continue
        out.append((*g.xy(r0, c0), h))
    return out


def cliff_shapes(steep, drop, g):
    """Each cell's cliff height in whole metres, 0 off the cliffs: every joined
    run of steep cells at least CLIFF_LENGTH long, with its typical drop."""
    lab, _ = ndi.label(steep, np.ones((3, 3)))
    out = np.zeros(steep.shape, "u1")
    count = 0
    for j, s in enumerate(ndi.find_objects(lab), 1):
        if np.hypot(s[0].stop - s[0].start, s[1].stop - s[1].start) * g.cell < CLIFF_LENGTH:
            continue
        m = lab[s] == j
        out[s][m] = min(round(float(np.percentile(drop[s][m], 90))), 255)
        count += 1
    return out, count


def write(path, epsg, features):
    """GeoJSON in WGS84, reprojected by ogr2ogr."""
    raw = path.with_suffix(".raw.json")
    raw.write_text(
        json.dumps(
            {
                "type": "FeatureCollection",
                "crs": {"type": "name", "properties": {"name": f"urn:ogc:def:crs:EPSG::{epsg}"}},
                "features": [{"type": "Feature", "properties": pr, "geometry": ge} for ge, pr in features],
            }
        )
    )
    path.unlink(missing_ok=True)
    subprocess.run(
        ["ogr2ogr", "-t_srs", "EPSG:4326", "-lco", "COORDINATE_PRECISION=6", str(path), str(raw)], check=True
    )
    raw.unlink()


def run(*c, cwd):
    """Run a GDAL tool in the output directory: some leave temporary files where they run."""
    env = {**os.environ, "GDAL_VRT_RAWRASTERBAND_ALLOWED_SOURCE": "ALL"}
    subprocess.run([str(x) for x in c], check=True, env=env, cwd=cwd, stdout=subprocess.DEVNULL)


def write_tif(tif, a, g, epsg, nodata=None):
    """An array as GeoTIFF, through a raw file, so GDAL's Python bindings are not needed."""
    raw, vrt = tif.with_suffix(".raw"), tif.with_suffix(".vrt")
    a.tofile(raw)
    kind, size = {"uint8": ("Byte", 1), "float32": ("Float32", 4)}[a.dtype.name]
    vrt.write_text(
        f'''<VRTDataset rasterXSize="{g.shape[1]}" rasterYSize="{g.shape[0]}"><SRS>EPSG:{epsg}</SRS>
<GeoTransform>{g.x0},{g.cell},0,{g.y1},0,{-g.cell}</GeoTransform>
<VRTRasterBand dataType="{kind}" band="1" subClass="VRTRawRasterBand"><SourceFilename relativeToVRT="1">{raw.name}</SourceFilename>
<ImageOffset>0</ImageOffset><PixelOffset>{size}</PixelOffset><LineOffset>{size * g.shape[1]}</LineOffset><ByteOrder>LSB</ByteOrder></VRTRasterBand></VRTDataset>'''
    )
    run("gdal_translate", "-q", *(() if nodata is None else ("-a_nodata", nodata)), vrt, tif, cwd=tif.parent)
    raw.unlink()
    vrt.unlink()


def append(dst, traced, box, where, cwd):
    """Add the traced features inside a box to a file of WGS84 features, one a line."""
    part = dst.with_suffix(".part.geojsonl")
    part.unlink(missing_ok=True)
    args = ("-f", "GeoJSONSeq", "-lco", "COORDINATE_PRECISION=6", "-clipsrc", *box, "-where", where)
    run("ogr2ogr", *args, part, traced, cwd=cwd)
    with dst.open("ab") as f, part.open("rb") as add:
        shutil.copyfileobj(add, f)
    part.unlink()


def write_contours(dst, epsg, dtm, inside, g, box):
    """Contours of the ground, lightly smoothed as a drawn map's are."""
    out = dst.parent
    tif = out / "ground.tif"
    z = ndi.gaussian_filter(dtm, 2.0 / g.cell).astype("f4")
    z[~inside] = -9999
    write_tif(tif, z, g, epsg, nodata=-9999)
    raw = out / "contours.gpkg"
    raw.unlink(missing_ok=True)
    run("gdal_contour", "-q", "-a", "elevation", "-i", CONTOUR_INTERVAL, "-snodata", -9999, tif, raw, cwd=out)
    append(dst, raw, box, "elevation > 0", out)
    raw.unlink()
    tif.unlink()


def write_shapes(dst, epsg, a, g, box, name, where, *sieve):
    """Polygons of equal value in `a`, as attribute `name`, dropping specks if asked."""
    out = dst.parent
    tif, clean, traced = out / "shapes.tif", out / "sieved.tif", out / "shapes.gpkg"
    write_tif(tif, a.astype("u1"), g, epsg)
    if sieve:
        run("gdal", "raster", "sieve", "--overwrite", "-s", *sieve, tif, clean, cwd=out)
    traced.unlink(missing_ok=True)
    diagonal = () if sieve else ("--connect-diagonal-pixels",)
    run("gdal", "raster", "polygonize", *diagonal, "--attribute-name", name, clean if sieve else tif, traced, cwd=out)
    append(dst, traced, box, where, out)
    for f in (tif, clean, traced):
        f.unlink(missing_ok=True)


def route_points(path, epsg):
    """Points every few metres along a built trail (public/data/generated), its side trips and alternates."""
    d = json.loads(Path(path).read_text())
    lines = [d["track"]["points"], *(r["points"] for k in ("sideTrips", "alternates") for r in d.get(k) or [] if r.get("points"))]
    out = []
    for line in lines:
        xy = transform([(p["lon"], p["lat"]) for p in line], 4326, epsg)
        for p, q in zip(xy, xy[1:]):
            out.append(p + (q - p) * np.linspace(0, 1, int(np.hypot(*(q - p)) / 20) + 1, endpoint=False)[:, None])
        out.append(xy[-1:])
    return np.concatenate(out)


def strip(points, within, lo, hi):
    """A test for being near the route, on a 10 m grid."""
    cell = 10.0
    shape = (int((hi[1] - lo[1]) / cell) + 2, int((hi[0] - lo[0]) / cell) + 2)
    away = np.ones(shape, bool)
    col, row = ((points - lo) / cell).astype(int).T
    ok = (col >= 0) & (row >= 0) & (col < shape[1]) & (row < shape[0])
    away[row[ok], col[ok]] = False
    far = ndi.distance_transform_edt(away) * cell

    def near(x, y, extra=0.0):
        c = np.clip(((x - lo[0]) / cell).astype(int), 0, shape[1] - 1)
        r = np.clip(((y - lo[1]) / cell).astype(int), 0, shape[0] - 1)
        return far[r, c] <= within + extra

    return near


def sea(dtm, inside):
    """Waves the survey took for ground: wide low areas, whatever they are classed as."""
    low = inside & (ndi.uniform_filter(dtm, 15) < SEA_LEVEL)
    lab, n = ndi.label(low)
    return (np.bincount(lab.ravel(), minlength=n + 1) * CELL**2 >= SEA_AREA)[lab] & low


def section(p, g, vg, with_boulders):
    dtm, seen = ground_model(p, g)
    inside = surveyed(p, g)
    veg = vegetation(p, dtm, g, vg)
    steep, drop = cliffs(dtm, g)
    # A wall is only a cliff where the laser saw it, not where a gap was bridged.
    steep &= ndi.uniform_filter(seen.astype("f4"), 5) > 0.3
    rocks = boulders(p, dtm, seen, veg, g, vg, steep) if with_boulders else []
    return dtm, inside, veg, steep, drop, rocks


def main():
    a = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    a.add_argument("laz", nargs="+", help='point files; "file.laz@28356" for one in another datum of the same zone')
    a.add_argument("--out", required=True, type=Path)
    a.add_argument("--epsg", required=True, type=int, help="projected CRS to work in (NSW 28356 or 7856, NZ 2193)")
    a.add_argument("--no-boulders", action="store_true", help="leave boulders out, where they turn out to be trees")
    a.add_argument("--clip", type=float, nargs=4, metavar=("W", "S", "E", "N"), help="use only this box, in the projected CRS")
    a.add_argument("--coast", action="store_true", help="heights are above sea level: leave the sea out")
    a.add_argument("--route", help="a built trail's JSON: keep to a strip along it")
    a.add_argument("--within", type=float, default=500, help="half the strip's width, metres")
    o = a.parse_args()
    o.out = o.out.resolve()
    o.out.mkdir(parents=True, exist_ok=True)

    near = lambda x, y, extra=0.0: np.ones(np.broadcast(x, y).shape, bool)
    cloud = Cloud(o.laz, o.epsg, lambda x, y: near(x, y, 2 * MARGIN))
    lo, hi = cloud.lo, cloud.hi
    if o.route:
        points = route_points(o.route, o.epsg)
        lo, hi = np.maximum(lo, points.min(0) - o.within - 20), np.minimum(hi, points.max(0) + o.within + 20)
        near = strip(points, o.within, lo - 300, hi + 300)
    if o.clip:
        lo, hi = np.maximum(lo, o.clip[:2]), np.minimum(hi, o.clip[2:])
    # Even metres, so the two grids and every section line up.
    x0, y0 = (np.floor(lo / VEG_CELL) * VEG_CELL).tolist()
    w, h = (np.ceil((hi - (x0, y0)) / VEG_CELL) * VEG_CELL).tolist()
    y1 = y0 + h
    g, vg = Grid(x0, y1, w, h, CELL), Grid(x0, y1, w, h, VEG_CELL)
    store = lambda name, kind, like=g: np.memmap(o.out / f"{name}.grid", kind, "w+", shape=like.shape)
    # Vegetation is stored one up, so that what was never reached reads as unknown.
    dtm, drop, inside, steep = store("dtm", "f4"), store("drop", "f4"), store("inside", bool), store("steep", bool)
    veg, rocks = store("veg", "u1", vg), []
    k, m = int(VEG_CELL / CELL), int(MARGIN / CELL)
    for r0 in range(0, g.shape[0], SECTION):
        for c0 in range(0, g.shape[1], SECTION):
            r1, c1 = min(r0 + SECTION, g.shape[0]), min(c0 + SECTION, g.shape[1])
            gx, gy = np.meshgrid(x0 + np.arange(c0, c1 + 10, 10.0), y1 - np.arange(r0, r1 + 10, 10.0))
            if not near(gx, gy).any():
                continue
            a0, a1, b0, b1 = max(r0 - m, 0), min(r1 + m, g.shape[0]), max(c0 - m, 0), min(c1 + m, g.shape[1])
            p = cloud.read(x0 + b0, y1 - a1, x0 + b1, y1 - a0)
            if p is None or not (p["c"] == GROUND).any():
                continue
            sg = Grid(x0 + b0, y1 - a0, b1 - b0, a1 - a0, CELL)
            svg = Grid(x0 + b0, y1 - a0, b1 - b0, a1 - a0, VEG_CELL)
            d, i, v, s, f, b = section(p, sg, svg, not o.no_boulders)
            here, core = np.s_[r0:r1, c0:c1], np.s_[r0 - a0 : r1 - a0, c0 - b0 : c1 - b0]
            for whole, part in ((dtm, d), (inside, i), (steep, s), (drop, f)):
                whole[here] = part[core]
            veg[r0 // k : -(-r1 // k), c0 // k : -(-c1 // k)] = v[(r0 - a0) // k : -(-(r1 - a0) // k), (c0 - b0) // k : -(-(c1 - b0) // k)] + np.uint8(1)
            rocks += [q for q in b if x0 + c0 <= q[0] < x0 + c1 and y1 - r1 < q[1] <= y1 - r0]
            print(".", end="", flush=True)
    print()
    for name in ("vegetation", "cliffs", "contours"):
        (o.out / f"{name}.geojson").write_text("")
    rocks_kept, area, classes, wall_count = [], 0, np.zeros(6, int), 0
    for r0 in range(0, g.shape[0], BLOCK):
        for c0 in range(0, g.shape[1], BLOCK):
            r1, c1 = min(r0 + BLOCK, g.shape[0]), min(c0 + BLOCK, g.shape[1])
            if not inside[r0:r1, c0:c1].any():
                continue
            a0, a1 = max(r0 - COLLAR, 0), min(r1 + COLLAR, g.shape[0])
            b0, b1 = max(c0 - COLLAR, 0), min(c1 + COLLAR, g.shape[1])
            bg = Grid(x0 + b0, y1 - a0, b1 - b0, a1 - a0, CELL)
            bvg = Grid(x0 + b0, y1 - a0, b1 - b0, a1 - a0, VEG_CELL)
            box = (x0 + c0, y1 - r1, x0 + c1, y1 - r0)
            z, seen = np.array(dtm[a0:a1, b0:b1]), np.array(inside[a0:a1, b0:b1])
            # Off the edge the ground is made up: keep clear of it.
            edge = ndi.binary_erosion(seen, iterations=4, border_value=0)
            if o.route:
                edge &= near(*np.meshgrid(x0 + np.arange(b0, b1) + 0.5, y1 - np.arange(a0, a1) - 0.5))
            if o.coast:
                edge &= ~sea(z, seen)
            v = veg[a0 // k : -(-a1 // k), b0 // k : -(-b1 // k)] - np.uint8(1)
            if o.route or o.coast:
                v[~edge[::k, ::k]] = 255
            walls, _ = cliff_shapes(steep[a0:a1, b0:b1] & edge, drop[a0:a1, b0:b1], bg)
            write_shapes(o.out / "vegetation.geojson", o.epsg, v, bvg, box, "c", "c < 255", int(MIN_PATCH / VEG_CELL**2))
            write_shapes(o.out / "cliffs.geojson", o.epsg, walls, bg, box, "h", "h > 0")
            write_contours(o.out / "contours.geojson", o.epsg, z, edge, bg, box)
            rocks_kept += [
                q for q in rocks if box[0] <= q[0] < box[2] and box[1] < q[1] <= box[3]
                and edge.ravel()[bg.index(np.array([q[0]]), np.array([q[1]]))[0]]
            ]
            core = np.s_[r0 - a0 : r1 - a0, c0 - b0 : c1 - b0]
            area += edge[core].sum() * CELL**2
            wall_count += ndi.label(walls[core], np.ones((3, 3)))[1]
            classes += np.bincount(v[(r0 - a0) // k : -(-(r1 - a0) // k), (c0 - b0) // k : -(-(c1 - b0) // k)].ravel(), minlength=256)[:6]
    points = [({"type": "Point", "coordinates": [x, y]}, {"h": round(h, 1)}) for x, y, h in rocks_kept]
    write(o.out / "boulders.geojson", o.epsg, points)
    for f in o.out.glob("*.grid"):
        f.unlink()
    print(f"{area / 1e6:.2f} km2, vegetation classes {classes.tolist()}, {wall_count} cliffs, {len(rocks_kept)} boulders")


if __name__ == "__main__":
    main()
