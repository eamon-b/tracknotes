/**
 * Tile download and management service.
 *
 * Handles downloading MBTiles files from a server, tracking what's on disk,
 * building MapLibre style JSON with correct mbtiles:// source URLs and
 * local glyph paths, and cleaning up downloaded tiles.
 */
import { Platform } from 'react-native';
import { DownloadTask, File, Directory, Paths } from 'expo-file-system';
import { Asset } from 'expo-asset';
import { openDatabaseAsync } from 'expo-sqlite';
import type { TileManifest } from '@lib/types';
import { buildBasemapStyle, type BasemapFonts, type BasemapSources } from '@lib/basemap-style';
// Type-only (erased at build): the map's palette vocabulary lives with the rest
// of the map cartography, and map-style already takes TileStatusState from here.
import type { MapTheme } from '../features/map/map-style';
import {
  BASE_MIN_ZOOM,
  CANOPY_MAX_ZOOM,
  CANOPY_MIN_ZOOM,
  CONTOUR_MIN_ZOOM,
  CORRIDOR_MAX_ZOOM,
} from './corridor-tiles';
import { startDeadline } from './request-deadline';
import {
  PACK_KIND_FILES,
  OPTIONAL_TILE_FILES,
  packFilesOf,
  packKindOf,
  type TileFileName,
  type TilePackKind,
  tilesRoot,
  trailTilesDir,
  fontsRoot,
  uriToPath,
  manifestFile,
  nextTileFileName,
  isTileFileName,
} from './tile-paths';

export type { TileFileName, TilePackKind };

// ---------------------------------------------------------------------------
// Pack file names
// ---------------------------------------------------------------------------

/**
 * The manifest as saved on device: the server's manifest plus a record of the
 * names its files actually landed under.
 *
 * `localNames` is written here and never published by the server — see
 * {@link nextTileFileName} for why each promotion picks a new name. Packs
 * downloaded before that, and manifest-less legacy packs, have no `localNames`;
 * every reader below falls back to the plain logical name, so those keep
 * working untouched and without a re-download.
 */
export type StoredManifest = TileManifest & {
  localNames?: Record<string, string>;
  /**
   * The newest on-disk name each logical file has had, live or not. A file a
   * rebuild left out (the contours of a now base-only corridor pack) drops out
   * of `localNames` but stays here, so its next generation still counts up
   * from the last path MapLibre may hold open (#45) instead of restarting at 1.
   */
  generations?: Record<string, string>;
  /** Present only on a corridor pack built on the phone (`corridor-pack`). */
  corridor?: CorridorPackRecord;
};

/**
 * What a corridor pack records about how it was built — see
 * `services/corridor-pack`. Its manifest is written on the phone, never fetched.
 */
export interface CorridorPackRecord {
  /** Corridor half-width the hiker chose, in km either side of the route. */
  bufferKm: number;
  /** Geometry fingerprint of the route the tiles were chosen from. */
  sourceVersion: string;
  /** ISO time the pack was promoted. */
  builtAt: string;
  /**
   * False when the corridor held no contour tiles at all (the worker answered
   * every one empty): the pack is then base-only by design, `manifest.files`
   * lists base.mbtiles alone, and the map renders without contours rather than
   * reporting them dropped.
   */
  contours: boolean;
  /** Tiles stored across the pack's files. */
  tileCount: number;
}

/** Read a trail's saved manifest, or null when it is absent or unreadable. */
export function readStoredManifest(trailId: string): StoredManifest | null {
  // Guarded end to end, existence probe included: this runs for ids that were
  // never downloaded and may never be downloadable (a user-imported `u_` guide
  // has no pack of its own), and "no pack on disk" has to be an answer, never a
  // throw into the caller's render.
  try {
    const mf = manifestFile(trailId);
    if (!mf.exists) return null;
    return JSON.parse(mf.textSync()) as StoredManifest;
  } catch {
    return null;
  }
}

/** On-disk names of a pack's files, keyed by logical name: only its kind's files. */
export type PackFileNames = Partial<Record<TileFileName, string>>;

/** On-disk name for each of `files`, per a (possibly absent) manifest. */
function resolveFileNames(
  manifest: StoredManifest | null,
  files: readonly TileFileName[],
): PackFileNames {
  const names: PackFileNames = {};
  for (const name of files) names[name] = manifest?.localNames?.[name] ?? name;
  return names;
}

/** A pack file's on-disk name: its recorded generation, else the logical name. */
function diskName(names: PackFileNames, name: TileFileName): string {
  return names[name] ?? name;
}

/**
 * On-disk names for a trail's tile files, keyed by logical name.
 *
 * The logical names (`base.mbtiles`, `contours.mbtiles`) stay the vocabulary of
 * the manifest, the progress callbacks and the UI; only the bytes on disk carry
 * a generation suffix.
 */
export function packFileNames(trailId: string): PackFileNames {
  return resolveFileNames(readStoredManifest(trailId), packFilesOf(trailId));
}

// ---------------------------------------------------------------------------
// Font glyph provisioning
// ---------------------------------------------------------------------------

/**
 * PBF glyph ranges bundled in the app binary.
 *
 * These are pre-downloaded via `npm run fetch:fonts` and live in
 * mobile/assets/fonts/Open Sans Regular/*.pbf.  At runtime we copy them
 * to {documentDir}/fonts/Open Sans Regular/ so that MapLibre can reference
 * them with a file:// glyphs URL.
 */
const GLYPH_RANGES = [
  '0-255',
  '256-511',
  '512-767',
  '768-1023',
  '7680-7935',
  '8192-8447',
  '8448-8703',
] as const;

/* eslint-disable @typescript-eslint/no-require-imports */
const GLYPH_ASSETS: Record<string, number> = {
  '0-255': require('../../assets/fonts/Open Sans Regular/0-255.pbf'),
  '256-511': require('../../assets/fonts/Open Sans Regular/256-511.pbf'),
  '512-767': require('../../assets/fonts/Open Sans Regular/512-767.pbf'),
  '768-1023': require('../../assets/fonts/Open Sans Regular/768-1023.pbf'),
  '7680-7935': require('../../assets/fonts/Open Sans Regular/7680-7935.pbf'),
  '8192-8447': require('../../assets/fonts/Open Sans Regular/8192-8447.pbf'),
  '8448-8703': require('../../assets/fonts/Open Sans Regular/8448-8703.pbf'),
};
/* eslint-enable @typescript-eslint/no-require-imports */

let _glyphsProvisioned = false;

/**
 * Copy bundled PBF glyph files to the document directory so MapLibre
 * can load them offline.  Safe to call multiple times — skips if already done.
 *
 * Returns the filesystem path to the fonts root (no trailing slash).
 */
