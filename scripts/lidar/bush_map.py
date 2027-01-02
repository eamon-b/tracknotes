#!/usr/bin/env python3
"""LiDAR point clouds -> the bush map's layers: vegetation thickness, cliffs, boulders.

    python3 scripts/lidar/bush_map.py --out DIR --epsg 2193 tile1.laz tile2.laz ...

Writes GeoJSON (WGS84) to DIR: vegetation.geojson (polygons, `c` 0..4),
cliffs.geojson (polygons, `h` = drop in metres), boulders.geojson (points, `h`)
and contours.geojson (lines, `elevation`). Needs numpy, scipy, laspy[lazrs] and GDAL's command
line tools. See docs/architecture/build-scripts.md for how to read the output.

Reads every point, so memory is about 100 bytes a point: run it over a few
square kilometres at a time.
"""
import argparse
import json
import os
import subprocess
from pathlib import Path

import laspy
import numpy as np
from scipy import ndimage as ndi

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

GROUND, BUILDING, WATER, NOISE = 2, 6, 9, (7, 18)


def read(paths, clip=None):
    parts = {k: [] for k in ("x", "y", "z", "c", "last")}
    for p in paths:
        las = laspy.read(p)
        c = np.asarray(las.classification)
        ok = ~np.isin(c, NOISE) & ~np.asarray(getattr(las, "withheld", np.zeros(len(c), bool))).astype(bool)
        if clip:
            x, y = np.asarray(las.x), np.asarray(las.y)
            ok &= (x >= clip[0]) & (y >= clip[1]) & (x < clip[2]) & (y < clip[3])
        parts["x"].append(np.asarray(las.x)[ok])
        parts["y"].append(np.asarray(las.y)[ok])
        parts["z"].append(np.asarray(las.z)[ok].astype("f4"))
        parts["c"].append(c[ok])
        parts["last"].append((np.asarray(las.return_number) >= np.asarray(las.number_of_returns))[ok])
    return {k: np.concatenate(v) for k, v in parts.items()}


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


def write_contours(out, epsg, dtm, inside, g):
    """Contours of the ground, lightly smoothed as a drawn map's are."""
    tif, dst = out / "ground.tif", out / "contours.geojson"
    z = ndi.gaussian_filter(dtm, 2.0 / g.cell).astype("f4")
    z[~inside] = -9999
    write_tif(tif, z, g, epsg, nodata=-9999)
    raw = out / "contours.gpkg"
    raw.unlink(missing_ok=True)
    dst.unlink(missing_ok=True)
    run("gdal_contour", "-q", "-a", "elevation", "-i", CONTOUR_INTERVAL, "-snodata", -9999, tif, raw, cwd=out)
    run("ogr2ogr", "-t_srs", "EPSG:4326", "-lco", "COORDINATE_PRECISION=6", "-where", "elevation > 0", dst, raw, cwd=out)
    raw.unlink()
    tif.unlink()


def write_shapes(dst, epsg, a, g, name, where, *sieve):
    """Polygons of equal value in `a`, as attribute `name`, dropping specks if asked."""
    out = dst.parent
    tif, clean, traced = out / "shapes.tif", out / "sieved.tif", out / "shapes.gpkg"
    write_tif(tif, a.astype("u1"), g, epsg)
    if sieve:
        run("gdal", "raster", "sieve", "--overwrite", "-s", *sieve, tif, clean, cwd=out)
    traced.unlink(missing_ok=True)
    diagonal = () if sieve else ("--connect-diagonal-pixels",)
    run("gdal", "raster", "polygonize", *diagonal, "--attribute-name", name, clean if sieve else tif, traced, cwd=out)
    dst.unlink(missing_ok=True)
    run("ogr2ogr", "-t_srs", "EPSG:4326", "-lco", "COORDINATE_PRECISION=6", "-where", where, dst, traced, cwd=out)
    for f in (tif, clean, traced):
        f.unlink(missing_ok=True)


def main():
    a = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    a.add_argument("laz", nargs="+")
    a.add_argument("--out", required=True, type=Path)
    a.add_argument("--epsg", required=True, type=int, help="the point clouds' projected CRS (NSW 28356 or 7856, NZ 2193)")
    a.add_argument("--no-boulders", action="store_true", help="leave boulders out, where they turn out to be trees")
    a.add_argument("--clip", type=float, nargs=4, metavar=("W", "S", "E", "N"), help="use only this box, in the projected CRS")
    o = a.parse_args()
    o.out = o.out.resolve()
    o.out.mkdir(parents=True, exist_ok=True)
    p = read(o.laz, o.clip)
    x0, y0 = np.floor(p["x"].min()), np.floor(p["y"].min())
    w, h = np.ceil(p["x"].max()) - x0, np.ceil(p["y"].max()) - y0
    g, vg = Grid(x0, y0 + h, w, h, CELL), Grid(x0, y0 + h, w, h, VEG_CELL)
    dtm, seen = ground_model(p, g)
    inside = surveyed(p, g)
    # Off the edge the ground is made up: keep clear of it.
    edge = ndi.binary_erosion(inside, iterations=4, border_value=0)
    veg = vegetation(p, dtm, g, vg)
    steep, drop = cliffs(dtm, g)
    # A wall is only a cliff where the laser saw it, not where a gap was bridged.
    steep &= edge & (ndi.uniform_filter(seen.astype("f4"), 5) > 0.3)
    walls, wall_count = cliff_shapes(steep, drop, g)
    found = [] if o.no_boulders else boulders(p, dtm, seen, veg, g, vg, steep)
    rocks = [b for b in found if edge.ravel()[g.index(*(np.array([v]) for v in b[:2]))[0]]]

    patch = int(MIN_PATCH / VEG_CELL**2)
    write_shapes(o.out / "vegetation.geojson", o.epsg, veg, vg, "c", "c < 255", patch)
    write_shapes(o.out / "cliffs.geojson", o.epsg, walls, g, "h", "h > 0")
    write_contours(o.out, o.epsg, dtm, edge, g)
    write(o.out / "boulders.geojson", o.epsg, [({"type": "Point", "coordinates": [x, y]}, {"h": round(h, 1)}) for x, y, h in rocks])
    np.savez_compressed(o.out / "grids.npz", dtm=dtm, veg=veg, steep=steep, rocks=np.array(rocks).reshape(-1, 3), x0=x0, y1=y0 + h)
    n = np.bincount(veg.ravel(), minlength=256)
    print(f"{inside.sum() * CELL**2 / 1e6:.2f} km2, vegetation classes {n[:5].tolist()} unknown {n[255]}, {wall_count} cliffs, {len(rocks)} boulders")


if __name__ == "__main__":
    main()
