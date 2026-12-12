/**
 * The full-resolution track of a bundled or catalog trail, on the phone.
 *
 * The app's copy of a trail is thinned to about 5,000 points, which is too
 * coarse to export for a watch or a GPS (`@lib/track-file` has the detail). The
 * points the thinning dropped are published beside the trail data, one file a
 * trail:
 *
 *   {TILE_BASE_URL}/trails/v1/{id}.track.{md5[0..12]}.json
 *
 * and fetched here when an export first needs them, or with the trail's
 * Offline Maps download, then kept at
 *
 *   {documentDir}/trail-tracks/{id}.track.{md5[0..12]}.json
 *
 * **Which file.** A track file belongs to one copy of the trail: the build that
 * wrote the trail file wrote it too, and recorded its md5 and size next to the
 * trail's own (`trackMd5`, `trackBytes` in the bundled index and in the
 * catalog). So the file to use is the one recorded for the copy of the trail
 * being exported ({@link trackFileRef}), and a cached file under any other
 * name is for another copy and is not read. The live catalog's record wins
 * over the phone's own: the track can be republished for an unchanged trail
 * file, and the old key is then deleted from the bucket. A copy with no
 * published track — an import, a community route, a build newer than the last
 * publish — has no full-resolution track; the caller exports from the thinned
 * one and shows what that is made of (`trackFidelity`).
 *
 * {@link syncTrackFiles} keeps what is cached in step with the copies in use:
 * after a trail update it fetches the new copy's track for a trail that had
 * one cached, and deletes the files no copy in use names.
 *
 * The file on disk is whole or absent: it is downloaded to a `.part`, checked
 * (size, MD5, shape) and only then renamed into place.
 */

import { Directory, File, Paths } from 'expo-file-system';

import { parseTrackFile, withFullTrack, type TrailTrackFile } from '@lib/track-file';
import { useTrackFileStore } from '../state/track-file-store';
import type { TrailJson } from './trail-assets';
import { isCatalogTrailId, isNewer, trackCatalogKey, type TrailVersionInfo } from './trail-catalog';
import {
  activeDownload,
  bundledVersions,
  catalogEntry,
  hasCatalog,
  trailDataBaseUrl,
  trailDataVersion,
} from './trail-data-updates';

const PART_SUFFIX = '.part';

/** The published track file for the copy of a trail the app reads now. */
export interface TrackFileRef {
  /** Object key under `trails/v1/`, and the file's name on disk. */
  key: string;
  md5: string;
  bytes: number;
}

export type TrackFileStatus =
  /** No full-resolution track is published for this copy of the trail. */
  | { state: 'unavailable' }
  /** Published, not on the phone. */
  | { state: 'available'; bytes: number }
  /** On the phone. */
  | { state: 'cached'; bytes: number };

/** A track download that arrived but is not the file the catalog describes. */
export class TrackFileIntegrityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TrackFileIntegrityError';
  }
}

export function trackFilesRoot(): Directory {
  return new Directory(Paths.document, 'trail-tracks');
}

function refOf(trailId: string, record: TrailVersionInfo): TrackFileRef | null {
  if (!record.trackMd5 || !record.trackBytes) return null;
  return {
    key: trackCatalogKey(trailId, record.trackMd5),
    md5: record.trackMd5,
    bytes: record.trackBytes,
  };
}

/**
 * The published track file for one copy of a trail, or null when that copy has
 * none. `trailMd5` names the copy (the trail file's md5); absent, it is the
 * copy the app reads now. An open guide passes the copy it is showing, which
 * stays the older one until the hiker reloads after an update.
 *
 * - The last catalog describes this copy: its record is the answer, track or
 *   no track. It is what is in the bucket now, where the phone's own record
 *   (the bundled index, or a download's) may name a track since republished.
 * - The catalog has an older copy, or a catalog has been fetched and does not
 *   list the trail: this copy was never published, so it has no track.
 * - The catalog has moved on to a newer copy, or none has been fetched yet:
 *   the phone's own record of this copy, which was published once.
 */
export function trackFileRef(trailId: string, trailMd5?: string | null): TrackFileRef | null {
  if (!isCatalogTrailId(trailId)) return null;
  const version = trailMd5 ?? trailDataVersion(trailId);
  if (!version) return null;
  const own = [activeDownload(trailId), bundledVersions().get(trailId)].find(
    (record) => record?.md5 === version,
  );
  const published = catalogEntry(trailId);
  if (published?.md5 === version) return refOf(trailId, published);
  if (!own) return null;
  if (published ? isNewer(own, published) : hasCatalog()) return null;
  return refOf(trailId, own);
}

function cachedFile(ref: TrackFileRef): File {
  return new File(trackFilesRoot(), ref.key);
}

/**
 * Whether the phone has, can fetch, or cannot have the full-resolution track
 * of a trail (`trailMd5`: of that copy of it, as for {@link trackFileRef}).
 */