export async function provisionGlyphs(): Promise<string> {
  const destDir = new Directory(fontsRoot(), 'Open Sans Regular');

  if (!_glyphsProvisioned) {
    // Ensure directory tree exists
    const root = fontsRoot();
    if (!root.exists) root.create();
    if (!destDir.exists) destDir.create();

    for (const range of GLYPH_RANGES) {
      const destFile = new File(destDir, `${range}.pbf`);
      if (destFile.exists && (destFile.size ?? 0) > 100) continue;

      const asset = Asset.fromModule(GLYPH_ASSETS[range]);
      await asset.downloadAsync();
      if (asset.localUri) {
        const src = new File(asset.localUri);
        // expo-file-system 56 made File.copy() async (copySync() is the old
        // behaviour). Left unawaited, MapLibre could be pointed at a glyph
        // directory whose .pbf files are still being written.
        await src.copy(destFile);
      }
    }

    // Create empty PBF files for all glyph ranges not covered by bundled fonts.
    // Offline tiles may contain CJK or other non-Latin text in place names;
    // without these fallback files MapLibre errors with "Failed to load glyph range".
    // An empty file is a valid protobuf meaning "no glyphs in this range".
    const emptyPbf = new Uint8Array(0);
    for (let start = 0; start < 65536; start += 256) {
      const range = `${start}-${start + 255}`;
      const file = new File(destDir, `${range}.pbf`);
      if (!file.exists) {
        file.writeSync(emptyPbf);
      }
    }

    _glyphsProvisioned = true;
  }

  return uriToPath(fontsRoot().uri);
}

// ---------------------------------------------------------------------------
// Tile file status
// ---------------------------------------------------------------------------

export interface TileFileStatus {
  name: TileFileName;
  exists: boolean;
  sizeBytes: number;
}

/**
 * Tri-state offline-tile readiness:
 * - `complete` — all tiles present and, when a manifest with expected sizes is
 *   available, every file's on-disk size matches. Safe to report "Offline maps ✓".
 * - `partial`  — some tiles present but the set is incomplete, or a file's size
 *   does not match the manifest (e.g. a download killed mid-file leaves a
 *   truncated file). NOT safe to use offline; the UI should offer re-download.
 * - `absent`   — no tiles on disk.
 */
export type TileStatusState = 'complete' | 'partial' | 'absent';

export interface TrailTileStatus {
  trailId: string;
  files: TileFileStatus[];
  /** Convenience flag equal to `state === 'complete'`. */
  complete: boolean;
  /** Tri-state readiness (see TileStatusState). */
  state: TileStatusState;
  totalSizeBytes: number;
  /** Version string from downloaded manifest, if available */
  version?: string;
}

/**
 * Check on-disk status for a trail's tiles.
 *
 * When a manifest is present the actual file sizes are verified against the
 * manifest's expected sizes. A truncated or missing file reports `partial`
 * rather than a false-positive `complete`. Tiles with no manifest fall back to
 * a presence heuristic.
 *
 * Only the pack kind's own files are inspected (`packFilesOf`: base and
 * contours for a vector pack, topo50 for a raster one), so in-flight `.part`
 * downloads never contribute to the reported state or to totalSizeBytes.
 */
export function getTrailTileStatus(trailId: string): TrailTileStatus {
  const dir = trailTilesDir(trailId);

  // The manifest is read first because, as well as the version and the expected
  // sizes, it is what names the files on disk (see packFileNames).
  const manifest = readStoredManifest(trailId);
  const packFiles = packFilesOf(trailId);
  const diskNames = resolveFileNames(manifest, packFiles);

  const files: TileFileStatus[] = packFiles
    .map((name) => {
      try {
        const file = new File(dir, diskName(diskNames, name));
        if (file.exists) {
          return { name, exists: true, sizeBytes: file.size ?? 0 };
        }
      } catch {
        // file doesn't exist
      }
      return { name, exists: false, sizeBytes: 0 };
      // An optional file is listed only when the pack has it.
    })
    .filter((f) => f.exists || !OPTIONAL_TILE_FILES.has(f.name));

  const totalSizeBytes = files.reduce((sum, f) => sum + f.sizeBytes, 0);
  const anyPresent = files.some((f) => f.exists && f.sizeBytes > 0);

  // A base-only corridor pack (no contour tiles existed along the route) is
  // complete without contours.mbtiles; every other pack needs all its kind's
  // files. An optional file (canopy) is never needed: packs from before it have
  // none, and the map simply draws without it (see packHasCanopy).
  const required = new Set<TileFileName>(
    packFiles.filter(
      (name) =>
        !OPTIONAL_TILE_FILES.has(name) &&
        !(name === 'contours.mbtiles' && manifest?.corridor?.contours === false),
    ),
  );
  const allPresent = files.every((f) => !required.has(f.name) || (f.exists && f.sizeBytes > 0));

  // Expected sizes are keyed by *logical* name, which is what the manifest and
  // `files` above both use — only the bytes on disk carry a generation suffix.
  const version = manifest?.version;
  let expectedSizes: Map<string, number> | null = null;
  try {
    if (manifest && Array.isArray(manifest.files) && manifest.files.length > 0) {
      expectedSizes = new Map(manifest.files.map((f) => [f.name, f.size]));
    }
  } catch {
    // corrupt manifest — treat as unverifiable
  }

  let state: TileStatusState;
  if (expectedSizes) {
    // Verify every expected tile is present at exactly its recorded size.
    const verified = files.every((f) => {
      if (!required.has(f.name)) return true;
      const expected = expectedSizes!.get(f.name);
      return expected != null && f.exists && f.sizeBytes === expected;
    });
    state = verified ? 'complete' : anyPresent ? 'partial' : 'absent';
  } else {
    // No manifest to verify against (legacy tiles).
    state = allPresent ? 'complete' : anyPresent ? 'partial' : 'absent';
  }

  return { trailId, files, complete: state === 'complete', state, totalSizeBytes, version };
}

/**
 * Whether a pack is meant to carry contours. False only for a base-only
 * corridor pack (see {@link CorridorPackRecord.contours}); a bundled pack, or
 * any pack with no manifest, always is.
 */
export function packHasContours(trailId: string): boolean {
  return readStoredManifest(trailId)?.corridor?.contours !== false;
}

/**
 * Whether a pack carries tree canopy: its manifest lists `canopy.mbtiles` and
 * the file is on disk at the listed size. Bundled packs built before canopy
 * existed, corridor packs whose route had none, and a pack whose canopy
 * download failed all answer false, and the map draws OSM forest instead.
 * (Structure is checked separately, by validation, before the style uses it.)
 */
