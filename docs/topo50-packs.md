# NZ Topo50 offline packs

On a New Zealand trail the app can offer LINZ's NZ Topo50 as an offline map, as optional downloads beside the trail's vector pack (issue #414).
Te Araroa has two, one per island: `te_araroa.topo50-north` and `te_araroa.topo50-south`.
This runbook rebuilds and republishes them;
how the build works is in `docs/architecture/build-scripts.md` (`build-topo50.ts`).
Agents build packs locally but never upload them: the upload is the maintainer's.

## When to rebuild

- LINZ publishes a new Topo50 edition (the layer is revised a few times a year; quarterly is often enough).
- Te Araroa's route moves enough to leave the corridor: a new alternate, a reroute of more than a kilometre or two, a new route break.
  A reroute inside the corridor needs nothing.

## 1. Export the GeoTIFFs from the LINZ Data Service

The source is the LDS GeoTIFF export of layer 50767, "NZ Topo50 Maps" (CC BY 4.0), never LINZ's tile service: that is rate limited, and its key is the one public key the website uses.

1. Sign in to [data.linz.govt.nz](https://data.linz.govt.nz/) with the maintainer's own account (an export needs a signed-in account).
2. Open [layer 50767](https://data.linz.govt.nz/layer/50767-nz-topo50-maps/), add it to an export, and choose GeoTIFF, NZGD2000 / NZTM 2000 (EPSG:2193), the whole layer (all 445 sheets, about 9.5 GB zipped).
3. Download the zip into its own new directory, outside the repo or under `data/topo50/` (gitignored), and unzip it there.
   It holds `<SHEET>.tif`, `.tfw` and `.xml` per sheet, plus `nz-topo50-maps.txt`, whose "updated with new data on" line the build records as the source date.
   The export is data, not code: run nothing from that directory.

## 2. Build

Prerequisites: GDAL (built with 3.11: `gdalbuildvrt`, `gdalwarp`, `gdal_translate`), `pngquant` and `sqlite3` (Fedora: `dnf install gdal pngquant sqlite`), and the trail data built:

```bash
npm run sync:te-araroa && npm run build:trails
npm run build:topo50 -- --source <export dir>                  # both islands
npm run build:topo50 -- --source <export dir> --section south  # one
```

Each pack lands in `public/data/tiles/<pack id>/` as `topo50.mbtiles` and `manifest.json`.
The 2026-12 build took 10 minutes for the North Island and 11.5 for the South on 24 cores (most of it rendering z14 and z15), using about 0.5 GB of memory, with work files (about 1.8 GB for both) under `data/tiles/topo50/`, which a finished run removes (`--keep-work` keeps them).
It made 14,794 tiles and 428 MB for the North Island and 16,504 tiles and 484 MB for the South.
An interrupted run picks up where it stopped with `--resume`, which reuses the tiles already rendered.
`--colors <n>` sets the palette (64 by default; see the build-scripts note for the sizes).

The build refuses a pack that is not right: a sheet the mosaic skipped, a tile on the route itself with no map on it (sheets missing from the export), a tile that is not a 256 px palette PNG, or an MBTiles that fails `validateMbtilesArtifact`.
Before uploading, open a few tiles and look at them, for example:

```bash
sqlite3 public/data/tiles/te_araroa.topo50-north/topo50.mbtiles \
  "SELECT writefile('/tmp/t.png', tile_data) FROM tiles WHERE zoom_level = 15 LIMIT 1 OFFSET 500;"
```

## 3. Upload (maintainer)

```bash
npm run upload:tiles te_araroa.topo50-north te_araroa.topo50-south
```

`upload-tiles.sh` publishes a Topo50 pack like any other: the mbtiles at its content-addressed key (through rclone, since a pack is past wrangler's 300 MiB), then the manifest, then the edge purge, which needs `CLOUDFLARE_API_TOKEN`.
After the first upload, set `TOPO50_UPLOADED` to `true` in `scripts/e2e-tile-check.mjs`, so that a pack going missing fails the `tile-packs` check instead of warning, and run `node scripts/e2e-tile-check.mjs --topo50`.
The superseded mbtiles of a republish is left for `npm run cleanup:tiles`, as for every pack.

## Credit

The MBTiles `attribution` reads "NZ Topo50 sourced from the LINZ Data Service, CC BY 4.0; reprojected and tiled by Tracknotes".
CC BY 4.0 asks for the source, the licence and a note that the data was changed, and that line carries all three;
the app's credits are to carry it wherever a pack draws the map (#414).
