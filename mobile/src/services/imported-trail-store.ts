/**
 * On-disk store for user-imported GPX trails.
 *
 * Layout mirrors the tiles pattern — **disk is truth, SQLite is the view**:
 *
 *   {documentDir}/trails/{id}.json   the full ProcessedTrail/TrailJson payload
 *   imported_trails row              name / length / counts, for cheap listing
 *
 * A full-resolution track is hundreds of kilobytes; that never belongs in a
 * SQLite row (Tracknotes deliberately has no `trails` table — bundled trail
 * content is a Metro `require()` map, imported trail content is a file here).
 *
 * Write/delete ordering is chosen so a crash mid-operation leaves the recoverable
 * state, never a broken guide:
 *   - save:   FILE first, ROW second — a torn save leaves an orphan file, which
 *             is invisible to the UI and overwritten by the next import of the
 *             same content (the id is a content hash).
 *   - delete: ROW first, FILE second — a torn delete leaves an orphan file, not
 *             a listed guide whose data is gone.
 * The file itself is replaced, never written over ({@link writeTrailFile}):
 * re-importing a guide, or adding places to it, touches the only copy there is.
 * The reverse orderings would produce a registry row pointing at nothing, i.e.
 * a guide that lists fine and then fails to open.
 */

import { Directory, File, Paths } from 'expo-file-system';
import { slimPoi } from '@lib/poi-display';
import type { TrailPOI } from '@lib/trail-types';

import type { SqlDatabase } from '../db/sql-database';
import {
  deleteImportedTrail,
  upsertImportedTrail,
  type ImportedTrail,
} from '../db/imported-trails-repo';
import { deleteLocalTrailData } from './local-trail-data';
import type { TrailJson } from './trail-assets';

/** Root directory for imported trail JSON: {documentDir}/trails/ */
export function importedTrailsRoot(): Directory {
  return new Directory(Paths.document, 'trails');
}

/**
 * The only id shape allowed to become a path.
 *
 * Trail ids reach this module from two places: `@lib/gpx-import`, which mints
 * `u_<base36>`, and `@lib/trail-handoff`, which reads a `.tracknotes.json` that
 * arrived from a share sheet — i.e. from whoever sent it. That parser already
 * re-mints anything which is not a well-formed `u_` id, so this is the second
 * lock on the same door: the id is interpolated straight into a file name, and
 * a `..` or a `/` in it would write outside {documentDir}/trails.
 */
const SAFE_TRAIL_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Path to one imported trail's JSON: {documentDir}/trails/{id}.json */
export function importedTrailFile(id: string): File {
  if (!SAFE_TRAIL_ID.test(id)) {
    throw new Error(`Refusing to use "${id}" as a trail file name.`);
  }
  return new File(importedTrailsRoot(), `${id}.json`);
}

/** Where a trail's JSON is written before it takes the live file's place. */
function trailTempFile(id: string): File {
  return new File(importedTrailsRoot(), `${id}.json.tmp`);
}

/**
 * Write a trail's JSON beside the live file, then put it in its place.
 * `writeSync` truncates before it writes, so on a full phone (or an app killed
 * part-way) writing over the live file would leave a guide that lists and does
 * not open. Until the new copy is complete the old one is untouched, and a stop
 * between the delete and the rename leaves a complete temp file, which
 * {@link readImportedTrail} falls back to.
 */
function writeTrailFile(id: string, trail: TrailJson): void {
  const live = importedTrailFile(id);
  // An earlier swap was cut short, and the temp file is the only copy: finish it
  // before that name is written over.
  if (!live.exists && trailTempFile(id).exists) trailTempFile(id).rename(`${id}.json`);
  const temp = trailTempFile(id);
  try {
    if (temp.exists) temp.delete();
    temp.writeSync(JSON.stringify(trail));
  } catch (err) {
    // A torn copy is only wasted space, on a phone that has just run out of it.
    try {
      if (temp.exists) temp.delete();
    } catch {
      // The write's own error is the one worth reporting.
    }
    throw err;
  }
  if (live.exists) live.delete();
  temp.rename(`${id}.json`);
}

/** Data-quality facts recorded on the registry row at import time. */
export interface ImportedTrailMeta {
  /** False when the source GPX carried no usable `<ele>` data. */
  hasElevation: boolean;
  /** Full-resolution track point count. */
  pointCount: number;
  /** Waypoint count. */
  waypointCount: number;
}

/**
 * Persist an imported trail: JSON to disk, then its registry row.
 *
 * Identity (`id`, `name`, `shortName`, `lengthKm`) is read off the trail's own
 * `config` — the importer is the single place that mints those, so the registry
 * can never disagree with the file it describes.
 */