export function packHasCanopy(trailId: string): boolean {
  const manifest = readStoredManifest(trailId);
  const listed = Array.isArray(manifest?.files)
    ? manifest.files.find((f) => f.name === 'canopy.mbtiles')
    : undefined;
  if (!listed) return false;
  try {
    const file = new File(
      trailTilesDir(trailId),
      diskName(resolveFileNames(manifest, ['canopy.mbtiles']), 'canopy.mbtiles'),
    );
    return file.exists && (file.size ?? 0) === listed.size;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// MBTiles validation
// ---------------------------------------------------------------------------

export interface MbtilesValidation {
  ok: boolean;
  /** Human-readable reason when ok is false */
  reason?: string;
}

/**
 * Values MapLibre native parses numerically from the mbtiles metadata table.
 * A non-numeric (or empty) value makes std::stoi/std::stod throw on the
 * MBTilesFileSource thread, which aborts the whole process — it cannot be
 * caught from JS. See maplibre-native mbtiles_file_source.cpp.
 */
const INT_RE = /^\d+$/;

/** Tile formats a raster pack's `format` metadata may name. */
const RASTER_FORMATS = new Set(['png', 'jpg', 'jpeg', 'webp']);

function isFiniteNumberString(value: string): boolean {
  return value.trim() !== '' && Number.isFinite(Number(value));
}

/**
 * Structurally validate a downloaded .mbtiles file before it is ever handed
 * to MapLibre as an mbtiles:// source.
 *
 * MapLibre native builds a TileJSON from the file when the source loads:
 * it stoi()s minzoom/maxzoom metadata (falling back to
 * `SELECT MIN(zoom_level), MAX(zoom_level) FROM tiles`, which is NULL on an
 * empty tiles table), stod()s scale and each comma-separated bounds part.
 * Any of those throwing crashes the app with SIGABRT, so everything it parses
 * is checked here first. A corrupt database (queries throw) also fails
 * validation.
 *
 * The bundled maplibre-native moved with MapLibre RN 11 (Android 11.12.1 →
 * 13.2.0, iOS 6.17.1 → 6.26.0). The parse-and-abort path is unchanged upstream,
 * and these guards are cheap, so they stay — but they are the reason an empty
 * or truncated pack has to be re-checked on a real device after any native
 * bump, since the failure is a process abort JS never sees.
 */
export async function validateMbtiles(
  trailId: string,
  fileName: TileFileName,
): Promise<MbtilesValidation> {
  return validateMbtilesFile(trailId, diskName(packFileNames(trailId), fileName));
}

/**
 * Internal generalisation of {@link validateMbtiles} that accepts any file name
 * inside the trail's tile directory — notably the `{name}.part` staging files
 * written by downloadTrailTiles, which must be validated *before* they are
 * renamed over the live file.
 */
export async function validateMbtilesFile(
  trailId: string,
  fileName: string,
): Promise<MbtilesValidation> {
  // openDatabaseAsync CREATES an empty SQLite database when the path is
  // missing, which would turn "file absent" into "file present but empty" —
  // an mbtiles with no tiles table, i.e. exactly the shape that SIGABRTs
  // MapLibre. Never open a database for a file that isn't there.
  let fileExists = false;
  try {
    fileExists = new File(trailTilesDir(trailId), fileName).exists;
  } catch {
    fileExists = false;
  }
  if (!fileExists) {
    return { ok: false, reason: 'file does not exist' };
  }

  const dirPath = uriToPath(trailTilesDir(trailId).uri);
  let db: Awaited<ReturnType<typeof openDatabaseAsync>> | null = null;
  try {
    db = await openDatabaseAsync(fileName, { useNewConnection: true }, dirPath);
    await db.execAsync('PRAGMA query_only = ON;');

    // Any row at all — an empty tiles table renders nothing and, when zoom
    // metadata is also missing, crashes MapLibre's MIN/MAX zoom fallback.
    const anyTile = await db.getFirstAsync<{ zoom_level: number }>(
      'SELECT zoom_level FROM tiles LIMIT 1',
    );
    if (anyTile == null) {
      return { ok: false, reason: 'no tiles in tiles table' };
    }

    const metaRows = await db.getAllAsync<{ name: string; value: string }>(
      "SELECT name, value FROM metadata WHERE name IN ('minzoom', 'maxzoom', 'scale', 'bounds', 'format')",
    );
    for (const row of metaRows) {
      const value = row.value ?? '';
      if (row.name === 'minzoom' || row.name === 'maxzoom') {
        if (!INT_RE.test(value)) {
          return { ok: false, reason: `metadata ${row.name} is not an integer: "${value}"` };
        }
      } else if (row.name === 'scale') {
        if (!isFiniteNumberString(value)) {
          return { ok: false, reason: `metadata scale is not a number: "${value}"` };
        }
      } else if (row.name === 'bounds') {
        const parts = value.split(',');
        if (parts.length !== 4 || !parts.every(isFiniteNumberString)) {
          return { ok: false, reason: `metadata bounds is malformed: "${value}"` };
        }
      } else if (row.name === 'format' && packKindOf(trailId) === 'raster') {
        // A raster source decodes every tile as an image: vector tiles in a
        // Topo50 pack (a mixed-up upload) would draw nothing at all. Only
        // raster packs are checked; the vector packs in the field predate this
        // and are left exactly as they were accepted.
        if (!RASTER_FORMATS.has(value.trim().toLowerCase())) {
          return { ok: false, reason: `metadata format is not a raster image format: "${value}"` };
        }
      }
    }

    return { ok: true };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, reason: msg };
  } finally {
    try {
      await db?.closeAsync();
    } catch {
      // closing a broken database can itself throw; nothing to do
    }
  }
}

/**
 * Cache of validation results keyed by trailId/on-disk name/size so the map
 * screen doesn't reopen the database on every style build. The size in the
 * key invalidates the entry when the file is re-downloaded or truncated, and
 * the on-disk name does the same across generations.
 */
const validationCache = new Map<string, MbtilesValidation>();

export async function validateMbtilesCached(
  trailId: string,
  fileName: TileFileName,
): Promise<MbtilesValidation> {
  const onDisk = diskName(packFileNames(trailId), fileName);
  let size = 0;
  try {
    const file = new File(trailTilesDir(trailId), onDisk);
    size = file.exists ? (file.size ?? 0) : 0;
  } catch {
    size = 0;
  }
  const key = `${trailId}/${onDisk}:${size}`;
  const cached = validationCache.get(key);
  if (cached) return cached;

  const result = await validateMbtilesFile(trailId, onDisk);
  validationCache.set(key, result);
  return result;
}

/** Drop cached validation results (all trails, or one trail's files). */
export function clearMbtilesValidationCache(trailId?: string): void {
  if (trailId == null) {
    validationCache.clear();
    return;
  }
  for (const key of validationCache.keys()) {
    if (key.startsWith(`${trailId}/`)) validationCache.delete(key);
  }
}

// ---------------------------------------------------------------------------
// Tile download
// ---------------------------------------------------------------------------

export interface DownloadProgress {
  /** Current file being downloaded */
  fileName: TileFileName;
  /** Whether this file is done */
  done: boolean;
  /** Error message if download failed */
  error?: string;
  /** Bytes downloaded so far (across all files, the one in flight included) */
  bytesDownloaded: number;
  /** Total bytes expected (from manifest, 0 if unknown) */
  bytesTotal: number;
}

export type ProgressCallback = (progress: DownloadProgress) => void;

/** Options for downloadTrailTiles */
export interface DownloadOptions {
  /**
   * Called as bytes arrive (about every 0.5 % of the pack, `done: false`) and
   * after each file completes (`done: true`), with byte-level totals.
   */
  onProgress?: ProgressCallback;
  /** Set to true to cancel the download; it is checked between files. */
  signal?: { cancelled: boolean };
  /**
   * Aborted together with `signal.cancelled`, to stop the file in flight at
   * once: a Topo50 section is one ~450 MB file, and a vector pack's base is
   * most of a gigabyte, so "between files" can be many minutes away.
   */
  abortSignal?: AbortSignal;
}

/**
 * A trail's pack manifest URL, with a per-minute query string. The edge in
 * front of the bucket has served a manifest days past its max-age, and the
 * plain URL is one cache entry for every phone, so a republished pack reached
 * no phone until `upload-tiles.sh` purged it. The query string is part of the
 * cache key: each minute is a fresh entry (requests within it still share
 * one), and the purge becomes a backup rather than the only way an update
 * gets out. The same scheme as the trail catalog (`catalogUrl`).
 */
export function manifestUrl(baseUrl: string, trailId: string, now: number = Date.now()): string {
  return `${baseUrl.replace(/\/$/, '')}/${trailId}/manifest.json?m=${Math.floor(now / 60_000)}`;
}

/** How long a manifest (about 1 KB) may take before the server counts as unreachable. */
export const MANIFEST_TIMEOUT_MS = 30_000;

/** A served manifest the app cannot use for the pack it was asked for. */
export class TileManifestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TileManifestError';
  }
}

