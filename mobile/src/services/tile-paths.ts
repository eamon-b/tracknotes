/**
 * Shared path helpers for tile services.
 *
 * Centralises directory layout and URI conversion used by
 * tile-service.ts and tile-manager.ts.
 */
import { File, Directory, Paths } from 'expo-file-system';
import { isNzTopo50PackId } from '@lib/nz-topo50';
import type { TilePackKind } from '@lib/types';

export type { TilePackKind };

/**
 * A vector pack's files: a trail's basemap, its contours and its tree canopy.
 * `canopy.mbtiles` (tree-canopy density, the basemap's forest greens) is
 * optional ({@link OPTIONAL_TILE_FILES}): a pack has it only when its manifest
 * lists it, and it is never needed for the pack to be complete — packs built
 * before it existed have none, and the map draws OSM forest without it.
 */
export const VECTOR_TILE_FILES = ['base.mbtiles', 'contours.mbtiles', 'canopy.mbtiles'] as const;
/** A raster pack's one file: an NZ Topo50 section (`@lib/nz-topo50`). */
export const RASTER_TILE_FILES = ['topo50.mbtiles'] as const;
/** Every logical tile file name of every kind. */
export const ALL_TILE_FILES = [...VECTOR_TILE_FILES, ...RASTER_TILE_FILES] as const;
export type TileFileName = (typeof ALL_TILE_FILES)[number];
export type VectorTileFileName = (typeof VECTOR_TILE_FILES)[number];

/**
 * The files a pack of each kind can hold. Status, download, update checks, md5,
 * generations, validation and delete all take their file list from here, so a
 * kind is one row, not a branch in each of them. A file in
 * {@link OPTIONAL_TILE_FILES} is in its kind's row but is fetched only when the
 * manifest lists it.
 */
export const PACK_KIND_FILES: Readonly<Record<TilePackKind, readonly TileFileName[]>> = {
  vector: VECTOR_TILE_FILES,
  raster: RASTER_TILE_FILES,
};

/**
 * A pack's kind, from its id: an NZ Topo50 section (`te_araroa.topo50-north`)
 * is raster, every other pack — a bundled trail's, a borrowed one, a corridor
 * pack built on the phone — vector. Known before anything is downloaded, which
 * is when the status of an absent pack has to be answered; a downloaded
 * manifest that says otherwise is refused (`tile-service` `parseTileManifest`).
 */
export function packKindOf(packId: string): TilePackKind {
  return isNzTopo50PackId(packId) ? 'raster' : 'vector';
}

/** The logical files a pack can hold, by its kind (optional ones included). */
export function packFilesOf(packId: string): readonly TileFileName[] {
  return PACK_KIND_FILES[packKindOf(packId)];
}

/** The pack files a pack may lack and still be complete (see {@link VECTOR_TILE_FILES}). */
export const OPTIONAL_TILE_FILES: ReadonlySet<TileFileName> = new Set<TileFileName>([
  'canopy.mbtiles',
]);

/** Root directory for all downloaded tiles: {documentDir}/tiles/ */
export function tilesRoot(): Directory {
  return new Directory(Paths.document, 'tiles');
}

/** Per-trail directory: {documentDir}/tiles/{trailId}/ */
export function trailTilesDir(trailId: string): Directory {
  return new Directory(Paths.document, 'tiles', trailId);
}

/** Directory where font glyphs are copied for MapLibre: {documentDir}/fonts/ */
export function fontsRoot(): Directory {
  return new Directory(Paths.document, 'fonts');
}

/** Convert a file:// URI to a bare filesystem path for mbtiles:// protocol */
export function uriToPath(uri: string): string {
  let p = uri;
  if (p.startsWith('file://')) p = p.slice('file://'.length);
  if (p.endsWith('/')) p = p.slice(0, -1);
  return p;
}

/** Path to a trail's manifest.json on disk */
export function manifestFile(trailId: string): File {
  return new File(trailTilesDir(trailId), 'manifest.json');
}

// ---------------------------------------------------------------------------
// Tile file generations
// ---------------------------------------------------------------------------

/** Split a tile file name into stem and extension: 'base.mbtiles' → ['base', '.mbtiles']. */
function splitName(name: string): [stem: string, ext: string] {
  const dot = name.lastIndexOf('.');
  return [name.slice(0, dot), name.slice(dot)];
}

/**
 * The next generation of an on-disk tile file name:
 * `base.mbtiles` → `base-1.mbtiles` → `base-2.mbtiles` → …
 *
 * maplibre-native caches the SQLite handle behind an `mbtiles://` URL for the
 * life of the process, keyed by path. Promoting a re-downloaded pack over the
 * path already in that cache leaves the map reading the old — now unlinked, and
 * in the case the "Re-download" button exists for, damaged — inode until the
 * app is force-stopped (#45). So each promotion lands on a path this process
 * has never opened, which is a fresh handle guaranteed by the same path-keyed
 * cache that caused the bug.
 */
export function nextTileFileName(current: string): string {
  const [stem, ext] = splitName(current);
  const match = /^(.*)-(\d+)$/.exec(stem);
  const base = match ? match[1] : stem;
  const generation = match ? Number(match[2]) : 0;
  return `${base}-${generation + 1}${ext}`;
}

/**
 * Is this on-disk name some generation of one of {@link ALL_TILE_FILES} —
 * `base.mbtiles`, `base-3.mbtiles`, `topo50-2.mbtiles` and so on?
 *
 * Used to sweep superseded generations after a promotion. `manifest.json` and
 * in-flight `{name}.part` staging files match nothing here, so the sweep leaves
 * them alone.
 */
export function isTileFileName(name: string): boolean {
  return ALL_TILE_FILES.some((tile) => {
    if (name === tile) return true;
    const [stem, ext] = splitName(tile);
    if (!name.startsWith(`${stem}-`) || !name.endsWith(ext)) return false;
    return /^\d+$/.test(name.slice(stem.length + 1, name.length - ext.length));
  });
}
