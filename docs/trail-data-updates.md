# Trail data updates (over the air)

Tracknotes ships every trail's JSON inside the app, and also fetches newer
copies from Cloudflare R2. A waypoint fix (a Shikoku lodging that closed, a
corrected water note) therefore reaches phones without a new APK: rebuild the
mobile trail files, publish them, and the app picks them up.

## How it works

### The bundled seed

`npm run build:mobile-trails` (`scripts/build-mobile-trails.ts`) writes
`mobile/assets/trails/<id>.json` and `mobile/assets/trails/index.json`. These
are committed and bundled into every build. They are what a fresh install
shows, and what the app falls back to when it is offline or the remote copy
cannot be used.

Each `index.json` entry describes its file exactly:

```json
{ "id": "shikoku", "name": "Shikoku Henro: Temples 1-23", "shortName": "Shikoku T1-23", "lengthKm": 154.1,
  "dataVersion": "2026-10-06", "updatedAt": "2026-10-06T00:00:00.000Z",
  "md5": "8e29ab6989e05a470a3d75bc34abc7bf", "bytes": 566944 }
```

- `md5` and `bytes` are of the exact bytes of `<id>.json`.
- `updatedAt` is when this trail's content last changed. The build reads the
  previous `index.json`: a trail whose md5 is unchanged keeps its previous
  `updatedAt` and `dataVersion`, and a trail whose md5 changed is stamped with
  the build time. Re-running the build without changing anything therefore
  changes nothing, and no phone downloads anything.
- `dataVersion` is the date part of `updatedAt`. It is for display only.
- `trackMd5` and `trackBytes` (after `bytes`) are of the trail's full-resolution track file, described below.
  They never move `updatedAt`.

The hashing and merge rules live in `scripts/lib/trail-data-catalog.ts`.

### The full-resolution track file

The app's copy of a trail is thinned to about 5,000 main-route points, which is 1.1 points per km on the CDT: fine for the map and the profile, too coarse for a file a watch or GPS navigates by.
So the same build also writes `data/track-files/<id>.track.json`, from the same `public/data/generated/<id>.json`: every main-route point, every alternate's and side trip's points, and the indices into them (route breaks, each waypoint's `trackIndex` with its id, the variants' junctions and waypoints).
The shape and the reader are `src/lib/track-file.ts`.

- The files are gitignored and not bundled in the app: 12.5 MB for the 21 trails (4.1 MB gzipped), from 15 KB (Thorsborne) to 3.4 MB (the CDT).
- `index.json` records each one's `trackMd5` and `trackBytes` beside the trail file's own `md5`, which is what pairs a track with the copy of the trail it was built with.
- The build is deterministic, so CI's trail-data job, which rebuilds and compares `index.json`, also proves the committed digests are what the sources build.
- A change that moves the track but not the app's trail file (a full-resolution point the thinning drops anyway) changes only `trackMd5`/`trackBytes`: no phone downloads the trail again.
  A phone reads the track's key from the live catalog before its own record of the copy, so one that had the old track fetches the new one after its next catalog check, and one that had none fetches the new one when it first needs it.