/**
 * Read a served manifest for the pack `packId`: the one place the app parses
 * one. Throws {@link TileManifestError} when it is not a manifest, or not for
 * this kind of pack.
 *
 * The kind comes from the manifest's `kind` (absent means `vector`, which is
 * every manifest published before raster packs) and has to be the kind the
 * pack id says (`packKindOf`): a raster manifest under a trail's own prefix, or
 * a vector one under a Topo50 prefix, would put the wrong files under the
 * wrong names. A raster manifest must also list every file of its kind, with a
 * size, since a raster pack has no legacy form to fall back to; a vector one
 * is taken as it always was.
 */
export function parseTileManifest(packId: string, raw: unknown): TileManifest {
  if (!raw || typeof raw !== 'object') throw new TileManifestError('manifest is not an object');
  const manifest = raw as Partial<TileManifest> & { kind?: unknown };
  if (!Array.isArray(manifest.files)) throw new TileManifestError('manifest lists no files');
  for (const file of manifest.files) {
    if (!file || typeof file.name !== 'string' || typeof file.size !== 'number') {
      throw new TileManifestError('manifest has a file without a name and size');
    }
  }
  const kind: unknown = manifest.kind ?? 'vector';
  if (kind !== 'vector' && kind !== 'raster') {
    throw new TileManifestError(`manifest is for an unknown kind of pack ("${String(kind)}")`);
  }
  const expected = packKindOf(packId);
  if (kind !== expected) {
    throw new TileManifestError(
      `manifest is for a ${kind} pack, but ${packId} is a ${expected} pack`,
    );
  }
  if (kind === 'raster') {
    const listed = new Set(manifest.files.map((f) => f.name));
    const missing = PACK_KIND_FILES.raster.filter((name) => !listed.has(name));
    if (missing.length > 0) {
      throw new TileManifestError(`manifest does not list ${missing.join(', ')}`);
    }
  }
  return manifest as TileManifest;
}

/**
 * Fetch the manifest for a pack. Returns null if not available (no network,
 * not published); throws {@link TileManifestError} if what is served is not a
 * manifest for this kind of pack.
 */
async function fetchManifest(baseUrl: string, trailId: string): Promise<TileManifest | null> {
  let raw: unknown;
  const deadline = startDeadline(MANIFEST_TIMEOUT_MS);
  try {
    const response = await deadline.race(
      fetch(manifestUrl(baseUrl, trailId), {
        headers: { 'Cache-Control': 'no-cache' },
        signal: deadline.signal,
      }),
    );
    if (!response.ok) return null;
    raw = await deadline.race(response.json());
  } catch {
    return null;
  } finally {
    deadline.clear();
  }
  return parseTileManifest(trailId, raw);
}

/**
 * A pack's served manifest, or null when there is none to read (no network,
 * not published, or not a usable manifest). For what the Offline maps screen
 * quotes before a download: the pack's size.
 */
export async function fetchRemoteManifest(
  trailId: string,
  baseUrl: string,
): Promise<TileManifest | null> {
  try {
    return await fetchManifest(baseUrl.replace(/\/$/, ''), trailId);
  } catch {
    return null;
  }
}

/**
 * Check if a remote manifest has a newer version than what's on disk.
 */
export async function checkForTileUpdate(
  trailId: string,
  baseUrl: string,
): Promise<{ updateAvailable: boolean; localVersion?: string; remoteVersion?: string }> {
  const local = getTrailTileStatus(trailId);
  const remote = await fetchManifest(baseUrl, trailId);

  if (!remote) return { updateAvailable: false, localVersion: local.version };
  if (!local.complete) return { updateAvailable: true, remoteVersion: remote.version };
  if (!local.version) return { updateAvailable: true, remoteVersion: remote.version };

  return {
    updateAvailable: remote.version !== local.version,
    localVersion: local.version,
    remoteVersion: remote.version,
  };
}

/** Suffix for in-flight downloads staged alongside their final destination. */
export const PART_SUFFIX = '.part';

/**
 * Result of comparing a file against a manifest MD5 digest.
 *
 * `skipped` covers the two cases where there is nothing to compare: a legacy
 * manifest with no `md5` field, and a platform that cannot produce a digest
 * (`File.digest` rejects or is missing). Both fall back to the size + structural
 * checks that gated downloads before content addressing.
 */
type Md5Verdict = 'match' | 'mismatch' | 'skipped';

/**
 * Compare a file's MD5 against a manifest digest.
 *
 * The digest comes from `File.digest('MD5')` (expo-file-system), which hashes
 * the file natively off the JS thread and resolves to lowercase hex — hashing
 * 100MB of mbtiles in JS would be far too slow, which is why the manifest
 * carries an md5 for the device alongside the sha256 used by the build tooling.
 * It replaced the deprecated `File.md5` getter (#315), which returned the same
 * hex digest but null on a read error where `digest` rejects; a rejection is
 * treated as null here, so both still mean "skipped".
 */
async function checkMd5(
  file: File,
  expected?: string,
): Promise<{ verdict: Md5Verdict; actual: string | null }> {
  if (!expected) return { verdict: 'skipped', actual: null };

  let actual: string | null = null;
  try {
    const value = await file.digest('MD5');
    actual = value.length > 0 ? value.toLowerCase() : null;
  } catch {
    actual = null;
  }

  if (actual == null) return { verdict: 'skipped', actual: null };
  return { verdict: actual === expected.toLowerCase() ? 'match' : 'mismatch', actual };
}

/** Whether the existing-file path has already warned that no digest is available. */
let warnedExistingDigestSkipped = false;

/** Test seam: forget that the existing-file digest warning has been given. */
export function resetDigestWarningForTests(): void {
  warnedExistingDigestSkipped = false;
}

// ---------------------------------------------------------------------------
// Kept downloads — what an interrupted download leaves for the next one
// ---------------------------------------------------------------------------

/**
 * Beside the `.part` files: the MD5 each one is a download of. A pack is up to
 * 2 GB (the CDT's), most of it one contours file, so a download that lost its
 * connection keeps what it has. A `.part` is only ever used again when the
 * manifest still wants the file recorded here, and only after it passes the
 * same size, MD5 and structure checks as any download.
 */
const KEPT_FILE = 'partial-download.json';

type KeptParts = Partial<Record<TileFileName, string>>;

function readKept(dir: Directory): KeptParts {
  try {
    const file = new File(dir, KEPT_FILE);
    const raw: unknown = file.exists ? JSON.parse(file.textSync()) : null;
    return raw && typeof raw === 'object' ? (raw as KeptParts) : {};
  } catch {
    return {};
  }
}

