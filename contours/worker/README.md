# contour-tiles worker

Serves vector tiles out of PMTiles archives on R2. The same code is deployed
twice (see [Deployments](#deployments)): this README is mainly about the first,
the public contour dataset.

- Public hostname: `https://tiles.contour-map-tiles.net` (the only one: the
  `workers.dev` URL is off, `workers_dev = false`, issue #159)
- URL pattern: `/{source}/{z}/{x}/{y}.pbf`
- Archives: R2 bucket `aus-map-data` (see Sources below)
- Health: `/health` — reports archive size/etag and the archive's zoom + bbox
- Consumed by the mobile app via `EXPO_PUBLIC_CONTOUR_TILE_URL`

This Worker is one of three public hostnames for the tileset; the docs page
and the archive itself are served without it:

| Hostname | Serves |
| --- | --- |
| `contour-map-tiles.net` | docs + live demo (Cloudflare Pages, `contours/site/`) |
| `data.contour-map-tiles.net` | the R2 bucket directly — the PMTiles archives |
| `tiles.contour-map-tiles.net` | this Worker: z/x/y tile endpoint |

Clients that speak PMTiles should read the archive straight off
`data.…` — it has no Worker request limits in front of it. This Worker exists
for clients that can only consume z/x/y URLs.

```bash
npm run dev      # wrangler dev
npm run deploy   # wrangler deploy (requires `wrangler login`): the contour dataset
npx wrangler deploy --env app  # the app's tile Worker
npx tsc --noEmit # typecheck
```

## Deployments

| | Contour dataset | App tile Worker |
| --- | --- | --- |
| Deploy with | `wrangler deploy` | `wrangler deploy --env app` |
| Worker | `contour-tiles` | `tracknotes-tiles` |
| Hostname | `tiles.contour-map-tiles.net` | `tiles.tracknotes.info` |
| R2 bucket | `aus-map-data` | `tracknotes-data` |
| Sources | `world`, `contours` (defaults in `src/sources.ts`) | `base`, `canopy` (`[env.app.vars]`) |
| `/health` follows | `world` | `base` |

A deployment that sets its own sources sets `SOURCES` (a table of source name
to R2 key) and `DEFAULT_SOURCE` together in `wrangler.toml`. With neither, it
serves the defaults in `src/sources.ts`. Anything else, such as a `DEFAULT_SOURCE`
that is not one of its `SOURCES`, makes every request fail rather than quietly
serving the dataset's sources from the wrong bucket.

The app's Worker exists so that the public endpoint does not serve a whole
planet basemap to anyone at our bandwidth cost, from the dataset's bucket
(issue #269). Its requests and R2 reads are the app's, and the zone in front of
it is `tracknotes.info`.

The Worker itself has no rate limit and answers any origin (`ALLOWED_ORIGIN`
is unset), so the `tracknotes.info` zone needs a rate-limiting rule for it
(in place since 2026-11-05, "tile scraping"; keep it whenever the zone's
rules change). Without one, anyone can
scrape the whole basemap at our cost, which is what this deployment exists to
avoid. In the Cloudflare dashboard: the `tracknotes.info` zone → Security →
Security rules (WAF) → Rate limiting rules → Create rule:

- **If incoming requests match:** URI Path starts with `/base/`. Every
  basemap tile is `/base/{z}/{x}/{y}.pbf`, and nothing else on the zone serves
  that prefix (the bucket at `data.tracknotes.info` keeps the archive under
  `basemap/`).
- **With the same characteristics:** IP.
- **When rate exceeds:** 500 requests per 10 seconds.
- **Then take action:** Block, for 10 seconds.

The rule matches on the path because on the free plan a rate-limiting rule can
match only the path (and verified bots), not the hostname; Pro adds Host. The
free plan also allows only one such rule per zone, with a 10-second period and
timeout: if that rule is already used on `tracknotes.info`, add
`or starts_with(http.request.uri.path, "/base/")` to its expression instead.
The figures are the ones the app is built around: corridor builds are paced
to 30 requests/s (300 per 10 s), and a blocked request comes back 429, which
the app waits out (11 s when no `Retry-After` is sent) before carrying on.

The bucket's public domain must not serve the archive either, or the rate
limit above is moot: `data.tracknotes.info/basemap/planet.pmtiles` would hand
out the whole 139 GB planet, range requests and all (issue #304). A
rate-limiting rule cannot close that on the free plan (it cannot match the
hostname), so it is a WAF custom rule: the `tracknotes.info` zone → Security →
Security rules (WAF) → Custom rules → Create rule, "Block direct basemap
downloads", Edit expression:

```
(http.host eq "data.tracknotes.info" and starts_with(url_decode(http.request.uri.path), "/basemap/"))
```

Action: Block. `url_decode` stops `/basemap%2Fplanet.pmtiles` slipping past.
The Worker is unaffected: it reads the archive through its R2 binding, not
the public domain. Check after any change to the zone's rules:

```bash
curl -sI https://data.tracknotes.info/basemap/planet.pmtiles      # 403
curl -sI https://data.tracknotes.info/basemap%2Fplanet.pmtiles    # 403
curl -s https://tiles.tracknotes.info/health                      # base ok
```

No cache rule is needed: the Worker runs in front of the zone's cache and
keeps tiles in `caches.default` itself (see [Staleness](#staleness-after-re-uploading-the-archive)).

## Sources

The `{source}` path segment selects one PMTiles archive. The dataset's mapping
is the `SOURCES` record in `src/sources.ts`:

| Source | R2 key |
| --- | --- |
| `world` | `contours/world.pmtiles` |
| `contours` | `contours/world.pmtiles` (alias) |

Over both names, `OVERLAYS` lays `contours/nz-lidar.pmtiles` (z12–15, New
Zealand trails: `../docs/nz-lidar-contours.md`): a tile it covers comes from it,
and every other tile from the world archive. `/health` reports it under
`overlays`, without its state affecting `ok` or the status. If it cannot be
read, the world's tile is served with a 5-minute `max-age` and not edge-cached.

The app's Worker has two:

| Source | R2 key |
| --- | --- |
| `base` | `basemap/planet.pmtiles` |
| `canopy` | `basemap/canopy.pmtiles` |

`canopy` is the tree-canopy overlay of the app's canopy basemap (z8–12, layers
`canopy` and `coverage`), built from Hansen Global Forest Change by
`npm run build:canopy` and uploaded with `npm run upload:canopy` (see
`docs/architecture/build-scripts.md`). It is optional: `/health` follows `base`,
so until the archive is uploaded `/health` stays 200 and shows only
`sources.canopy.ok: false`, and `/canopy/...` tiles answer 500 (not cached).

`contours` served the Australia archive (`contours/australia.pmtiles`,
Geoscience Australia DEM-S) until that archive was retired in favour of the
world one (#228). It stays as an alias of `world` because shipped Tracknotes
builds (no OTA updates) request `/contours/{z}/{x}/{y}.pbf` for Australian
trails and read `/health`'s top-level `ok` as that source's health, and public
endpoint users may use it. `contours/australia.pmtiles` stays in R2 as a
frozen download (last built 2026-10-23); this Worker no longer serves it.

`base` is not contours: it is the Protomaps planet basemap (z0–15), the same
archive `scripts/build-tiles.ts` extracts the bundled offline packs' `base.mbtiles`
from. Tracknotes downloads it tile by tile along an imported or community
route to build that route's offline pack on the phone (issue #227), so it must
be a whole-planet daily build from build.protomaps.com (~120 GB; not
`data/protomaps/planet.pmtiles`, which despite its name is a 2 GB Australia
extract) whose basemap major version is the one `src/lib/basemap-style.ts`
draws (v4).
It is over wrangler's size limit; rclone streams it from the build server
straight into R2, without a local copy:
`rclone copyurl https://build.protomaps.com/<YYYYMMDD>.pmtiles r2:tracknotes-data/basemap/planet.pmtiles`
(then check `sources.base` in `https://tiles.tracknotes.info/health` shows maxZoom 15 and world
bounds; `node scripts/e2e-tile-check.mjs --base` from the repo root does).
rclone's keys need Object Read & Write on `tracknotes-data`, and the copy goes
through the machine running it (~140 GB down and up).

The archive live now is the 2026-11-06 build (`20261106.pmtiles`, basemap
4.15.2, 139,353,480,483 bytes), uploaded 2026-11-06 without rclone. A
throwaway Worker bound to `tracknotes-data` fetched it in 520 parts of 256 MiB,
using Range requests, and wrote them as an R2 multipart upload. Nothing went
through a local machine. With parts of the same size, R2's etag
(`a5649f5c…-520`) equals the one build.protomaps.com reports for the build,
which confirms the copy matches byte for byte. The Worker was deleted afterwards.
Replacing it is safe while phones download: the etag-mismatch retry below picks
up the new archive, and a pack built across the switch mixes two builds of the
same schema.

**Adding a tileset to the dataset is one entry in `SOURCES` plus uploading the archive to R2** —
routing, the PMTiles instance cache (keyed by R2 key, so aliases share one
instance), edge caching (already keyed by
the full pathname, which includes the source segment) and `/health` all pick it
up automatically. An unknown source is a `404`.

A source listed in `SOURCES` whose archive is not uploaded yet is not an error
condition: it serves `500`s for tiles and reports `ok: false` under
`sources` in `/health`, while the rest of the Worker is unaffected.

### `/health` shape

Top-level fields describe the deployment's default source (`world` on the
dataset, `base` on the app's Worker) in the shape they always had (`ok`, plus
`archive`/`tiles` when healthy or `error` when not), and the overall HTTP status
follows that source alone. Shipped app builds read the top-level `ok` as the
health of `contours`, which still holds because `contours` is an alias of
`world`. A `sources` object adds the per-source breakdown:

```json
{
  "ok": true,
  "archive": { "key": "contours/world.pmtiles", "size": 0, "etag": "…" },
  "tiles": { "minZoom": 9, "maxZoom": 15, "minLon": 0, "minLat": 0, "maxLon": 0, "maxLat": 0 },
  "sources": {
    "contours": { "ok": true, "archive": { "key": "contours/world.pmtiles", … }, "tiles": { … } },
    "world": { "ok": true, "archive": { … }, "tiles": { … } }
  }
}
```

## Edge caching

Tile responses are stored in `caches.default`, keyed by URL (query string
stripped, always a GET key so HEAD shares the same entry).

This is **live on `tiles.contour-map-tiles.net`** (verified 2026-08-19:
requesting `/contours/12/3734/2493.pbf` twice flips `X-Edge-Cache` from `MISS`
to `HIT`). The Cache API would be a no-op on a `*.workers.dev` hostname, whose
zone is shared by every account; that hostname is now off (`workers_dev =
false`, issue #159), so the custom domain is the only way in.

What is and is not cached:

| Response | Edge-cached | Why |
| --- | --- | --- |
| `200` tile | yes | immutable for the life of an archive build |
| `204` empty tile | no | 204 is not one of Cloudflare's cacheable status codes; it still carries `Cache-Control: public, max-age=86400` for browsers/downstream caches, and on the Worker side it is a directory lookup the in-isolate cache usually answers without touching R2 |
| `/health` | no | `Cache-Control: no-store`; it reports current archive state |
| `404` / `405` / `500` | no | a transient R2 failure must not pin an error to a tile URL for 24h |

A `200` tile carries a weak `ETag`, a hash of its bytes (`src/etag.ts`), and a
request whose `If-None-Match` names it gets a bodyless `304`, from the edge cache
or not. HTTP caches (a browser's, MapLibre Native's) send it once a copy is past
its `max-age`, so panning over yesterday's ground costs headers, not tiles. The hash
is of the tile rather than the archive, so a re-upload leaves unchanged tiles
valid. Edge entries stored before the Worker sent `ETag`s have none and are
served in full until they expire.

## Staleness after re-uploading the archive

Tiles are immutable for the lifetime of an archive build, but
`world.pmtiles` can be re-uploaded. Two separate caches are involved:

- **R2 / in-isolate PMTiles cache** — handled. A re-upload changes the R2 etag;
  the next range read from a stale warm isolate raises `EtagMismatch`, and the
  Worker drops the cached PMTiles instance and retries once.
- **Edge cache** — *not* handled, by choice. For up to `max-age` (86400s / 24h)
  after a re-upload the edge can serve pre-upload tiles.

That staleness window is the accepted tradeoff: contour geometry changes rarely
and never urgently, so no purge machinery is built. If a rebuild ever does need
to land immediately, either purge the zone cache manually in the Cloudflare
dashboard or change the URL path so the new tiles have new cache keys. The edge
cache is keyed by URL, so `/contours/…` and `/world/…` hold separate entries
for the same tiles; repointing `contours` from the Australia archive to the
world one was followed by a purge of `tiles.contour-map-tiles.net/contours/*`;
`npm run check:contours-alias` (root) confirms both took effect: `/health` reports
`sources.contours.archive.key` as `contours/world.pmtiles`, and `/contours/…`
and `/world/…` serve byte-identical tiles. A purge clears only the edge:
browsers and phones may keep tiles they already hold for their `max-age`
(86400 s), so devices can show the old lines for up to a day after it.

The source → archive mapping and the choice of a deployment's sources live in
`src/sources.ts`, free of runtime
dependencies so the root suite tests it (`src/lib/contour-worker-sources.test.ts`).

## CORS

`ALLOWED_ORIGIN` (optional `[vars]` entry in `wrangler.toml`) sets
`Access-Control-Allow-Origin`; it defaults to a wildcard. **Leave it unset in
production:** the endpoint is public, so the demo on `contour-map-tiles.net` and
anyone else's map fetch it from other origins, and a single origin would break
them all (it takes one value, not a list). The phone is unaffected either way:
MapLibre's native requests send no `Origin`. Preflights answer with
`Access-Control-Max-Age: 86400`.

CORS headers are attached **after** cache retrieval and are never stored in the
cache entry. `caches.default` is keyed by URL only, so a stored ACAO would be
replayed verbatim to every later requester of that URL. Keeping the stored bytes
origin-agnostic means no origin can be served another origin's ACAO, and
changing `ALLOWED_ORIGIN` takes effect immediately instead of after entries
expire. When `ALLOWED_ORIGIN` is set, responses also carry `Vary: Origin` so
downstream shared caches know the response is origin-dependent.

## CORS on the bucket itself (separate from this Worker)

Browsers reading the archive directly (`pmtiles://…`) need CORS on the R2
bucket, not on this Worker. Rules were set 2026-08-19 — GET/HEAD, wildcard
origin, `range`/`if-match` allowed, `etag`/`content-range`/`accept-ranges`
exposed:

```bash
wrangler r2 bucket cors list aus-map-data
```

The exposed `etag` and `content-range` are load-bearing: without them the
pmtiles JS client cannot validate ranges and the demo map renders nothing.

## Related: off r2.dev

Offline tile downloads (`EXPO_PUBLIC_TILE_BASE_URL`) used to point at the
`pub-….r2.dev` public bucket URL, which is rate-limited and explicitly not
meant for production traffic. From 2026-08-19 they went through
`data.contour-map-tiles.net`, and they now come from the app's own bucket at
`data.tracknotes.info` (`mobile/eas.json`), which is not part of this dataset.

`mobile/.env.local` is untracked, so it keeps whatever it had: update it by hand
to match `eas.json`. Metro inlines `EXPO_PUBLIC_*` at bundle time, so restart
Metro afterwards — and remember `eas.json` only affects EAS cloud builds.