- A change that moves the trail file but not the track (a waypoint's text) leaves the track file, its key and every phone's cached copy as they were.

### The R2 catalog

`npm run publish:trail-data` (`scripts/publish-trail-data.ts`) uploads to the
`tracknotes-data` bucket, served at `https://data.tracknotes.info`. The
offline tile packs use the same bucket and domain.

| Object | Content | Cache-Control |
| --- | --- | --- |
| `trails/v1/<id>.<md5[0..12]>.json` | the trail file, byte for byte as in `mobile/assets/trails/` | `public, max-age=31536000, immutable` |
| `trails/v1/<id>.track.<trackMd5[0..12]>.json` | the trail's full-resolution track file, byte for byte as the build wrote it to `data/track-files/` | `public, max-age=31536000, immutable` |
| `trails/v1/catalog.json` | `{ format: 1, generatedAt, trails: [...] }`, with each index entry plus its `key` and `trackKey` | `public, max-age=60` |

```json
{ "format": 1, "generatedAt": "2026-10-06T05:00:00.000Z",
  "trails": [ { "id": "shikoku", "name": "Shikoku Henro: Temples 1-23", "shortName": "Shikoku T1-23", "lengthKm": 154.1,
                "dataVersion": "2026-10-06", "updatedAt": "2026-10-06T00:00:00.000Z",
                "md5": "8e29ab6989e05a470a3d75bc34abc7bf", "bytes": 566944,
                "key": "shikoku.8e29ab6989e0.json",
                "trackMd5": "5f0d6c1b0a4e4a7f9d3c2b1a09f8e7d6", "trackBytes": 98304,
                "trackKey": "shikoku.track.5f0d6c1b0a4e.json" } ] }
```

`trackMd5`, `trackBytes` and `trackKey` come after the fields an app build from before the track file reads, and that build ignores them.
A trail file and its track file are uploaded each by its own key, so a publish uploads only the one that changed.
The track files are not in git: a publish that has one to upload needs `npm run sync:te-araroa && npm run build:trails && npm run build:mobile-trails` to have run in the checkout, and stops when a file is missing or is not the one `index.json` describes (a file left in `data/track-files/` by another commit).
`--check`, `--dry-run`, and a publish with no track file to upload, need only the committed `index.json`.
A dry run in a checkout without the built files prints what the publish would stop on as a note, then the plan, and exits 0.

The catalog lists the trails in `index.json` order.

**The CDN caches 404s for hours.** R2 sends a 404 with no Cache-Control, and
the edge (then `data.contour-map-tiles.net`) kept one for `trails/v1/catalog.json`
for hours after the first publish. So the app asks for
`catalog.json?m=<minute>`: the query string is part of the cache key, so a
stale 404 (or a stale catalog) is never read, and phones asking in the same
minute still share one cached copy. The `--check` mode busts the cache the
same way. To check by hand, add a query string: `curl
'https://data.tracknotes.info/trails/v1/catalog.json?x=1'`.


**Content-addressed keys.** Each trail file is stored under a key named after
its content. A new version is written to a new key and never overwrites the
bytes an already-published catalog points at. A phone that read the old
catalog a moment before a publish still downloads intact old files. Old
objects are left in the bucket until `npm run cleanup:tiles -- --trail-data`
deletes the trail and track files the live catalog no longer lists (by `key`
and `trackKey`), a week after that catalog was published. The *R2 cleanup* workflow lists them weekly and deletes them on
a manual run (`docs/deploys.md`).

**The catalog goes last.** The publish uploads the new trail files first and
the catalog after them, the same way `upload-tiles.sh` uploads its manifests
last. Uploading the catalog is the commit point. If the publish fails
part-way, the live catalog still lists the previous files, all of which are
still in the bucket.

**Ordering.** The app takes a remote copy of a trail only when the catalog's
`updatedAt` for it is strictly later than the `updatedAt` of the copy it
already has, whether that is the bundled copy or an earlier download. The
catalog's `md5` and `bytes` describe the file at `key`, so a download can be
checked before it is used.

Two consequences follow:

- A new APK with newer bundled data wins over an older download.
- Rolling a trail back means publishing the old content with a new
  `updatedAt`. Rebuild it from the old source: the md5 differs from the current
  index entry, so the build stamps it now.

**Format version.** `v1` in `trails/v1/` is the trail JSON format version
(`TRAIL_DATA_FORMAT` in `trail-data-catalog.ts`). Old app builds only read
`trails/v1/catalog.json`, so a change to the trail JSON shape that they cannot
read must not be published there. Such a change bumps the format, publishes
under `trails/v2/`, and teaches the new app build to read v2. Then v1 is left
frozen: old builds keep the last v1 data and never see a file they would
misread. A change old builds can read, such as an added optional field, stays
in v1.

### On the phone

The app checks the catalog on launch and when it returns to the foreground, at
most once every 6 hours (5 minutes after a failed check, e.g. offline).
Pull-to-refresh on My Guides forces a check. Newer copies of trails the phone
already has (bundled, or downloaded earlier) are downloaded in the background,
one at a time. A guide that is already open keeps the data it opened with
until the hiker says otherwise: once a newer copy of its trail is installed, the
guide shows an "Updated guide data has downloaded" banner. Reload swaps the new
copy in without leaving the guide; "Not now" hides the banner until the next
update, and reopening the guide picks up the new data as before. Settings →
Guide updates → Check now runs the same forced check as pull-to-refresh, for
when you know a fix was just published.

Trails in the catalog that this build does not bundle are listed on My Guides
with a "New · downloads when opened" pill, and are fetched the first time the
guide is opened (or a shared plan for them is). After that they update like any
other trail.

On the device the copies live in `{documentDir}/trail-data/` beside a small
`state.json` (the last catalog and what is installed); see
`mobile/src/services/trail-data-updates.ts` and the pure rules in
`mobile/src/services/trail-catalog.ts`. A build with no
`EXPO_PUBLIC_TILE_BASE_URL` runs on its bundled data alone.

The full-resolution track is not downloaded by that update pass for a trail that never had one.
The phone fetches it when a GPX export first needs it (waiting up to 8 seconds, then exporting from the thinned track while the download carries on) and with the trail's Offline Maps download, and keeps it in `{documentDir}/trail-tracks/` under its catalog key (`mobile/src/services/track-file.ts`).
The file it uses is the one recorded for the copy of the trail being exported, which for an open guide is the copy on screen, not one installed since.
The live catalog's entry is the record when its `md5` is that copy: it names what is in the bucket now, where the phone's own record may name a track since republished and cleaned up.
When the catalog has moved on to a newer copy, or none has been fetched yet, the record is the phone's own (the active download's `trackMd5`, else the bundled index's).
A copy the catalog has not reached (a build newer than the last publish), an import and a community route have no full-resolution track, and the phone neither offers nor attempts a download for one.
A cached file under any other key is for another copy of the trail and is not read.
That the hiker wants a trail's track on the phone is recorded on its own, in `trail-tracks/wanted.json`: by the Offline Maps download and by an export that asks for the track, until Delete.
After every catalog check the phone brings the files in step with it (`syncTrackFiles`): a wanted trail whose installed copy names a track that is not on the phone gets it, whether the trail updated, the track was republished, or the publish caught up with an app build that was ahead of it.
A superseded file is deleted only once the file that replaces it has landed, so while the installed copy has no published track the earlier copy's file stays (unused, and deletable from Offline Maps).
A failed fetch keeps what is there and is retried at the next check.
An export that has to use the thinned track says what it is made of (its points and longest gap over the exported km) and why, as things stood when that export asked: the track downloads with the offline maps, was still downloading, could not be downloaded, did not match, the guide needs reloading after an update, or none is published for this copy.

## Publishing a waypoint fix

1. Make the fix in the source data, for example `data/trails/shikoku/` or
   `CURATED_WAYPOINTS` in `scripts/process-shikoku-caltopo.ts` followed by
   `--reapply`.
2. Rebuild:
   ```bash
   npm run build:trails && npm run build:mobile-trails
   ```
   The last line of the build log says how many trails changed content. Only
   those get a new `updatedAt`.
3. Commit the regenerated `mobile/assets/trails/` files and `index.json`, and
   get them onto `main`. The committed index must match what was published:
   the next APK bundles that index, and the `updatedAt` stamps are what stop
   phones re-downloading content they already have. Publishing from a
   committed tree also means a later publish from another checkout cannot
   quietly undo this one.
   Merging it runs the *Publish trail data* workflow (`docs/deploys.md`): its
   `plan` job is step 4, and its `publish` job, which follows with no
   reviewer, is step 5. Steps 4 and 5 below are the same by hand.
4. Dry run, and check that only the trails you expected appear:
   ```bash
   npm run publish:trail-data -- --dry-run
   ```
5. Publish. `wrangler` is a root devDependency, so `npm install` provides it and
   `npm run` puts it on `PATH`; it needs `wrangler login` or a
   `CLOUDFLARE_API_TOKEN` in the environment:
   ```bash
   npm run publish:trail-data
   ```

Checking and options:

- `npm run publish:trail-data -- --check` exits 1 and lists the differing
  trails when the live catalog does not match the local index. Use it to
  answer "did I forget to publish?", for example in CI.
- `--all` re-uploads every trail file and the catalog, even if nothing changed.
- `--force` publishes even when it would roll a trail back, drop a trail, or
  comes from a checkout the live catalog does not descend from (see below).
- `--remove <id>` (repeatable) allows this publish to drop that trail from the
  live catalog.
- `--hold <id>` (repeatable) publishes everything else and leaves that trail
  exactly as the live catalog has it: a live trail keeps its live entry and
  file (even with `--all`), and a trail that is not live yet stays out of the
  catalog. Use it for a new trail that should not reach every installed app
  yet. Pass the same `--hold` to `--check` afterwards, or it lists the held
  trail as a difference. A held id the local index does not list is refused.
- `R2_BUCKET` overrides the bucket. `TRAIL_DATA_BASE_URL` overrides where the
  live catalog is read from.

Before uploading anything, the script refuses to publish when any of these is
wrong:

- `index.json` does not match the files byte for byte. The fix is to run
  `npm run build:mobile-trails`.
- A file is not a trail the app could load. It must parse as JSON, its
  `config.id` must match its id, and it must have a `waypoints` array and a
  non-empty `track.points` array (the app refuses an empty track).
- An id is not `[A-Za-z0-9_-]{1,64}`, or it starts with `u_`. That prefix is
  reserved for trails imported on the device.
- The live catalog has a newer `updatedAt` for a trail than the local index,
  with different content: publishing would roll it back, as a publish from a
  stale checkout would. Pull and rebuild, or pass `--force` if the rollback is
  intended.
- The live catalog's `sourceCommit` (the HEAD it was published from) is not an
  ancestor of this checkout's HEAD, or is unknown to this clone: the same stale
  checkout, caught even when the bytes happen to differ. Pull and rebuild, or
  pass `--force`. Without git the check warns and continues.
- A trail in the live catalog is missing from the local `index.json`. That is
  usually a build that failed for it, not a decision, so name each trail to
  drop with `--remove <id>` (or pass `--force`).

## Tagging off-track sections

A stretch of a trail with no formed or marked track (a glacier, a gorge walked
by rock-hopping, a beach, a riverbed) is tagged in
`data/trails/<dir>/off-track.json`; the shape is in
`docs/architecture/trail-data.md`. To add one:

1. Find the evidence first: a waypoint description, a curated description, the
   trail's own description, or a source you can cite. Do not tag from memory.
   Put where it comes from in the section's `source`, and anything the
   evidence leaves uncertain (an approximate end) in its `note`.
2. Anchor both ends on main-route waypoint ids (from `data/waypoint-ids.json`
   or the generated JSON's `waypoints[].id`; a later pass is `<id>_2`), with
   `offsetKm` when the end is a known distance from one, or on a coordinate
   on the line. Use `{ "km": n }` only as a last resort: a track edit moves
   it.
3. Rebuild and commit the output:
   ```bash
   npm run build:trails && npm run build:mobile-trails
   ```
   The build prints each trail's section count and fails on an end it cannot
   place. Check the resolved km in `public/data/generated/<id>.json`
   (`offTrackSections`) against the waypoints either side.
4. Publish as for a waypoint fix (above). The field is optional, so it stays
   in `trails/v1/`: an older app build ignores it.

Te Araroa is the exception: its sections belong upstream in
[te-araroa-data](https://github.com/eamon-b/te-araroa-data), never in this
repo.

## Adding a brand-new trail

A trail published to the catalog that an app build has not bundled still
appears in that app as a downloadable guide. Any build that reads the catalog
gets it without an app update. It still needs:

- **Comments.** Add its id to `ALLOWED_TRAILS` in
  `workers/comments-api/src/validation.ts` and redeploy the comments worker.
  Until then the server rejects comment sync for it. The publish script warns
  about any id missing from the list, and `scripts/server-trail-allowlist.test.ts`
  fails until the list matches `index.json`.
- **The next APK.** Add it to the bundled asset map in
  `mobile/src/services/trail-assets.ts` so the next build ships it as a seed.
- **Offline maps.** Build and upload its tile pack
  (`npm run build:tiles -- --trail <id>`, then `npm run upload:tiles <id>`).
  The `tile-packs` check fails until the pack exists.
  A New Zealand trail can also have NZ Topo50 packs (`docs/topo50-packs.md`); Te Araroa's need a rebuild when its route leaves their corridor.