function writeKept(dir: Directory, kept: KeptParts): void {
  try {
    const file = new File(dir, KEPT_FILE);
    if (Object.keys(kept).length > 0) file.writeSync(JSON.stringify(kept));
    else if (file.exists) file.delete();
  } catch {
    // Without the record the next download starts afresh, as it always did.
  }
}

/** Bytes an interrupted download left for the next one to carry on from. */
export function keptDownloadBytes(trailId: string): number {
  const dir = trailTilesDir(trailId);
  let bytes = 0;
  for (const name of Object.keys(readKept(dir))) {
    try {
      const part = new File(dir, `${name}${PART_SUFFIX}`);
      if (part.exists) bytes += part.size ?? 0;
    } catch {
      // Unreadable: nothing to carry on from.
    }
  }
  return bytes;
}

/**
 * Fetch `url` into `part`, from byte `from` on. Only Android can carry on from
 * a file on disk: its resume data is the byte offset, sent as a Range request
 * (a server that ignores the range sends the whole file, which starts it over).
 * iOS keeps no partial file, and its resume data exists only for a paused task.
 */
async function fetchPart(
  url: string,
  part: File,
  from: number,
  options: { signal?: AbortSignal; onProgress: (p: { bytesWritten: number }) => void },
): Promise<void> {
  if (from <= 0) {
    await File.downloadFileAsync(url, part, { idempotent: true, ...options });
    return;
  }
  const { signal } = options;
  const task = DownloadTask.fromSavable(
    { url, fileUri: part.uri, isDirectory: false, resumeData: String(from) },
    options,
  );
  // Raced against the cancel: the native task can stop on one without settling.
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => reject(new Error('Aborted'));
    if (signal?.aborted) onAbort();
    signal?.addEventListener('abort', onAbort);
    task
      .resumeAsync()
      .then(() => resolve(), reject)
      .finally(() => signal?.removeEventListener('abort', onAbort));
  });
}

// ---------------------------------------------------------------------------
// Download failures
// ---------------------------------------------------------------------------

/** What stopped a download, as far as the hiker can act on it. */
export type TileDownloadFailure = 'network' | 'server' | 'space' | 'damaged';

/**
 * A failed download: `message` is the technical detail for the log, `kind`
 * what the Offline maps screen words (`downloadFailureText`).
 */
export class TileDownloadError extends Error {
  constructor(
    readonly kind: TileDownloadFailure,
    message: string,
    /** For `space`: what the download still needs, and what is free. */
    readonly space?: { neededBytes: number; freeBytes: number },
  ) {
    super(message);
    this.name = 'TileDownloadError';
  }
}

/** The kind of a transport or write failure, from the platform's own message. */
export function downloadFailureKind(message: string): TileDownloadFailure {
  if (/ENOSPC|no space left|disk is full|out of space/i.test(message)) return 'space';
  if (/status: \d{3}|HTTP \d{3}/i.test(message)) return 'server';
  return 'network';
}

/** Room left over after a download, so the phone is not filled to the last byte. */
const FREE_SPACE_MARGIN_BYTES = 50 * 1024 * 1024;

/**
 * Free storage on the phone, or null when it cannot be told. iOS counts space
 * it would clear on demand as used, so its figure would refuse a download that
 * fits: null there.
 */
export function freeSpaceBytes(): number | null {
  if (Platform.OS !== 'android') return null;
  try {
    const free = Paths.availableDiskSpace;
    return Number.isFinite(free) && free > 0 ? free : null;
  } catch {
    return null;
  }
}

/** Best-effort removal of a staging file; never throws. */
function deletePart(dir: Directory, name: TileFileName): void {
  try {
    const part = new File(dir, `${name}${PART_SUFFIX}`);
    if (part.exists) part.delete();
  } catch {
    // A stray .part is inert — kind-driven status ignores it, and the
    // next download overwrites it. Nothing useful to do on failure.
  }
}

/**
 * Download tile files for a trail from a base URL.
 *
 * Downloads are **atomic**: each file lands at `{name}.part`, is size- and
 * structure-checked there, and is only renamed over the live `{name}` once
 * every file in the set has been fetched and validated. This means
 *
 *  - MapLibre never sees a half-written mbtiles (a torn read aborts natively);
 *  - an interrupted or failed *update* leaves the previous, working pack —
 *    files *and* manifest — completely untouched, so getTrailTileStatus keeps
 *    reporting 'complete';
 *  - the window in which the on-disk set mixes old and new files is one
 *    rename per file rather than one download per file.
 *
 * A download that fails (or dies with the app) keeps its `.part` files when the
 * manifest gives an MD5 to check them by, and the next one carries on from them
 * (see {@link KEPT_FILE}); a cancel, or a file that fails its checks, does not.
 *
 * Throws {@link TileDownloadError}, before fetching any file when the phone has
 * no room for them.
 *
 * The manifest is promoted last for updates. For a *fresh* download (no
 * complete pack on disk yet) it is still written up-front, so that an
 * interrupted first download is detectable as 'partial' rather than being
 * mistaken for a legacy manifest-less pack.
 *
 * Fetches the manifest first for size, MD5 and remote-key information,
 * supports cancellation between files, and provides byte-level progress totals.
 *
 * @param trailId  - Trail identifier (matches directory under tiles server)
 * @param baseUrl  - Base URL where tiles are hosted, e.g. "https://cdn.example.com/tiles"
 *                   Files are fetched from {baseUrl}/{trailId}/{key ?? fileName}
 *                   and always stored on device under {fileName}
 * @param options  - Progress callback and cancellation signal
 */
