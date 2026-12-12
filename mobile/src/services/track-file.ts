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
 * catalog). So the file to use is the one named by the record of the copy the
 * app reads now ({@link trackFileRef}), and a cached file under any other name
 * is for another copy and is not read. A copy with no such record — an import,
 * a community route, a build newer than the last publish — has no
 * full-resolution track; the caller exports from the thinned one and shows what
 * that is made of (`trackFidelity`).
 *
 * The file on disk is whole or absent: it is downloaded to a `.part`, checked
 * (size, MD5, shape) and only then renamed into place.
 */

import { Directory, File, Paths } from 'expo-file-system';

import { parseTrackFile, withFullTrack, type TrailTrackFile } from '@lib/track-file';
import { useTrackFileStore } from '../state/track-file-store';
import type { TrailJson } from './trail-assets';
import { isCatalogTrailId, trackCatalogKey, type TrailVersionInfo } from './trail-catalog';
import {
  activeDownload,
  bundledVersions,
  catalogEntry,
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

/**
 * The track file built with the copy of the trail in use, or null when that
 * copy has none on record. The record is the active download's, else the
 * bundled index's, else the last catalog's — each only when it describes
 * exactly the copy in use (the same trail-file md5).
 */
export function trackFileRef(trailId: string): TrackFileRef | null {
  if (!isCatalogTrailId(trailId)) return null;
  const version = trailDataVersion(trailId);
  if (!version) return null;
  const records: (TrailVersionInfo | null | undefined)[] = [
    activeDownload(trailId),
    bundledVersions().get(trailId),
    catalogEntry(trailId),
  ];
  for (const record of records) {
    if (!record || record.md5 !== version) continue;
    if (!record.trackMd5 || !record.trackBytes) continue;
    return {
      key: trackCatalogKey(trailId, record.trackMd5),
      md5: record.trackMd5,
      bytes: record.trackBytes,
    };
  }
  return null;
}

function cachedFile(ref: TrackFileRef): File {
  return new File(trackFilesRoot(), ref.key);
}

/** Whether the phone has, can fetch, or cannot have this trail's full-resolution track. */
export function trackFileStatus(trailId: string): TrackFileStatus {
  const ref = trackFileRef(trailId);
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
  if (memo?.trailId === trailId) memo = null;
  if (removed) useTrackFileStore.getState().bump();
}

const inFlight = new Map<string, Promise<void>>();

/**
 * Download the full-resolution track for the copy of the trail in use.
 * Single-flight per trail; resolves once the file is on disk (at once when it
 * already is). Throws when this copy has no published track, the build has no
 * data URL, or the download or any of its checks fails — nothing is left
 * behind in that case, and an earlier version on disk is untouched.
 */
export function downloadTrackFile(trailId: string): Promise<void> {
  const running = inFlight.get(trailId);
  if (running) return running;
  const ref = trackFileRef(trailId);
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

  // The new file is in place; versions for earlier copies of the trail can go.
  try {
    for (const file of filesOf(trailId)) if (file.name !== ref.key) file.delete();
  } catch {
    // Left for the next download or delete.
  }
  useTrackFileStore.getState().bump();
}

/**
 * The cached track file for the copy of the trail in use, parsed and checked;
 * null when it is not on the phone. A file that no longer reads as a track is
 * deleted, so the next download replaces it.
 */
export async function readTrackFile(trailId: string): Promise<TrailTrackFile | null> {
  const ref = trackFileRef(trailId);
  if (!ref) return null;
  const file = cachedFile(ref);
  if (!file.exists) return null;
  try {
    const parsed = parseTrackFile(JSON.parse(await file.text()), trailId);
    if (parsed) return parsed;
  } catch {
    // Fall through: unreadable is treated as damaged.
  }
  deleteTrackFile(trailId);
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
}

/**
 * `baseTrail` (the trail as stored: NOBO, no alternate spliced in) with its
 * full-resolution track laid over it (`withFullTrack`), or null when there is
 * none to lay: not published for this copy, not on the phone (and not fetched
 * in time), or not matching the trail. Null is not an error — the caller
 * exports from `baseTrail` as it is and says what that track is made of.
 *
 * The result is the same object for the same `baseTrail` and file, so caches
 * keyed on the trail object (`planRouteOf`) hold.
 */
export async function fullResolutionTrail(
  trailId: string,
  baseTrail: TrailJson,
  options: FullResolutionOptions = {},
): Promise<TrailJson | null> {
  const ref = trackFileRef(trailId);
  if (!ref) return null;
  if (memo && memo.trailId === trailId && memo.key === ref.key && memo.base === baseTrail) {
    return memo.full;
  }
  if (!cachedFile(ref).exists) {
    if (options.downloadWithinMs === undefined || !trailDataBaseUrl()) return null;
    const arrived = await withinMs(downloadTrackFile(trailId), options.downloadWithinMs);
    if (!arrived) return null;
  }
  const file = await readTrackFile(trailId);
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
}
