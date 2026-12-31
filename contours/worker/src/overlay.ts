/**
 * Better contours laid over part of a source: where the overlay archive covers
 * a tile it answers instead of the source's own archive, and everywhere else
 * the source answers as before. Free of runtime dependencies (no pmtiles, no
 * Workers globals) so the root suite tests it.
 */

/** A parsed `/{source}/{z}/{x}/{y}.pbf` (`parseTilePath`). */
export interface TilePath {
  source: string;
  z: number;
  x: number;
  y: number;
}

export interface Overlay {
  /** R2 key of the overlay's PMTiles archive. */
  key: string;
  /** The sources it applies to. */
  sources: readonly string[];
  /**
   * The zoom the overlay replaces tiles from. It holds a tile at this zoom for
   * every one it covers, which is how coverage is known: a deeper tile it lacks
   * under one it has is really empty (flat ground), not a hole for the source's
   * lines to show through.
   */
  coverZoom: number;
  /** Inclusive tile range at `coverZoom`, so no request elsewhere reads the overlay. */
  range: { minX: number; maxX: number; minY: number; maxY: number };
}

/** The overlay that may cover a tile, going by source, zoom and range alone. */
export function overlayFor(overlays: readonly Overlay[], tile: TilePath): Overlay | null {
  for (const overlay of overlays) {
    if (!overlay.sources.includes(tile.source) || tile.z < overlay.coverZoom) continue;
    const shift = tile.z - overlay.coverZoom;
    const x = tile.x >> shift;
    const y = tile.y >> shift;
    const { minX, maxX, minY, maxY } = overlay.range;
    if (x >= minX && x <= maxX && y >= minY && y <= maxY) return overlay;
  }
  return null;
}

/** Reads one tile of the overlay: its bytes, or null when it holds none. */
export type ReadTile = (z: number, x: number, y: number) => Promise<ArrayBuffer | null>;

/**
 * The overlay's answer for a tile: its bytes, `'empty'` when the overlay covers
 * the ground and has no lines there, or null when the source should answer.
 */
export async function readOverlay(
  overlay: Overlay,
  tile: TilePath,
  readTile: ReadTile
): Promise<ArrayBuffer | 'empty' | null> {
  const data = await readTile(tile.z, tile.x, tile.y);
  if (data && data.byteLength > 0) return data;
  if (tile.z === overlay.coverZoom) return null;
  const shift = tile.z - overlay.coverZoom;
  const cover = await readTile(overlay.coverZoom, tile.x >> shift, tile.y >> shift);
  return cover && cover.byteLength > 0 ? 'empty' : null;
}