export async function saveImportedTrail(
  db: SqlDatabase,
  trail: TrailJson,
  meta: ImportedTrailMeta,
): Promise<void> {
  const root = importedTrailsRoot();
  if (!root.exists) root.create({ intermediates: true, idempotent: true });

  // A `.tracknotes.json` handoff arrives with every tag the OSM mapper wrote —
  // twenty on a single element is ordinary — so slim POIs to the keys the UI
  // reads before they take up permanent residence on the device. Bundled trails
  // are slimmed by `build-mobile-trails.ts`; this is the same pass for the
  // import path. An absent `pois` stays absent: it means "never fetched", and
  // an empty array would read as "searched and found nothing". Except over a
  // guide already here: the same file has the same id and so the same track, and
  // the places its on-phone search found are still beside it.
  const pois = trail.pois?.map(slimPoi) ?? (await readImportedTrail(trail.config.id))?.pois;
  const payload = pois ? { ...trail, pois } : trail;

  // Replaces the file of an earlier import of the same content.
  writeTrailFile(trail.config.id, payload);

  await upsertImportedTrail(db, {
    id: trail.config.id,
    name: trail.config.name,
    shortName: trail.config.shortName,
    lengthKm: trail.config.lengthKm,
    hasElevation: meta.hasElevation,
    pointCount: meta.pointCount,
    waypointCount: meta.waypointCount,
  });
}

/**
 * Replace (or, with `null`, remove) an imported trail's OpenStreetMap POIs.
 *
 * The on-phone Overpass search (`features/import/poi-search.ts`) writes its
 * result here. The file is re-read rather than written from the copy the
 * search started with: a search takes minutes, and only `pois` is this
 * function's to change. POIs are slimmed with the same `slimPoi` the import
 * path and the bundled build use (a no-op on already-slim ones). `[]` is kept
 * as `[]`: "searched, nothing here" — `null` deletes the key, back to "never
 * searched". The registry row holds no POI facts, so only the file moves.
 *
 * Returns the trail as written, or null when the file is gone or unreadable
 * (the guide was deleted mid-search) — nothing is written then.
 */
export async function saveImportedTrailPois(
  id: string,
  pois: TrailPOI[] | null,
): Promise<TrailJson | null> {
  const current = await readImportedTrail(id);
  if (!current) return null;
  const next: TrailJson = { ...current };
  if (pois === null) {
    delete next.pois;
  } else {
    next.pois = pois.map(slimPoi);
  }
  writeTrailFile(id, next);
  return next;
}

/**
 * Read an imported trail's JSON from disk.
 *
 * Returns null for a missing OR unparseable file rather than throwing: a torn
 * write and a deleted file are the same thing to every caller (show
 * "not found"), and a guide screen crashing on malformed JSON would be strictly
 * worse than the empty state. An id that isn't path-safe is "no such trail" too
 * — `loadTrail` is reached with a raw route param, which nothing has vetted.
 */
export async function readImportedTrail(id: string): Promise<TrailJson | null> {
  let live: File;
  try {
    live = importedTrailFile(id);
  } catch {
    return null;
  }
  // The temp file is only ever the sole copy, and then a whole one: see
  // writeTrailFile.
  const file = live.exists ? live : trailTempFile(id);
  if (!file.exists) return null;
  try {
    return JSON.parse(await file.text()) as TrailJson;
  } catch {
    return null;
  }
}

/**
 * Delete an imported trail and everything local that referenced it.
 *
 * Registry row + the manual SQL cascade first (one transaction, see
 * `imported-trails-repo`), then the JSON file, then the rest of the guide's
 * local state — plan, cached stores, pace/hours, direction, the "Hiking now"
 * pin — through `local-trail-data.deleteLocalTrailData` (whose SQL pass finds
 * nothing left by then but the plan).
 *
 * The plan is HARD-deleted rather than tombstoned: an imported trail's plan is
 * local-only (its `u_` id is never sent to the server, exactly as its comments
 * are not), so there is nothing for a tombstone to tell anyone.
 *
 * Deleting a bundled trail id is a no-op on the file/registry side (there is no
 * row and no file), so callers don't have to pre-check the source.
 */
export async function deleteImportedTrailEverywhere(db: SqlDatabase, id: string): Promise<void> {
  await deleteImportedTrail(db, id);

  for (const file of [importedTrailFile(id), trailTempFile(id)]) {
    if (file.exists) file.delete();
  }

  await deleteLocalTrailData(db, id);
}

export type { ImportedTrail };
