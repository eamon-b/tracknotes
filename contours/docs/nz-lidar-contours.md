# New Zealand LiDAR contours

`contours/nz-lidar.pmtiles` holds contours from LINZ 1 m LiDAR for the bundled
New Zealand trails, z12–15, about 0.8 GB. The `contour-tiles` Worker serves it
over `world` (and its alias `contours`) wherever it covers a tile: see
`OVERLAYS` in `worker/src/sources.ts` and `worker/src/overlay.ts`. Everything
else, and z9–11 everywhere, still comes from `contours/world.pmtiles`.

**Why.** GLO-30 measures treetops. Over the area LiDAR covers near New Zealand
trails it is more than 10 m off across 29% of the ground, and by hundreds of
metres on a few spurs. The eight largest differences (up to about 530 m) were
compared with LINZ's Topo50 sheets on 2026-12-30: LiDAR matched them, GLO-30
did not.

**Coverage.** 776 of the 929 z12 tiles within 2 km of a New Zealand trail; the
others have no LiDAR. A z12 tile in the archive marks its whole area as
covered, so a deeper tile missing under it is flat ground, not a gap.

## How it was built (2026-12-31)

This was a one-off run with throwaway scripts that are not in the repository.
Rebuilding the archive means writing these steps again.

1. Heights: Mapterhorn z13 terrarium tiles whose source starts `nz` (LINZ),
   read from its PMTiles, smoothed by a Gaussian of 1 grid step.
2. The GLO-30 grid exactly as `build-contours-world.ts` warps it (cubicspline,
   0.000139°, `-tap`), halved to 0.0000695° by averaging neighbours.
3. One merged surface: GLO-30 for the first 40 m inside the LiDAR edge, then a
   smooth ramp to LiDAR over 500 m. Contouring one surface means each line
   crosses the edge as one line.
4. `gdal_contour -i 10`, the same tiers and `is_index` as the world build, and
   its tippecanoe version and settings (`-Z12`).

Tiles are about 40% larger than the world's for the same ground. A 0.000139°
grid cuts that to 20–25%, for slightly less detail.

## Known limits

- Where these tiles meet the world's, most lines are 1–3 pixels apart at z14
  and about 3% miss by more than 5. The live `oceania` shard is shifted by up
  to half a DEM pixel east or west. Rebuilding it on the 1 arc-second grid closes most of
  that.
- `build-tiles.ts` still builds from GLO-30 alone. After it, for any New Zealand
  trail, run `scripts/overlay-nz-lidar.ts`, or the pack's lines will not match
  the online map's.

## Offline packs

The 39 New Zealand packs were given these tiles on 2026-12-31 with
`scripts/overlay-nz-lidar.ts`, which swaps the covered z12–15 tiles in each
published `contours.mbtiles` and leaves everything else in the pack as it was
(2.5 GB of contours became 3.0 GB). Packs built on the phone fetch from the
Worker and get LiDAR without this.

## Uploading and rolling back

Upload to `aus-map-data` as `contours/nz-lidar.pmtiles` **before** the Worker
that names it is deployed. `/health` then lists it under `overlays`. The edge
cache keeps old tiles for up to 24 hours. If the archive is missing or
unreadable the Worker serves the world's tiles instead, so deleting the object
takes the LiDAR lines down; removing the `OVERLAYS` entry does it for good.

## Licence

LINZ elevation data, CC BY 4.0: credit "Sourced from the LINZ Data Service and
licensed for reuse under CC BY 4.0" beside the Copernicus notice.