export async function downloadTrailTiles(
  trailId: string,
  baseUrl: string,
  options: DownloadOptions = {},
): Promise<void> {
  const { onProgress, signal, abortSignal } = options;

  // Ensure directory hierarchy
  const root = tilesRoot();
  if (!root.exists) root.create();
  const dir = trailTilesDir(trailId);
  if (!dir.exists) dir.create();

  const url = baseUrl.endsWith('/') ? baseUrl.slice(0, -1) : baseUrl;

  // Is there already a usable pack here? If so this is an *update*, and the
  // existing manifest must survive untouched until the new files are in place.
  const isUpdate = getTrailTileStatus(trailId).state === 'complete';

  // What the pack's files are called on disk right now. Files kept this run
  // stay under these names; files replaced this run move to the next
  // generation of them (see nextTileFileName).
  const storedManifest = readStoredManifest(trailId);
  // The files this kind of pack holds (vector: base + contours; raster: topo50).
  const packFiles = packFilesOf(trailId);
  // Only this kind's names: they are what the manifest records as `localNames`.
  const currentNames = resolveFileNames(storedManifest, packFiles);

  /** What each `.part` on disk is a download of (see {@link KEPT_FILE}). */
  const kept = readKept(dir);

  // Fetch manifest for size info and post-download validation. One served for
  // another kind of pack throws here, before anything is written.
  const manifest = await fetchManifest(url, trailId);
  if (!manifest && packKindOf(trailId) === 'raster') {
    // A raster pack is only ever published with a manifest; without one there
    // is no size or digest to hold the download to.
    throw new TileDownloadError(
      'network',
      `No manifest for ${trailId} at ${url}; nothing was downloaded.`,
    );
  }
  if (!manifest && keptDownloadBytes(trailId) > 0) {
    // Nothing to check the kept files by; starting over would throw them away.
    throw new TileDownloadError('network', `No manifest for ${trailId} at ${url}; kept as it was.`);
  }
  const expectedSizes = new Map<string, number>();
  /** Manifest MD5 digests, keyed by logical (on-device) file name. */
  const expectedMd5 = new Map<string, string>();
  /**
   * Remote object keys, keyed by logical file name. Content-addressed manifests
   * publish each file at `{name}.{hash}.{ext}` so a new upload never overwrites
   * the object an older manifest still points at; legacy manifests have no
   * `key` and are fetched under their plain name.
   */
  const remoteKeys = new Map<string, string>();
  let bytesTotal = 0;
  if (manifest) {
    for (const f of manifest.files) {
      expectedSizes.set(f.name, f.size);
      if (f.md5) expectedMd5.set(f.name, f.md5);
      if (f.key) remoteKeys.set(f.name, f.key);
      bytesTotal += f.size;
    }
    if (!isUpdate) {
      // Fresh download: persist the manifest up-front (before any file lands)
      // so an interrupted download is detectable. getTrailTileStatus verifies
      // on-disk sizes against these expected sizes and reports a
      // truncated/missing file as 'partial' instead of a false-positive
      // 'complete'. There is no older pack to invalidate.
      //
      // The names carry over: this branch also covers repairing a *partial*
      // pack, whose surviving files are on disk under the names the old
      // manifest gave them. Dropping those here would hide a perfectly good
      // file from the skip check below and re-download it for nothing.
      manifestFile(trailId).writeSync(
        JSON.stringify({
          ...manifest,
          localNames: currentNames,
          generations: storedManifest?.generations,
        }),
      );
    }
    // Update: the new manifest is staged in memory and written only after every
    // file has downloaded, validated and been renamed into place. Writing it
    // now would make the *old* files mismatch the *new* sizes, downgrading a
    // perfectly good pack to 'partial' the moment anything goes wrong.
    //
    // Either way phase 3 rewrites it once the files are installed, because only
    // then are the on-disk names known.
  }

  let bytesDownloaded = 0;

  /** Files fetched this run, staged at {name}.part, awaiting promotion. */
  const staged: TileFileName[] = [];

  const cleanupStaged = () => {
    for (const name of packFiles) deletePart(dir, name);
    writeKept(dir, {});
    staged.length = 0;
  };

  /** After a failure: drop the staging files the next download could not use. */
  const keepUsableParts = () => {
    for (const name of packFiles) if (!kept[name]) deletePart(dir, name);
    staged.length = 0;
  };

  // Refuse what cannot fit before spending the hiker's data on it. An update
  // needs room for the new files beside the old, which stay until it is done.
  // Staging files of an older version of the pack go first: they are room too.
  if (manifest) {
    for (const name of packFiles) {
      if (kept[name] && kept[name] === expectedMd5.get(name)) continue;
      deletePart(dir, name);
      delete kept[name];
    }
    writeKept(dir, kept);
  }
  const freeBytes = freeSpaceBytes();
  if (manifest && freeBytes !== null) {
    let neededBytes = 0;
    for (const name of packFiles) {
      const size = expectedSizes.get(name) ?? 0;
      if (new File(dir, currentNames[name] ?? name).size === size) continue;
      const part = new File(dir, `${name}${PART_SUFFIX}`);
      const have = part.exists ? (part.size ?? 0) : 0;
      neededBytes += Math.max(0, size - have);
    }
    if (neededBytes > 0 && neededBytes + FREE_SPACE_MARGIN_BYTES > freeBytes) {
      throw new TileDownloadError(
        'space',
        `${trailId} needs ${neededBytes} bytes; ${freeBytes} are free`,
        { neededBytes, freeBytes },
      );
    }
  }

  /**
   * Abort cleanly if the hiker cancelled: drop every staged file so the pack on
   * disk stays exactly as it was. Checked before each file AND after each one
   * completes — a cancel that arrives during the last file must not fall
   * through to the promotion and be reported as a finished download.
   */
  const throwIfCancelled = () => {
    if (signal?.cancelled) {
      cleanupStaged();
      throw new Error('Cancelled');
    }
  };

  // ---- Phase 1: download + validate every file into its .part staging path --
  for (const name of packFiles) {
    throwIfCancelled();

    // An optional file (canopy) is fetched only when the manifest lists it, and
    // its failure is not the pack's: it is left out and the rest installs.
    const optional = OPTIONAL_TILE_FILES.has(name);
    if (optional && !expectedSizes.has(name)) continue;

    const dest = new File(dir, currentNames[name] ?? name);
    const expectedSize = expectedSizes.get(name);
    const md5 = expectedMd5.get(name);

    // Skip if already downloaded, matches expected size (or reasonable
    // fallback), and passes structural validation — a previously downloaded
    // bad file must not survive a re-download just because its size matches.
    //
    // The digest is checked here too when the manifest has one: this branch is
    // what makes the user's "Re-download" a no-op, so trusting size alone would
    // let a same-size-but-wrong-content file survive the very action meant to
    // repair it. It costs one native hash per already-present file per
    // *download attempt* (not per status check), and it doubles as the "this
    // file is unchanged between manifest versions" test that lets an update
    // skip re-fetching bytes it already has.
    if (dest.exists) {
      const size = dest.size ?? 0;
      const sizeOk = expectedSize ? size === expectedSize : size > 1000;
      // A wrong-sized file is fetched again whatever its digest, so it is not
      // hashed (up to ~100 MB of native work for nothing).
      if (sizeOk) {
        const existing = await checkMd5(dest, md5);
        if (existing.verdict !== 'mismatch' && (await validateMbtilesCached(trailId, name)).ok) {
          if (existing.verdict === 'skipped' && md5 && !warnedExistingDigestSkipped) {
            // Said where the pack really is kept unverified, and once per
            // session: a device that never hashes should show up in its logs
            // without a line for each file of each trail.
            warnedExistingDigestSkipped = true;
            console.warn(
              `[tile-service] no MD5 could be read for the existing ${name}; ` +
                'kept on size and structure alone (said once per session).',
            );
          }
          bytesDownloaded += size;
          onProgress?.({ fileName: name, done: true, bytesDownloaded, bytesTotal });
          continue;
        }
      }
    }

    const partName = `${name}${PART_SUFFIX}`;
    const part = new File(dir, partName);
    // Content-addressed manifests point at an immutable remote key; the file is
    // always *stored* under its plain logical name.
    const fileUrl = `${url}/${trailId}/${remoteKeys.get(name) ?? name}`;
    // What an interrupted download of this very file left. A `.part` of
    // anything else (or longer than the file) is started over.
    const partSize = part.exists ? (part.size ?? 0) : 0;
    const usable = md5 != null && kept[name] === md5 && partSize <= (expectedSize ?? 0);
    const whole = usable && partSize > 0 && partSize === expectedSize;
    const resumeFrom = usable && !whole && Platform.OS === 'android' ? partSize : 0;
    /** True once the bytes are all here: a failure after that is the file's. */
    let arrived = whole;
    try {
      // Download to a temp name in the same directory (same filesystem, so the
      // later promotion is a cheap rename) rather than over the live file,
      // which MapLibre native may currently have open.
      // Progress within the file, thinned to about every 0.5 % of the pack (or
      // 1 MB when the size is unknown) so a fast link does not re-render the
      // screen for every chunk.
      const before = bytesDownloaded;
      const step = bytesTotal > 0 ? bytesTotal / 200 : 1_000_000;
      let reported = before;
      if (!whole) {
        if (md5) kept[name] = md5;
        else delete kept[name];
        writeKept(dir, kept);
        await fetchPart(fileUrl, part, resumeFrom, {
          signal: abortSignal,
          onProgress: ({ bytesWritten }) => {
            const now = before + bytesWritten;
            if (now - reported < step) return;
            reported = now;
            onProgress?.({ fileName: name, done: false, bytesDownloaded: now, bytesTotal });
          },
        });
        arrived = true;
      }

      // Validate downloaded size against manifest
      const downloadedSize = part.size ?? 0;
      if (expectedSize && downloadedSize !== expectedSize) {
        throw new Error(
          `Size mismatch for ${name}: expected ${expectedSize} bytes, got ${downloadedSize}`,
        );
      }

      // Verify content integrity before anything else looks at the bytes: a
      // truncated-but-plausible or man-in-the-middled file can still be a
      // structurally valid sqlite database. Same failure path as a size
      // mismatch — the .part is discarded and the old pack stays in place.
      const { verdict, actual } = await checkMd5(part, md5);
      if (verdict === 'mismatch') {
        throw new Error(`Checksum mismatch for ${name}: expected MD5 ${md5}, got ${actual}`);
      }
      if (verdict === 'skipped' && md5) {
        console.warn(
          `[tile-service] no MD5 available for ${name} on this platform; ` +
            'accepting the download on size and structure alone.',
        );
      }

      // Validate structure before accepting the file: a bad mbtiles handed to
      // MapLibre crashes the app natively, so refuse it at download time —
      // while it is still a .part and the previous good file is untouched.
      const validation = await validateMbtilesFile(trailId, partName);
      if (!validation.ok) {
        throw new Error(`${name} is not a usable tile database (${validation.reason})`);
      }

      staged.push(name);
      bytesDownloaded += downloadedSize;
      onProgress?.({ fileName: name, done: true, bytesDownloaded, bytesTotal });
    } catch (err) {
      // The hiker cancelled, and the file in flight was aborted: not a failure.
      throwIfCancelled();
      const msg = err instanceof Error ? err.message : String(err);
      const detail = `Failed to download ${name} from ${fileUrl}: ${msg}`;
      if (optional) {
        console.warn('[tile-service]', `${detail}; installing the pack without it.`);
        deletePart(dir, name);
        delete kept[name];
        throwIfCancelled();
        continue;
      }
      console.error('[tile-service]', detail);
      // The old pack (files + manifest) is still intact on disk and stays the
      // version the app uses. A file that arrived and failed its checks would
      // fail them again: it goes, and what else has arrived is kept.
      // So does half a file on a phone that has just filled up.
      const kind = arrived ? 'damaged' : downloadFailureKind(msg);
      if (kind === 'damaged' || kind === 'space') {
        delete kept[name];
        writeKept(dir, kept);
      }
      keepUsableParts();
      onProgress?.({ fileName: name, done: false, error: detail, bytesDownloaded, bytesTotal });
      throw new TileDownloadError(kind, detail);
    }
    throwIfCancelled();
  }
  // Again before promotion, which is the commit: a file kept from disk skips
  // the check above (`continue`), and may have been the last one.
  throwIfCancelled();

  // ---- Phases 2–4: promote the files, then the manifest, then sweep --------
  // An optional file the new manifest no longer lists is not kept live: it
  // would be unlisted (so never drawn) and never swept.
  const keptNames: Partial<Record<TileFileName, string>> = { ...currentNames };
  if (manifest) {
    for (const name of OPTIONAL_TILE_FILES) if (!expectedSizes.has(name)) delete keptNames[name];
  }
  promoteStagedTiles(trailId, staged, {
    currentNames,
    keptNames,
    // The manifest that will record where the promoted files went: the new one
    // when the server had it, otherwise the one already on disk (a manifest
    // fetch can fail while a perfectly good pack sits there).
    record: manifest ?? storedManifest,
  });
  // Installed: whatever staging files are left are of no more use.
  cleanupStaged();
}