export function trackFileStatus(trailId: string, trailMd5?: string | null): TrackFileStatus {
  const ref = trackFileRef(trailId, trailMd5);
  if (!ref) return { state: 'unavailable' };
  if (cachedFile(ref).exists) return { state: 'cached', bytes: ref.bytes };
  // No base URL in this build: there is nowhere to fetch it from.
  return trailDataBaseUrl() ? { state: 'available', bytes: ref.bytes } : { state: 'unavailable' };
}

/** Every file on disk that is some version of this trail's track (or a part of one). */
function filesOf(trailId: string): File[] {
  const root = trackFilesRoot();
  if (!root.exists) return [];
  // A trail id has no dot, so the prefix cannot match another trail's files.
  const prefix = `${trailId}.track.`;
  return root
    .list()
    .filter((item): item is File => item instanceof File && item.name.startsWith(prefix));
}

/**
 * Remove a trail's cached track file (every version). Never throws: a file
 * that will not delete is wasted space.
 */
export function deleteTrackFile(trailId: string): void {
  let removed = false;
  try {
    for (const file of filesOf(trailId)) {
      file.delete();
      removed = true;
    }
  } catch (err) {
    console.warn(`[track-file] could not delete the track of ${trailId}`, err);
  }
  forget(trailId);
  if (removed) useTrackFileStore.getState().bump();
}

/** Drop what is held in memory of a trail's track. */
function forget(trailId: string): void {
  if (memo?.trailId === trailId) memo = null;
  if (parsed?.trailId === trailId) parsed = null;
}

const inFlight = new Map<string, Promise<void>>();

/**
 * Download the full-resolution track for the copy of the trail in use
 * (`trailMd5`: for that copy of it, as for {@link trackFileRef}).
 * Single-flight per trail; resolves once the file is on disk (at once when it
 * already is). Throws when this copy has no published track, the build has no
 * data URL, or the download or any of its checks fails — nothing is left
 * behind in that case, and an earlier version on disk is untouched.
 */
export function downloadTrackFile(trailId: string, trailMd5?: string | null): Promise<void> {
  const running = inFlight.get(trailId);
  if (running) return running;
  const ref = trackFileRef(trailId, trailMd5);
  if (!ref) {
    return Promise.reject(new Error('No full-resolution track is published for this trail.'));
  }
  if (cachedFile(ref).exists) return Promise.resolve();
  const store = useTrackFileStore.getState();
  store.setDownloading(trailId, true);
  const run = doDownload(trailId, ref).finally(() => {
    inFlight.delete(trailId);
    useTrackFileStore.getState().setDownloading(trailId, false);
  });
  inFlight.set(trailId, run);
  return run;
}

async function doDownload(trailId: string, ref: TrackFileRef): Promise<void> {
  const baseUrl = trailDataBaseUrl();
  if (!baseUrl) throw new Error('Trail downloads are not configured in this build.');

  const root = trackFilesRoot();
  if (!root.exists) root.create({ intermediates: true, idempotent: true });
  const part = new File(root, `${ref.key}${PART_SUFFIX}`);
  if (part.exists) part.delete();

  try {
    await File.downloadFileAsync(`${baseUrl}/${ref.key}`, part, { idempotent: true });
    const info = part.info();
    if (info.size !== ref.bytes) {
      throw new TrackFileIntegrityError(
        `Size mismatch: expected ${ref.bytes} bytes, got ${info.size ?? 0}`,
      );
    }
    const md5 = await part.digest('MD5').catch(() => '');
    if (md5.toLowerCase() !== ref.md5) throw new TrackFileIntegrityError('Checksum mismatch');
    let json: unknown;
    try {
      json = JSON.parse(await part.text());
    } catch {
      throw new TrackFileIntegrityError('The downloaded file is not JSON');
    }
    if (!parseTrackFile(json, trailId)) {
      throw new TrackFileIntegrityError("The downloaded file is not this trail's track");
    }
    const dest = new File(root, ref.key);
    if (dest.exists) dest.delete();
    part.rename(ref.key);
  } catch (err) {
    if (part.exists) part.delete();
    throw err;
  }

  // The new file is in place; the ones no copy in use names can go.
  sweep(trailId, new Set([ref.key]));
  useTrackFileStore.getState().bump();
}

/**
 * Delete a trail's cached files other than `keep` and the installed copy's.
 * True when something went. Best effort: what will not delete is left for the
 * next pass.
 */
function sweep(trailId: string, keep: Set<string>): boolean {
  const installed = trackFileRef(trailId);
  if (installed) keep.add(installed.key);
  let removed = false;
  try {
    for (const file of filesOf(trailId)) {
      if (keep.has(file.name)) continue;
      file.delete();
      removed = true;
    }
  } catch {
    // Left for the next pass.
  }
  if (removed && parsed?.trailId === trailId && !keep.has(parsed.key)) forget(trailId);
  return removed;
}

/**
 * Bring the cached track files in step with the copies of the trails in use:
 * for every trail with a file on the phone, fetch the installed copy's track
 * when that is not the one cached (an over-the-air update replaced the trail
 * and its track with it — the hiker who downloaded it for no signal still has
 * one), and delete the files that copy does not name. Called after each trail
 * data check. Never throws; a failed download leaves the old file for the next
 * pass to retry, and resolves with the trail ids whose track it fetched.
 */
