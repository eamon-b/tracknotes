/**
 * Finding the way along mapped OpenStreetMap paths, on the phone.
 *
 * The routing is `@lib/path-network`, over the basemap's own tiles; this
 * fetches them. A tile comes from the guide's downloaded pack when that has it,
 * so a route can be drawn with no signal anywhere the offline map reaches, and
 * from the app's tile worker otherwise: the same request the online map makes,
 * and nothing about the route is sent anywhere.
 *
 * A tile that cannot be had from either is left out and the route looked for in
 * the rest. Only when that fails are the missing tiles the answer (`no-map`),
 * since "no path joins these" would then be a guess.
 */

import { File } from 'expo-file-system';
import { openDatabaseAsync, type SQLiteDatabase } from 'expo-sqlite';
import { gunzipSync } from 'fflate';
import {
  PATH_LAYER,
  PathNetwork,
  tilesAround,
  tilesForLeg,
  type PathFailure,
  type PathPoint,
  type PathRoute,
  type PathTile,
  type TileId,
} from '@lib/path-network';
import { decodeTileLines, type TileLines } from '@lib/vector-tile-lines';
import { tileKey, tmsRow } from './mbtiles-writer';
import { getBasemapTileUrl } from './online-style-service';
import { packFileNames } from './tile-service';
import { trailTilesDir, uriToPath } from './tile-paths';

/** How far from a path a tap can be and still mean it. */
export const PATH_REACH_M = 250;

export type PathRouterFailure = PathFailure | 'no-map' | 'too-far';

export type PathLegResult =
  { ok: true; route: PathRoute } | { ok: false; reason: PathRouterFailure };

export interface PathRouterOptions {
  /** The offline pack the guide's map uses, or null when none is on the phone. */
  packId: string | null;
  signal?: AbortSignal;
}

const FETCH_TIMEOUT_MS = 15_000;
const FETCHES_AT_ONCE = 8;
/** Decoded tiles kept: a few legs' worth, so the next tap nearby reads nothing. */
const MAX_CACHED_TILES = 160;

const NO_LINES: TileLines = { extent: 4096, lines: [] };
const cache = new Map<string, TileLines>();

/** Test seam: forget every decoded tile. */
export function clearPathTileCache(): void {
  cache.clear();
}

function decode(bytes: Uint8Array): TileLines {
  // A pack's tiles are gzipped; the platform's fetch has already unzipped the worker's.
  const zipped = bytes[0] === 0x1f && bytes[1] === 0x8b;
  return decodeTileLines(zipped ? gunzipSync(bytes) : bytes, PATH_LAYER);
}

/** The pack's basemap file, open for reading; null when it is not on the phone. */
async function openPack(packId: string): Promise<SQLiteDatabase | null> {
  try {
    const dir = trailTilesDir(packId);
    const name = packFileNames(packId)['base.mbtiles'] ?? 'base.mbtiles';
    // Opening a missing file would create an empty database in its place.
    if (!new File(dir, name).exists) return null;
    return await openDatabaseAsync(name, { useNewConnection: true }, uriToPath(dir.uri));
  } catch {
    return null;
  }
}

/** One tile's lines from the pack; null when the pack has no such tile. */
async function readPackTile(db: SQLiteDatabase, t: TileId): Promise<TileLines | null> {
  try {
    const row = await db.getFirstAsync<{ tile_data: Uint8Array }>(
      'SELECT tile_data FROM tiles WHERE zoom_level = ? AND tile_column = ? AND tile_row = ?',
      [t.z, t.x, tmsRow(t.z, t.y)],
    );
    return row ? decode(row.tile_data) : null;
  } catch {
    return null;
  }
}

/** One tile's lines from the tile worker; null when it cannot be had. */
async function fetchTile(t: TileId, signal: AbortSignal | undefined): Promise<TileLines | null> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  const timer = setTimeout(abort, FETCH_TIMEOUT_MS);
  signal?.addEventListener('abort', abort);
  try {
    const response = await fetch(`${getBasemapTileUrl()}/base/${tileKey(t.z, t.x, t.y)}.pbf`, {
      signal: controller.signal,
    });
    if (response.status === 204) return NO_LINES; // open sea, or nothing mapped
    if (!response.ok) return null;
    return decode(new Uint8Array(await response.arrayBuffer()));
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (!signal?.aborted) return;
  const error = new Error('Aborted');
  error.name = 'AbortError';
  throw error;
}

/** The tiles that can be had, and whether any could not. */
async function loadTiles(
  ids: readonly TileId[],
  { packId, signal }: PathRouterOptions,
): Promise<{ tiles: PathTile[]; missing: boolean }> {
  const found = new Map<string, TileLines>();
  const keep = (t: TileId, data: TileLines) => found.set(tileKey(t.z, t.x, t.y), data);
  const wanted = (t: TileId) => !found.has(tileKey(t.z, t.x, t.y));

  for (const t of ids) {
    const data = cache.get(tileKey(t.z, t.x, t.y));
    if (data) keep(t, data);
  }
  if (packId && ids.some(wanted)) {
    const db = await openPack(packId);
    try {
      for (const t of ids.filter(wanted)) {
        throwIfAborted(signal);
        const data = db && (await readPackTile(db, t));
        if (data) keep(t, data);
      }
    } finally {
      await db?.closeAsync().catch(() => undefined);
    }
  }
  const queue = ids.filter(wanted);
  await Promise.all(
    Array.from({ length: FETCHES_AT_ONCE }, async () => {
      for (let t = queue.shift(); t && !signal?.aborted; t = queue.shift()) {
        const data = await fetchTile(t, signal);
        if (data) keep(t, data);
      }
    }),
  );
  throwIfAborted(signal);

  for (const [key, data] of found) {
    cache.delete(key); // re-added last: the oldest entries are dropped first
    cache.set(key, data);
  }
  for (const key of cache.keys()) {
    if (cache.size <= MAX_CACHED_TILES) break;
    cache.delete(key);
  }
  const tiles = ids.flatMap((t) => {
    const data = found.get(tileKey(t.z, t.x, t.y));
    return data ? [{ ...t, data }] : [];
  });
  return { tiles, missing: tiles.length < ids.length };
}

/**
 * The way along paths from one place to another. Rejects only with an
 * `AbortError`, when `signal` fires.
 */
export async function findPathLeg(
  from: PathPoint,
  to: PathPoint,
  options: PathRouterOptions,
): Promise<PathLegResult> {
  let failure: PathRouterFailure = 'too-far';
  for (const area of tilesForLeg(from, to)) {
    const { tiles, missing } = await loadTiles(area, options);
    const result = new PathNetwork(tiles).route(from, to, PATH_REACH_M);
    if (result.ok) return result;
    failure = missing ? 'no-map' : result.reason;
    // A wider area can join two paths up, but brings none nearer to a tap.
    if (result.reason !== 'not-connected') break;
  }
  return { ok: false, reason: failure };
}

export type PathStartResult =
  { ok: true; at: PathPoint } | { ok: false; reason: PathRouterFailure };

/** The nearest place on a path to a tap: where a route along paths starts. */
export async function findPathStart(
  place: PathPoint,
  options: PathRouterOptions,
): Promise<PathStartResult> {
  const { tiles, missing } = await loadTiles(tilesAround(place, PATH_REACH_M), options);
  const at = new PathNetwork(tiles).nearest(place, PATH_REACH_M);
  if (at) return { ok: true, at: { lat: at.lat, lon: at.lon } };
  return { ok: false, reason: missing ? 'no-map' : 'no-path-at-start' };
}