/** The later of two generations of one file (`base-3.mbtiles` over `base-2.mbtiles`). */
function newestGeneration(recorded: string | undefined, current: string): string {
  if (!recorded) return current;
  const generation = (name: string) => Number(/-(\d+)\.[^.]+$/.exec(name)?.[1] ?? 0);
  return generation(recorded) > generation(current) ? recorded : current;
}

/** What {@link promoteStagedTiles} needs to know about the pack on disk. */
export interface PromoteOptions {
  /** On-disk names of the pack's files now, by logical name (generation base). */
  currentNames: Partial<Record<TileFileName, string>>;
  /**
   * Files that stay live without being replaced this run, by logical name.
   * `downloadTrailTiles` keeps every file it did not re-fetch; a corridor build
   * replaces the whole pack, so it keeps none — a file it did not stage (the
   * contours of a now base-only pack) is swept with the old generations.
   */
  keptNames: Partial<Record<TileFileName, string>>;
  /**
   * The manifest to write once the files are in place (`localNames` is added
   * here). Null when there is none to record — then the files keep their plain
   * logical names, as a manifest-less legacy pack always has.
   */
  record: object | null;
}

/**
 * Install validated `{name}.part` staging files as a pack's live files: the
 * commit step shared by `downloadTrailTiles` and the corridor-pack builder.
 *
 * Each file lands on a never-opened generation name ({@link nextTileFileName},
 * #45), then the manifest naming them is written, then superseded generations
 * are swept — strictly in that order, so an interruption costs dead bytes
 * rather than a pack the app cannot find. A failed rename discards every
 * staging file and throws; the old pack and manifest are untouched.
 */