export async function syncTrackFiles(): Promise<string[]> {
  const ids = new Set<string>();
  try {
    const root = trackFilesRoot();
    if (!root.exists) return [];
    for (const item of root.list()) {
      const at = item.name.indexOf('.track.');
      if (item instanceof File && at > 0) ids.add(item.name.slice(0, at));
    }
  } catch {
    return [];
  }
  const fetched: string[] = [];
  let removed = false;
  for (const trailId of ids) {
    const ref = trackFileRef(trailId);
    if (ref && !cachedFile(ref).exists && trailDataBaseUrl()) {
      try {
        // Lands, then sweeps the superseded file itself.
        await downloadTrackFile(trailId);
        fetched.push(trailId);
      } catch (err) {
        console.warn(`[track-file] could not refresh the track of ${trailId}`, err);
      }
      continue;
    }
    // Nothing to fetch: what is cached is current, or this copy has no track.
    // A download in flight owns its `.part` file and sweeps when it lands.
    if (!inFlight.has(trailId) && sweep(trailId, new Set())) removed = true;
  }
  if (removed) useTrackFileStore.getState().bump();
  return fetched;
}

/** The last file read and checked, so an export pressed again does not parse megabytes again. */
let parsed: { trailId: string; key: string; file: TrailTrackFile } | null = null;

/**
 * The cached track file for a copy of the trail (`trailMd5`, as for
 * {@link trackFileRef}), parsed and checked; null when it is not on the phone.
 * A file that no longer reads as a track is deleted, so the next download
 * replaces it.
 */
export async function readTrackFile(
  trailId: string,
  trailMd5?: string | null,
): Promise<TrailTrackFile | null> {
  const ref = trackFileRef(trailId, trailMd5);
  if (!ref) return null;
  const file = cachedFile(ref);
  if (!file.exists) return null;
  if (parsed && parsed.trailId === trailId && parsed.key === ref.key) return parsed.file;
  try {
    const read = parseTrackFile(JSON.parse(await file.text()), trailId);
    if (read) {
      parsed = { trailId, key: ref.key, file: read };
      return read;
    }
  } catch {
    // Fall through: unreadable is treated as damaged.
  }
  try {
    if (file.exists) file.delete();
  } catch {
    // Left for the next download.
  }
  forget(trailId);
  useTrackFileStore.getState().bump();
  return null;
}

/** The last full-resolution trail built, kept so an export pressed twice builds it once. */
let memo: { trailId: string; key: string; base: TrailJson; full: TrailJson } | null = null;

export interface FullResolutionOptions {
  /**
   * Fetch the track file when it is not on the phone, waiting at most this
   * long (ms) for it. Past that the download carries on in the background for
   * the next export and this one gets null. Absent: only a cached file is used.
   */
  downloadWithinMs?: number;
  /**
   * The md5 of the copy of the trail `baseTrail` is (an open guide's
   * `dataVersion`). Absent: the copy the app reads now. Passing it is what
   * keeps a newer copy's track off a guide still showing the older one.
   */
  trailMd5?: string | null;
}

/**
 * `baseTrail` (the trail as stored: NOBO, no alternate spliced in, the hiker's
 * own waypoints placed or not) with its full-resolution track laid over it
 * (`withFullTrack`), or null when there is none to lay: not published for this
 * copy, not on the phone (and not fetched in time), or not matching the trail.
 * Null is not an error — the caller exports from `baseTrail` as it is and says
 * what that track is made of.
 *
 * The result is the same object for the same `baseTrail` and file, so caches
 * keyed on the trail object (`planRouteOf`) hold.
 */
export async function fullResolutionTrail(
  trailId: string,
  baseTrail: TrailJson,
  options: FullResolutionOptions = {},
): Promise<TrailJson | null> {
  const ref = trackFileRef(trailId, options.trailMd5);
  if (!ref) return null;
  if (memo && memo.trailId === trailId && memo.key === ref.key && memo.base === baseTrail) {
    return memo.full;
  }
  if (!cachedFile(ref).exists) {
    if (options.downloadWithinMs === undefined || !trailDataBaseUrl()) return null;
    const arrived = await withinMs(
      downloadTrackFile(trailId, options.trailMd5),
      options.downloadWithinMs,
    );
    // Single-flight: a download already running may be for another copy.
    if (!arrived || !cachedFile(ref).exists) return null;
  }
  const file = await readTrackFile(trailId, options.trailMd5);
  if (!file) return null;
  const full = withFullTrack(baseTrail, file);
  if (!full) return null;
  memo = { trailId, key: ref.key, base: baseTrail, full };
  return full;
}

/** Whether `work` finished, successfully, within `ms`. A failure is false, not a throw. */
function withinMs(work: Promise<void>, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), ms);
    work.then(
      () => {
        clearTimeout(timer);
        resolve(true);
      },
      () => {
        clearTimeout(timer);
        resolve(false);
      },
    );
  });
}

/** Test seam: forget in-flight downloads and the built trail. */
export function resetTrackFilesForTests(): void {
  inFlight.clear();
  memo = null;
  parsed = null;
}
