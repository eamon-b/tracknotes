# NZ Topo50 in the Tracknotes app, online and offline (#414)

Status: PR 1 (online, #417) in review; PR 2 (pack build) in progress; PR 3 (packs in the app) in review, stacked on #417 (2026-12-13).
Web counterpart: #415, merged (`src/web/trails/basemaps.ts`).

On a New Zealand guide the hiker can pick NZ Topo50 as the background map instead of the OpenFreeMap / Protomaps vector basemap, online and with an offline pack.

## What this corrects in the issue

The issue names LINZ Basemaps (`basemaps.linz.govt.nz/.../topo-raster/...webp?api=`).
The web PR moved to the LINZ Data Service (LDS) tile service, because Basemaps rejects our key as malformed:
`https://tiles-{a,b,c,d}.data-cdn.linz.govt.nz/services;key=5516bfb8869b45e284a6a60b68e27eb3/tiles/v4/layer=50767/EPSG:3857/{z}/{x}/{y}.png`.
It serves 256 px palette PNGs (8-bit, 256 colours), real cartography z8–z18.
The app uses the same URL and the same key.
The privacy text to extend is therefore the LDS host `data-cdn.linz.govt.nz`, as #415's `docs/privacy-policy.md` already words it for the website.

## 1. How the app's map is built today

### Online style

- `mobile/src/services/online-style-service.ts:19` fetches OpenFreeMap Liberty (`STYLE_URL`), caches it 24 h, clones it per call (`prepareBaseStyle`), repaints it for dark (`applyNightPalette`, `services/night-style.ts`), and splices the four contour layers in before the first road/symbol layer (`injectContours`, :309; `findContourInsertIndex`).
- Contours: a vector source from `EXPO_PUBLIC_CONTOUR_TILE_URL` `/world/{z}/{x}/{y}.pbf`, z9–15, added only when the worker's `/health` says `sources.world.ok` (`isContourServiceHealthy`).
- `getOnlineMapStyle(theme)` (:355) is the one entry point.
- `mobile/src/features/map/GuideMap.tsx:632-697` resolves the style object before mounting (offline first via `tileManager.getOfflineStyle(packId, mapTheme)`, else online, else `fallbackMapStyle`), keyed on `[packId, styleSource, mapTheme]`.
- The native map is remounted on a style change through `mapRemountKey(source, theme)` (`features/map/map-style.ts:79`, used at `GuideMap.tsx:1240`), because swapping a live map's style can kill the renderer.
- Overlay labels pick their font from the resolved source (`labelFontForSource`): Liberty serves Noto Sans, the offline style ships Open Sans.
  Any Topo50 style must keep a glyph server whose font that function names.
- `night-style.ts:178` already dims any `raster` layer (`raster-brightness-max` 0.35, `raster-saturation` -0.4): a Topo50 layer in the dark theme must be exempted or given its own values.

### Offline packs

- Two pack kinds, one on-disk layout `{documentDir}/tiles/{packId}/` with `manifest.json`, `base.mbtiles` and `contours.mbtiles` (`services/tile-paths.ts:9` `TILE_FILES`).
- **Bundled packs** (curated trails): built by root `npm run build:tiles -- --trail <id>` (`scripts/build-tiles.ts`, 20 km buffer `BUFFER_DISTANCE_METERS` :69, Protomaps vector z4–15 + Copernicus contours z9–15, orchestrated by `scripts/tile-pipeline.ts`), published by `npm run upload:tiles` (`scripts/upload-tiles.sh`, content-addressed keys, manifest last) to R2 behind `EXPO_PUBLIC_TILE_BASE_URL` = `https://data.tracknotes.info/<trailId>/manifest.json`.
  The app downloads them with `downloadTrailTiles` (`services/tile-service.ts`), checking size + md5 against the manifest (`TileManifest`, `src/lib/types.ts:256`).
  Te Araroa's live pack: base 311 MB + contours 1,047 MB = **1.36 GB** (manifest version 2026-10-23).
- **Corridor packs** (imports and community routes): built on the phone by `services/corridor-pack.ts` from the app's tile worker (`EXPO_PUBLIC_BASEMAP_TILE_URL`, `tiles.tracknotes.info`, `base` source, z4–15) and the contour worker, paced at 30 req/s (:114), capped at 40,000 tiles (:107), written with `mbtiles-writer`, validated, promoted.
  `services/offline-pack-resolver.ts:221` lets an import inside a bundled pack's coverage borrow it.
- `tileManager.getOfflineStyle` (`services/tile-manager.ts:96`) validates the mbtiles (a corrupt mbtiles aborts maplibre-native natively) and calls `buildTopoStyle` (`tile-service.ts:1051`), which fills `mbtiles://` URLs into the bundled template `mobile/assets/topo-style.json`.
- Every pack today is vector; nothing in the app or the pipeline handles a raster mbtiles yet.
- `scripts/e2e-tile-check.mjs` expects every bundled trail's manifest to list `base.mbtiles` and `contours.mbtiles`, so a Topo50 pack must live under its own prefix, not as a third file in the trail's manifest.

### Other touch points

- Credits: `mobile/src/credits/credits.ts` (`mapCredits(basemap, dataSource)` :102, `appCredits()` :123; `CreditBasemap` is `'online' | 'offline' | null`).
- Per-device display settings: `mobile/src/state/settings-store.ts` (persisted zustand, e.g. `showResupplyLegs` :54/:81), edited from the map's layers sheet.
- Local cleanup: `services/local-trail-data.ts` `deleteLocalTrailData` (only matters if imports ever get Topo50 packs).
- Offline maps screen: `mobile/app/guide/[trailId]/downloads.tsx` over `state/downloads-store.ts`.

## 2. LINZ terms

**The Topo50 raster is CC BY 4.0 and LINZ offers it for download as GeoTIFF; pre-building packs from it and hosting them on our R2 is allowed with attribution.**

- The LDS layer 50767 "NZ Topo50 Maps" is licensed Creative Commons Attribution 4.0 International (licence id 171) per the LDS API (`https://data.linz.govt.nz/services/api/v1.x/layers/50767/`, field `license`) and the layer page (`https://data.linz.govt.nz/layer/50767-nz-topo50-maps/`).
- The same API record lists `export_formats` GeoTIFF, GeoJPEG, JPEG2000 (lossy and lossless), KEA, ERDAS, KML; stored CRS EPSG:2193 (NZTM), 445 sheets, 4.233 m/px, extent 166.3–178.6 E, 34.0–47.5 S; last published 2026-10-01 (version 448280).
  Exports can be cropped by rectangle or region ([Getting started with LDS](https://www.linz.govt.nz/guidance/data-service/linz-data-service-guide/getting-started-lds)), and the layer has a tiles table for downloading individual sheets in native format.
- LINZ's tile service page says its tile services "release data under a Creative Commons Attribution 4.0 International licence" and have "an open API for easy web, mobile and GIS integration" ([LDS web map tile service specifications](https://www.linz.govt.nz/data/linz-data-service/guides-and-documentation/lds-web-map-tile-service-specifications)).
- CC BY 4.0 permits redistribution and adaptation (reprojection, re-encoding, cutting into tiles) for any purpose, with attribution, a licence link and an indication that changes were made.
- For bulk raster LINZ's map-series page says to contact the Topography team (Topography@linz.govt.nz) ([Topo50 map chooser / map series](https://www.linz.govt.nz/products-services/maps/new-zealand-topographic-maps/topo50-map-chooser)); that is a convenience channel, not a licence condition.

**Bulk fetching from the LDS tile service is not something to do from phones.**

- The tile service is rate limited "to guarantee reasonable performance levels and guard against overuse or abuse of our free tile services", with no number published, and LINZ adds "It is highly unlikely that rate limiting will impact the use of tile services in GIS applications" (same spec page).
- The platform terms ([Koordinates Terms of Use](https://data.linz.govt.nz/terms-of-use/), which govern LDS API keys) say in cl. 19(a) that "abuse of, or excessively frequent requests to Koordinates via the APIs and web services may result in" suspension, cl. 19(b)–(c) reserve suspending or discontinuing a key's API access, and cl. 59 allows limits on "how much data a Registered User is able to download per specified time period".
- The LINZ Basemaps numbers (Standard access 1,000 tiles/min and 1,000,000/month, per token and IP: [LINZ Basemaps Terms of Use](https://www.linz.govt.nz/guidance/data-service/linz-basemaps-guide/linz-basemaps-terms-use)) are for Basemaps, a different service, but show the order LINZ thinks reasonable.
- The key is one shared public key (the te-araroa-data map's, now also the website's), so phones each pulling ~50,000 tiles through it would risk suspension of the key the website depends on.
  Online browsing (a hiker panning) is the use the service is for; an on-device bulk download is not.
- A one-off, paced build-time harvest of the same tiles would probably be tolerated, but the GeoTIFF export is the bulk channel LINZ intends, gives full-resolution source, and needs no tile scraping, so the plan uses it.

Attribution line (CC BY 4.0, LINZ's convention "sourced from the LINZ Data Service"): "NZ Topo50 sourced from the LINZ Data Service, CC BY 4.0" with links to `https://data.linz.govt.nz/layer/50767-nz-topo50-maps/` and the licence; for the offline pack add "reprojected and tiled by Tracknotes".
Match #415's web wording so the two read the same.

## 3. Size of a Te Araroa Topo50 pack

Method (not committed; scratch scripts):
tile counts from `mobile/assets/trails/te_araroa.json` (main track split at its six `breaks`, plus alternates and side trips, densified to 100 m, every tile within ±W of a point at each zoom; a square buffer, so a slight over-count, like `corridor-tiles.ts`'s);
bytes from 120 real LDS tiles (8 per zoom z8–z16 on the track, plus 16 per zoom z13–z15 at random offsets up to 5 km off it), re-encoded with Pillow.

Measured average bytes per tile (KB):

| zoom | LDS PNG (palette) | WebP lossless | WebP q85 | WebP q75 | JPEG q80 |
|---|---|---|---|---|---|
| 8 | 40 | – | 14 | 9 | 13 |
| 9 | 51 | – | 21 | 14 | 18 |
| 10 | 56 | – | 27 | 19 | 22 |
| 11 | 48 | – | 26 | 18 | 22 |
| 12 | 50 | 45 | 30 | 22 | 26 |
| 13 | 45 | 40 | 32 | 24 | 28 |
| 14 | 28 | 25 | 27 | 21 | 26 |
| 15 | 19 | 16 | 18 | 13 | 19 |
| 16 | 9 | – | 14 | 10 | 17 |

Topo50's native 4.233 m/px is about z15 at NZ latitudes (z15 ≈ 3.6 m/px at 41° S), so z16+ tiles are upsampled: they carry no information, and MapLibre overzooms a z15 raster source on its own.
The pack's maxzoom should be 15.
At z14–15, where the bytes are, the palette PNG is only 1.2–1.5× WebP q75, and it is lossless on line-art and small text; lossy WebP/JPEG at the low zooms saves the most.

Tile counts along Te Araroa (half-width W either side):

| W | z8–13 | z14 | z15 | z16 |
|---|---|---|---|---|
| 2 km | 2,955 | 5,823 | 19,924 | 72,878 |
| 5 km | 4,632 | 11,024 | 40,977 | 157,716 |
| 10 km | 7,265 | 19,019 | 73,213 | 286,998 |
| 20 km | 12,408 | 34,503 | 135,051 | 534,687 |

Estimated pack size:

| Corridor | tiles | PNG as served | WebP q85 | WebP q75 |
|---|---|---|---|---|
| 2 km, z8–15 | 28,700 | 660 MB | 590 MB | 440 MB |
| 5 km, z8–14 | 15,700 | 510 MB | 430 MB | 330 MB |
| **5 km z8–14 + 2 km z15** | 35,600 | 880 MB | 790 MB | 580 MB |
| 5 km, z8–15 | 56,600 | 1.27 GB | 1.15 GB | 0.85 GB |
| 10 km, z8–15 | 99,500 | 2.2 GB | 2.0 GB | 1.5 GB |
| 20 km, z8–15 (the vector pack's buffer) | 182,000 | 4.0 GB | 3.7 GB | 2.7 GB |

Averages are from 8–24 tiles a zoom, so read them as ±25 %.
Sea tiles in the corridor are tiny (0.3 KB), so coastal stretches come in under the average.
For comparison, the existing Te Araroa vector pack is 1.36 GB at 20 km.
Recommended: 5 km at z8–14 and 2 km at z15, WebP q80 (≈ 0.6–0.7 GB whole trail), split into North Island and South Island packs (≈ 0.3 GB each) so a hiker carries only the island they are on.

## 4. Design

### Online (phase 1)

- A Topo50 style is Liberty's document stripped to its `background` layer (keeping `glyphs` and `sprite`, so overlay labels stay on Noto Sans and `labelFontForSource('online')` holds), plus one raster source `nz-topo50` (`tiles` = the four LDS subdomain URLs, `tileSize` 256, `minzoom` 0, `maxzoom` 16 so MapLibre overzooms past that and makes fewer requests, `bounds` the layer extent, `attribution`) and a raster layer.
- No contour injection under Topo50: it has its own 20 m contours, and two sets of lines in different datums would disagree.
- Dark theme: Topo50 cannot be repainted; exempt it from `applyNightPalette`'s raster dimming and give it a mild `raster-brightness-max` (e.g. 0.8) so the map is not a white slab at night (owner to confirm, below).
- `getOnlineMapStyle(theme, basemap)`; `basemap: 'default' | 'nz-topo50'`.
  The remount key and the style-resolution effect both take the basemap, so a switch remounts once.
- Outside Topo50's extent the background layer shows; on an NZ guide that is only open sea.
- The choice is a per-device setting in `settings-store` (`nzBasemap: 'default' | 'nz-topo50'`, default `'default'`), one value for every NZ guide as the web's one localStorage key does.
  It is a display preference, not a plan input, and never enters the synced `PlanDocument`.
- The control is a "Background map" row in the map's layers sheet, shown only when `isNewZealandTrail(trail)`.
- `isNewZealandTrail` moves from `src/web/trails/basemaps.ts` to `src/lib/nz-topo50.ts` (pure, no DOM, RN-safe; with `NZ_BOUNDS`, `LINZ_DATA_SERVICE_KEY`, `NZ_TOPO_50_LAYER`, a `nzTopo50TileUrls()` helper and the credit text), and the web imports it from there.
  `@lib/region-detect` (`regionAt`) would also answer "in NZ", but it runs on the shapes table and #415's bbox test is what the web ships; keep one rule for both platforms.

### Offline (phases 2–3)

- **Build ahead of time, host on R2; never fetch LDS tiles on the phone.**
- Source: the LDS GeoTIFF export of layer 50767, cropped to each pack's corridor polygon (or the whole series once, ~445 sheets, and cropped locally), downloaded by the maintainer with their own LDS account (exports need a logged-in key with export permission; the public tile key is not one to tie to exports).
- `scripts/build-topo50.ts` (`npm run build:topo50 -- --trail te_araroa [--section north|south]`): corridor polygon from the GPX (reuse `generateCorridor`'s ogr2ogr/SpatiaLite buffer at W, in NZTM 2193 as `TrailTileConfig.epsg` already says), `gdalwarp -t_srs EPSG:3857 -cutline corridor -r lanczos` to a VRT/GeoTIFF, `gdal_translate -of MBTILES -co TILE_FORMAT=PNG8` at z15 then `gdaladdo -r average` down to z8, a z15 cut at the 2 km width and the overviews at 5 km (two cutlines, merged), validate (zoom range, tile count, metadata `format`), manifest with `kind: 'raster'`.
  GDAL is the only new tool (`dnf install gdal`); the build is CPU-bound, minutes not hours, on the local machine.
- Hosted at `data.tracknotes.info/<trailId>.topo50-<section>/manifest.json` with one file, `topo50.mbtiles`, so `e2e-tile-check.mjs`'s base+contours checks never see it, and `upload-tiles.sh` publishes it unchanged (prefix = pack id).
  R2 egress is free; storage for ~0.7 GB is negligible.
- App: a pack "kind" in `tile-service` (vector: `base.mbtiles` + `contours.mbtiles`; raster: `topo50.mbtiles`), so `getTrailTileStatus`, `downloadTrailTiles`, `checkForTileUpdate`, md5 checks, generations and validation take the file list from the kind instead of the constant `TILE_FILES`.
- Offline Topo50 style (`buildTopo50Style` beside `buildTopoStyle`): when the vector pack is also on the phone, its full topo style with the raster layer placed above the vector landcover and below nothing else but the app's overlays, contours dropped; when only the Topo50 pack is, a background colour + the raster, with the bundled Open Sans glyphs (so `labelFontForSource('offline')` still holds).
  Raster tiles outside the corridor are absent, so with the vector pack underneath the map degrades to the vector topo off the corridor rather than to a blank.
- Offline Maps screen: on an NZ guide, a second card "NZ Topo50 (North Island, ~X MB)", "(South Island, ~Y MB)", each with its own Download / Delete / Update, alongside the vector pack.
  The map uses the Topo50 pack when the setting is Topo50 and the pack covers the guide; otherwise it says why it shows the vector map ("NZ Topo50 not downloaded for offline").
- Imports and community routes in NZ: out of scope for v1 (online Topo50 works for them; offline they get the vector corridor pack).
  A later step can let an NZ import borrow a Topo50 section pack whose corridor contains it, through `offline-pack-resolver`.

### Spike first (start of phase 2)

maplibre-native's `mbtiles://` source must load a raster mbtiles of PNG8 tiles on both platforms.
Before building anything, put a 5 MB hand-made Topo50 mbtiles (one section, z12–15, from a single sheet's GeoTIFF, `TILE_FORMAT=PNG8`) on an Android device and on an iPhone, raster source with `url: mbtiles://…`, and check it draws.

## 5. Phases (each one PR)

### PR 1: online Topo50, the setting, credits, privacy

- `src/lib/nz-topo50.ts` (new): `isNewZealandTrail`, `NZ_BOUNDS`, key, layer id, `nzTopo50TileUrls()`, `NZ_TOPO50_CREDIT` text; `src/lib/nz-topo50.test.ts` (move the `isNewZealandTrail` cases from `src/web/trails/basemaps.test.ts`).
  Depends on #415 being merged (or rebased onto).
- `src/web/trails/basemaps.ts`: import from `@lib/nz-topo50`; web behaviour unchanged.
- `mobile/src/services/online-style-service.ts`: `getOnlineMapStyle(theme, basemap)`, `buildTopo50OnlineStyle(style, theme)`.
- `mobile/src/services/night-style.ts`: leave the Topo50 layer out of the raster dimming (or its own values).
- `mobile/src/state/settings-store.ts`: `nzBasemap` + setter (persisted, `partialize`).
- `mobile/src/features/map/GuideMap.tsx`, `MapPane.tsx`, `map-style.ts` (`mapRemountKey(source, theme, basemap)`), the layers sheet: the "Background map" row on NZ guides.
- `mobile/src/credits/credits.ts`: `NZ_TOPO50_LINE`; `mapCredits` takes the basemap choice and lists it (and drops `CONTOURS_LINE` and `ONLINE_BASEMAP_LINE` when Topo50 replaces them); `appCredits` lists it.
- Tests (Jest, `mobile/src/**/__tests__/`): Topo50 style has the raster source with the four URLs, no contour source or layers, keeps `glyphs`; dark keeps the Topo50 layer undimmed; `mapRemountKey` differs by basemap; settings persist `nzBasemap`; credits on an NZ guide with Topo50.
- Docs: `docs/architecture/mobile.md` Map bullet (Topo50 online, setting, no contours under it), `credits/` line; `docs/privacy-policy.md` + `public/privacy.html` (the app, not only the website, can load NZ Topo50 from `data-cdn.linz.govt.nz`; it sees tile coordinates, IP and the app's user agent); `docs/architecture/core-library.md` (the new `src/lib` module); `docs/architecture/web-ui.md` if the import path is described there.
- Device check: emulator, Te Araroa guide, switch light/dark and back, credits sheet.

### PR 2: Topo50 pack build script (no app change)

- `scripts/build-topo50.ts` (new) + `scripts/lib/topo50-pack.ts` (pure: corridor widths per zoom, section split at a named break, manifest with `kind: 'raster'`) + tests.
- `src/lib/types.ts`: optional `kind?: 'vector' | 'raster'` on `TileManifest` (absent = vector, so every live manifest stays valid).
- `package.json`: `build:topo50`.
- `scripts/e2e-tile-check.mjs`: an optional `--topo50` check (manifest, object at manifest size, `format` metadata) run by the `tile-packs` workflow once a pack is live.
- Docs: `docs/architecture/build-scripts.md` (`build-topo50.ts`: source, widths, encoding, why not the tile service); `docs/architecture/trail-data.md` if pack prefixes are listed; a short runbook section in `docs/trail-data-updates.md` or its own `docs/topo50-packs.md` (export from LDS, build, `upload:tiles te_araroa.topo50-north` — run by the maintainer only).
- The maintainer builds and uploads; agents do not run `upload:tiles`.

### PR 3: raster packs in the app

- `mobile/src/services/tile-paths.ts`, `tile-service.ts`, `tile-manager.ts`: pack kinds (file list per kind), `getOfflineStyle(packId, theme, { basemap })`, `buildTopo50Style`.
- `mobile/assets/topo-style.json` untouched; the raster layer is spliced in code.
- `mobile/src/state/downloads-store.ts`, `app/guide/[trailId]/downloads.tsx`: the Topo50 section cards on NZ guides; the pack ids come from a small table (`trailId → sections`) in the trail catalog or a constant until there is a second NZ trail.
- `GuideMap.tsx`: offline resolution uses the Topo50 pack when the setting asks for it and it is complete; resolution reports a fallback to the vector map with the reason, like `contoursDropped`.
- Tests: status/validation for a raster pack (one file), style with and without the vector pack, update check by manifest version, the screen's view-model.
- Docs: `docs/architecture/mobile.md` (Offline maps screen, tile-service/manager, Map bullet).
- Device check: download a section on the emulator in airplane mode, map draws Topo50, delete it.

As built (2026-12-13), where it differs from the above:

- The kind comes from the pack id (`tile-paths` `packKindOf`: `<trailId>.topo50-<section>` is raster), because the status of a pack not yet downloaded has to be answered before any manifest exists; `tile-service` `parseTileManifest` refuses a served manifest whose `kind` disagrees, and a raster pack without a manifest.
  The manifest assumed is PR 2's plan: `{ trailId, version, kind: 'raster', files: [{ name: 'topo50.mbtiles', size, sha256, md5, key }], totalSize, bounds, zoomRange: [8, 15] }`.
  PR 2 (#422) writes exactly that.
- The spike, done on a moto g86 (Android 16) with PR 2's packs served locally: a raster `mbtiles://` source of PNG8 tiles draws.
  Drawn as one source it blurred off the corridor, where MapLibre scales up the lower-zoom tiles that reach past it, so each zoom is a source and layer of its own (`addTopo50PackLayer`; `docs/architecture/mobile.md`).
  Not yet checked on an iPhone.
- The sections table is `@lib/nz-topo50` `nzTopo50Packs` (pack id, island name, island bounds, an estimated size), so the build script can share it.
- `getOfflineStyle(packId | null, theme, { basemap, online, topo50Sections, topo50PackIds })`; the "Topo50 alone" ground is `tile-service` `buildTopo50PackBase`, and the layers are `nz-topo50-style` `addTopo50PackLayer`.
- A downloaded section is used whether or not the phone is online; online, LINZ is drawn under it over all of New Zealand, since a pack holds only the corridor and bounding LINZ to the islands not downloaded left the map off the corridor blank on a downloaded island; offline, never (see #417's fix: cached Topo50 overzooms into a blur over the pack).
- The vector pack's contours are kept under the Topo50 layers rather than dropped: they are covered wherever the pack has tiles and only show off its corridor, where Topo50 has none.
- The "not downloaded" message is a banner over the map when Topo50 is picked, the phone has no signal, and no downloaded section covers the island the map is showing (`nzIsland` of the centre of the settled view, else of the GPS fix), with an "Offline maps" button.

### Later (not in this plan)

- Topo50 offline for NZ imports and community routes (borrowing a section pack), and other NZ curated trails as they are added.
- An LDS change feed check so a new Topo50 edition prompts a rebuild (the layer was revised 45 times since 2011; quarterly is enough).

## Decisions (owner, 2026-12-12)

1. Offline source: the LDS GeoTIFF export of layer 50767, exported by the maintainer with their own LDS account.
   No harvesting of the tile service, at build time or on the phone.
2. Pack shape: a North Island and a South Island pack, each a 5 km corridor to z14 plus a 2 km corridor at z15.
3. PR 1 (online only) ships on its own first.
4. Dark theme: Topo50 is dimmed slightly (`raster-brightness-max` 0.8), neither left at full brightness nor dimmed like the relief rasters (0.35).

PR 1 also settled one thing the plan left open: with a complete vector pack on the phone and Topo50 picked, the map is the pack's style with the online Topo50 raster above it, so Topo50 shows wherever it loads and the pack wherever it cannot (no signal).

5. Topo50 is an option on NZ trails, never forced.
   Online, the default map stays OpenFreeMap and the hiker can pick Topo50 (as PR 1 does).
   Offline, the vector corridor pack stays the trail's pack; the Topo50 section packs are extra, optional downloads offered beside it on NZ guides, and the map uses one only when the hiker has picked Topo50.
6. Encoding: PNG8 (lossless, palette PNG, as LDS serves it), about 1.3× the size of WebP q75: roughly 0.8–0.9 GB for the whole trail, so about 0.4–0.45 GB per island.
7. No letter to LINZ: CC BY 4.0 attribution is the only condition, and the credits already carry it.

## Open questions

None.