export function promoteStagedTiles(
  trailId: string,
  staged: readonly TileFileName[],
  { currentNames, keptNames, record }: PromoteOptions,
): void {
  const dir = trailTilesDir(trailId);
  /** On-disk names once this run's promotions are done, by logical name. */
  const newNames: Partial<Record<TileFileName, string>> = { ...keptNames };
  /** The newest name each file has had, including ones no longer live. */
  const generations: Record<string, string> = {
    ...readStoredManifest(trailId)?.generations,
  };
  try {
    for (const name of staged) {
      // A promoted file lands on a *new* path rather than over the old one:
      // maplibre-native keeps the SQLite handle for an mbtiles:// path open for
      // the life of the process, so renaming a new inode over a path it already
      // has open leaves the map reading the old file until the app is
      // force-stopped (#45) — which, after a repair re-download, means it goes
      // on reading the damaged one. Phase 3 records where the file went; with
      // no manifest at all — none fetched and none on disk — there is nowhere
      // to record it, so those packs keep the plain names they always had.
      const target = record
        ? nextTileFileName(newestGeneration(generations[name], currentNames[name] ?? name))
        : name;
      const dest = new File(dir, target);
      // rename()/move() reject an existing destination on both platforms, so
      // unlink first — the target is normally free, but a run interrupted
      // between phases 2 and 3 can leave one behind. An fd MapLibre already
      // holds keeps the old inode alive, so this cannot tear a read in progress.
      if (dest.exists) dest.delete();
      new File(dir, `${name}${PART_SUFFIX}`).rename(target);
      newNames[name] = target;
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const detail = `Failed to install downloaded tiles for ${trailId}: ${msg}`;
    console.error('[tile-service]', detail);
    for (const name of packFilesOf(trailId)) deletePart(dir, name);
    throw new Error(detail);
  }

  // Contents at these paths changed — drop any cached validation verdicts.
  if (staged.length > 0) clearMbtilesValidationCache(trailId);

  // ---- Phase 3: promote the manifest ---------------------------------------
  // Only now does getTrailTileStatus start comparing against the new sizes —
  // and learn which generation of each file is the live one. Rewriting the
  // *stored* manifest when no new one was fetched changes nothing but those
  // names, which is exactly what a manifest-less re-download still has to say.
  if (record) {
    manifestFile(trailId).writeSync(
      JSON.stringify({
        ...record,
        localNames: newNames,
        generations: { ...generations, ...newNames },
      }),
    );
  }

  // ---- Phase 4: sweep superseded generations -------------------------------
  // Strictly after the manifest naming the live files is on disk, so an
  // interruption here costs dead bytes rather than a pack the app cannot find.
  // A basemap runs to hundreds of megabytes; keeping one copy per re-download
  // is not an option.
  // Also when an optional file (canopy) was dropped from the manifest with
  // nothing re-downloaded: the dropped file is no longer live either.
  const droppedOptional = Object.keys(currentNames).some((name) => !(name in keptNames));
  if (staged.length > 0 || droppedOptional)
    sweepSupersededTiles(dir, new Set(Object.values(newNames)));
}

/**
 * Delete every tile file in a pack directory that is not a live generation.
 *
 * `manifest.json` and in-flight `{name}.part` staging files are not tile file
 * names, so they are never touched. Failures are swallowed: a file that will
 * not delete is wasted space, not a broken pack, and the next promotion sweeps
 * again.
 */
function sweepSupersededTiles(dir: Directory, live: Set<string>): void {
  try {
    for (const entry of dir.list()) {
      const name = entry.name;
      if (live.has(name) || !isTileFileName(name)) continue;
      try {
        entry.delete();
      } catch {
        // See above — nothing useful to do.
      }
    }
  } catch {
    // list() throws if the directory went away underneath us; nothing to sweep.
  }
}

/** Delete all downloaded tile files for a trail. */
export function deleteTrailTiles(trailId: string): void {
  const dir = trailTilesDir(trailId);
  if (dir.exists) dir.delete();
  clearMbtilesValidationCache(trailId);
}

// ---------------------------------------------------------------------------
// MapLibre style builder
// ---------------------------------------------------------------------------

/**
 * The one font the offline map has: the glyphs bundled in the app and copied
 * out by {@link provisionGlyphs}. Every label stack of the basemap uses it.
 */
export const OFFLINE_FONT = 'Open Sans Regular';
const OFFLINE_FONTS: BasemapFonts = {
  regular: [OFFLINE_FONT],
  bold: [OFFLINE_FONT],
  italic: [OFFLINE_FONT],
};

export interface OfflineStyleOptions {
  /**
   * Include the contour source and layers (default true). Set false when
   * contours.mbtiles failed validation (or a corridor pack has none) so the
   * basemap still renders offline instead of MapLibre crashing on a bad source.
   */
  includeContours?: boolean;
  /**
   * Include the tree-canopy source and layers (default false): only for a pack
   * whose canopy.mbtiles is present ({@link packHasCanopy}) and validated.
   */
  includeCanopy?: boolean;
  /**
   * Which palette to paint the basemap in (default 'light'): canopy topo, or
   * night for 'dark'. The offline map follows the app theme.
   */
  theme?: MapTheme;
}

/**
 * Build the MapLibre style for rendering a trail's offline pack: the shared
 * Tracknotes basemap (`@lib/basemap-style`, the same layers as the online map)
 * over the pack's mbtiles:// files and the bundled glyphs. No relief offline:
 * the packs carry no DEM.
 *
 * Call `provisionGlyphs()` first to get the glyphsPath.
 */
export function buildOfflineStyle(
  trailId: string,
  glyphsPath: string,
  options?: OfflineStyleOptions,
): object {
  const includeContours = options?.includeContours ?? true;
  const includeCanopy = options?.includeCanopy ?? false;
  const basePath = uriToPath(trailTilesDir(trailId).uri);
  // Generation-suffixed once the pack has been re-downloaded (see
  // packFileNames / nextTileFileName). The URL has to name the file that is
  // actually on disk — and a URL the process has not opened before is what
  // makes maplibre-native open the new file instead of its cached handle (#45).
  const names = packFileNames(trailId);
  const mbtiles = (name: TileFileName, minzoom: number, maxzoom: number) => ({
    type: 'vector',
    url: `mbtiles://${basePath}/${diskName(names, name)}`,
    minzoom,
    maxzoom,
  });
  const sources: BasemapSources = {
    base: mbtiles('base.mbtiles', BASE_MIN_ZOOM, CORRIDOR_MAX_ZOOM),
  };
  if (includeContours) {
    sources.contour = mbtiles('contours.mbtiles', CONTOUR_MIN_ZOOM, CORRIDOR_MAX_ZOOM);
  }
  if (includeCanopy) {
    sources.canopy = mbtiles('canopy.mbtiles', CANOPY_MIN_ZOOM, CANOPY_MAX_ZOOM);
  }
  return buildBasemapStyle({
    theme: options?.theme ?? 'light',
    sources,
    glyphs: `file://${glyphsPath}/{fontstack}/{range}.pbf`,
    fonts: OFFLINE_FONTS,
  });
}

/**
 * The `mbtiles://` URL of a raster (NZ Topo50) pack's file, for a raster
 * source in the map style (`services/nz-topo50-style`). Like
 * {@link buildOfflineStyle}, it names the generation on disk, so a re-downloaded
 * pack is a path maplibre-native has not opened before (#45).
 */
export function rasterPackUrl(packId: string): string {
  const basePath = uriToPath(trailTilesDir(packId).uri);
  return `mbtiles://${basePath}/${diskName(packFileNames(packId), 'topo50.mbtiles')}`;
}

/**
 * The ground under a Topo50 section pack when the trail's vector pack is not
 * on the phone: the Tracknotes basemap (`@lib/basemap-style`) cut to its
 * `background` layer, in the theme's palette, with the bundled Open Sans
 * glyphs, so the overlay labels keep the font `labelFontForSource('offline')`
 * names. The Topo50 layers are added on top by `services/nz-topo50-style`.
 * Call `provisionGlyphs()` first.
 */
export function buildTopo50PackBase(glyphsPath: string, theme: MapTheme = 'light'): object {
  // The base source is only there because the builder requires one; the cut
  // below drops it with every layer that would have drawn from it.
  const full = buildBasemapStyle({
    theme,
    sources: { base: { type: 'vector', tiles: [] } },
    glyphs: `file://${glyphsPath}/{fontstack}/{range}.pbf`,
    fonts: OFFLINE_FONTS,
  });
  return {
    ...full,
    sources: {},
    layers: full.layers.filter((layer) => layer.type === 'background'),
  };
}
