/**
 * The pure half of the NZ Topo50 offline packs (`scripts/build-topo50.ts`, issue #414):
 * which route lines a section pack covers, which Web Mercator tiles its corridor
 * needs at each zoom, the pack's MBTiles metadata, and the PNG checks the build
 * runs on every tile. No GDAL, no file system: the build script does that.
 *
 * A pack is one island's stretch of a trail, cut from LINZ's NZ Topo50 GeoTIFFs
 * (LDS layer 50767, CC BY 4.0) and served as a raster MBTiles of palette PNGs:
 * a 5 km corridor either side of the route at z8–z14 and a 2 km one at z15
 * (the owner's decision on #414; Topo50's 4.23 m/px is about z15 at NZ latitudes,
 * so z16+ would only be upsampled, and MapLibre overzooms a z15 source itself).
 */

import { splitAtRouteBreaks } from '../../src/lib/route-breaks.js';
import type { RouteBreak } from '../../src/lib/trail-types.js';

/** The one file a Topo50 pack holds; the vector packs' `base`/`contours` never sit beside it. */
export const TOPO50_PACK_FILE = 'topo50.mbtiles';

export const TOPO50_MIN_ZOOM = 8;
export const TOPO50_MAX_ZOOM = 15;

/**
 * Corridor half-width (metres either side of the route) at each zoom.
 * 5 km to z14, 2 km at z15: the z15 tiles are most of a pack's bytes.
 */
export const TOPO50_CORRIDOR_HALF_WIDTH_M: Readonly<Record<number, number>> = {
  8: 5000,
  9: 5000,
  10: 5000,
  11: 5000,
  12: 5000,
  13: 5000,
  14: 5000,
  15: 2000,
};

/** Credit carried in the MBTiles `attribution` (CC BY 4.0: source, licence, and that it was changed). */
export const TOPO50_ATTRIBUTION =
  'NZ Topo50 sourced from the LINZ Data Service, CC BY 4.0; reprojected and tiled by Tracknotes';

/** The LDS layer the GeoTIFFs are exported from. */
export const TOPO50_LDS_LAYER = 50767;
export const TOPO50_LDS_LAYER_URL = 'https://data.linz.govt.nz/layer/50767-nz-topo50-maps/';

export interface Topo50Section {
  /** Pack id suffix: the pack is `<trailId>.topo50-<id>`. */
  id: string;
  /** What the app and the MBTiles `name` call it. */
  label: string;
}

/**
 * Where one section ends and the next begins: the route break whose crossing
 * (last point walked → first point after it) passes nearest `near`, which must be
 * within `maxDistanceKm` of it. Naming a place rather than a break index keeps
 * the split right when the upstream data adds or moves other breaks.
 */
export interface Topo50SectionSplit {
  name: string;
  near: { lat: number; lon: number };
  maxDistanceKm: number;
}

export interface Topo50TrailConfig {
  /** In walking order (NOBO). */
  sections: Topo50Section[];
  /** One fewer than `sections`, in the same order. */
  splits: Topo50SectionSplit[];
}

/**
 * The trails with Topo50 packs. Te Araroa's two are its islands, split at the
 * Cook Strait ferry (Wellington → Ship Cove), so a hiker carries only the island
 * they are on.
 */
export const TOPO50_TRAILS: Readonly<Record<string, Topo50TrailConfig>> = {
  te_araroa: {
    sections: [
      { id: 'north', label: 'North Island' },
      { id: 'south', label: 'South Island' },
    ],
    splits: [{ name: 'Cook Strait', near: { lat: -41.22, lon: 174.5 }, maxDistanceKm: 30 }],
  },
};

export function topo50PackId(trailId: string, sectionId: string): string {
  return `${trailId}.topo50-${sectionId}`;
}

/** Every Topo50 pack id, for checks that walk them all. */
export function allTopo50PackIds(trails: Readonly<Record<string, Topo50TrailConfig>> = TOPO50_TRAILS): string[] {
  return Object.entries(trails).flatMap(([trailId, config]) =>
    config.sections.map(section => topo50PackId(trailId, section.id))
  );
}

// --- Route lines -------------------------------------------------------------

export interface LatLon {
  lat: number;
  lon: number;
}

/** The parts of a built trail (`public/data/generated/<id>.json`) a pack is cut along. */
export interface Topo50TrailInput {
  track: { points: LatLon[]; breaks?: RouteBreak[] };
  alternates?: { name: string; points: LatLon[] }[];
  sideTrips?: { name: string; points: LatLon[] }[];
}

export interface RouteLine {
  name: string;
  points: LatLon[];
}

const EARTH_RADIUS_KM = 6371.0088;

function haversineKm(a: LatLon, b: LatLon): number {
  const toRad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * toRad;
  const dLon = (b.lon - a.lon) * toRad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * toRad) * Math.cos(b.lat * toRad) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** The `points` index of the first point after the break a split names. */
export function findSplitIndex(track: Topo50TrailInput['track'], split: Topo50SectionSplit): number {
  let best: { index: number; km: number } | null = null;
  for (const routeBreak of track.breaks ?? []) {
    const i = routeBreak.index;
    if (!Number.isInteger(i) || i <= 0 || i >= track.points.length) continue;
    const from = track.points[i - 1];
    const to = track.points[i];
    const mid = { lat: (from.lat + to.lat) / 2, lon: (from.lon + to.lon) / 2 };
    const km = haversineKm(mid, split.near);
    if (!best || km < best.km) best = { index: i, km };
  }
  if (!best) throw new Error(`${split.name}: the track has no route breaks to split at`);
  if (best.km > split.maxDistanceKm) {
    throw new Error(
      `${split.name}: the nearest route break is ${best.km.toFixed(1)} km away (at points[${best.index}]), ` +
        `more than ${split.maxDistanceKm} km: has the route changed?`
    );
  }
  return best.index;
}

function nearestPointIndex(points: LatLon[], target: LatLon): number {
  let bestIndex = 0;
  let bestKm = Infinity;
  for (let i = 0; i < points.length; i++) {
    const km = haversineKm(points[i], target);
    if (km < bestKm) {
      bestKm = km;
      bestIndex = i;
    }
  }
  return bestIndex;
}

/**
 * The lines a section's corridor is buffered around: the main track's stretches
 * inside the section, cut at every route break (a ferry or a river with no
 * crossing is never walked, so its straight line gets no corridor), and every
 * alternate and side trip that joins the main track inside it.
 *
 * A variant goes to the section of the main-track point nearest each of its
 * ends; one whose ends fall in different sections is in both.
 */
export function sectionRouteLines(trail: Topo50TrailInput, config: Topo50TrailConfig, sectionId: string): RouteLine[] {
  const sectionIndex = config.sections.findIndex(section => section.id === sectionId);
  if (sectionIndex < 0) {
    throw new Error(`unknown section "${sectionId}" (${config.sections.map(s => s.id).join(', ')})`);
  }
  if (config.splits.length !== config.sections.length - 1) {
    throw new Error(`${config.sections.length} sections need ${config.sections.length - 1} splits`);
  }
  const points = trail.track.points;
  const splitIndices = config.splits.map(split => findSplitIndex(trail.track, split));
  for (let i = 1; i < splitIndices.length; i++) {
    if (splitIndices[i] <= splitIndices[i - 1]) throw new Error('section splits are not in walking order');
  }
  const sectionOfIndex = (index: number): number => splitIndices.filter(split => index >= split).length;

  const start = sectionIndex === 0 ? 0 : splitIndices[sectionIndex - 1];
  const end = sectionIndex === splitIndices.length ? points.length : splitIndices[sectionIndex];
  // Rebase the breaks onto the section's slice so splitAtRouteBreaks cuts it.
  const sectionBreaks = (trail.track.breaks ?? [])
    .filter(b => b.index > start && b.index < end)
    .map(b => ({ ...b, index: b.index - start }));
  const lines: RouteLine[] = splitAtRouteBreaks(points.slice(start, end), sectionBreaks, 'points').map(
    (stretch, i) => ({ name: `main track, stretch ${i + 1}`, points: stretch })
  );

  for (const variant of [...(trail.alternates ?? []), ...(trail.sideTrips ?? [])]) {
    if (variant.points.length === 0) continue;
    const first = sectionOfIndex(nearestPointIndex(points, variant.points[0]));
    const last = sectionOfIndex(nearestPointIndex(points, variant.points[variant.points.length - 1]));
    if (first === sectionIndex || last === sectionIndex) {
      lines.push({ name: variant.name, points: variant.points });
    }
  }
  return lines;
}

export function routeLinesBounds(lines: RouteLine[]): { west: number; south: number; east: number; north: number } {
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  for (const line of lines) {
    for (const p of line.points) {
      west = Math.min(west, p.lon);
      east = Math.max(east, p.lon);
      south = Math.min(south, p.lat);
      north = Math.max(north, p.lat);
    }
  }
  if (!Number.isFinite(west)) throw new Error('no route points');
  return { west, south, east, north };
}

// --- Tiles -------------------------------------------------------------------

export interface TileId {
  z: number;
  x: number;
  y: number;
}

/** Web Mercator sphere radius (EPSG:3857). */
const MERCATOR_RADIUS_M = 6378137;
/** Half the Web Mercator world width, metres. */
export const MERCATOR_HALF_WORLD_M = Math.PI * MERCATOR_RADIUS_M;

/** Fractional tile coordinates of a point at zoom z (XYZ, y down). */
export function lonLatToTileXY(lon: number, lat: number, z: number): { x: number; y: number } {
  const n = 2 ** z;
  const latRad = (lat * Math.PI) / 180;
  return {
    x: ((lon + 180) / 360) * n,
    y: ((1 - Math.asinh(Math.tan(latRad)) / Math.PI) / 2) * n,
  };
}

/** A tile's extent in EPSG:3857 metres. */
export function tileMercatorBounds(tile: TileId): { minX: number; minY: number; maxX: number; maxY: number } {
  const size = (2 * MERCATOR_HALF_WORLD_M) / 2 ** tile.z;
  return {
    minX: -MERCATOR_HALF_WORLD_M + tile.x * size,
    maxX: -MERCATOR_HALF_WORLD_M + (tile.x + 1) * size,
    maxY: MERCATOR_HALF_WORLD_M - tile.y * size,
    minY: MERCATOR_HALF_WORLD_M - (tile.y + 1) * size,
  };
}

/** A tile's extent in degrees. */
export function tileLonLatBounds(tile: TileId): { west: number; south: number; east: number; north: number } {
  const n = 2 ** tile.z;
  const lat = (y: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI;
  return {
    west: (tile.x / n) * 360 - 180,
    east: ((tile.x + 1) / n) * 360 - 180,
    north: lat(tile.y),
    south: lat(tile.y + 1),
  };
}

/** MBTiles rows count from the bottom (TMS). */
export function tmsRow(tile: TileId): number {
  return 2 ** tile.z - 1 - tile.y;
}

export function tileKey(tile: TileId): string {
  return `${tile.z}/${tile.x}/${tile.y}`;
}

function pointBoxDistance(px: number, py: number, x0: number, y0: number, x1: number, y1: number): number {
  const dx = Math.max(x0 - px, 0, px - x1);
  const dy = Math.max(y0 - py, 0, py - y1);
  return Math.hypot(dx, dy);
}

function pointSegmentDistance(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const vx = bx - ax;
  const vy = by - ay;
  const len2 = vx * vx + vy * vy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / len2));
  return Math.hypot(px - (ax + t * vx), py - (ay + t * vy));
}

/** Does segment a→b cross the box (Liang–Barsky)? */
function segmentHitsBox(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number
) {
  let t0 = 0;
  let t1 = 1;
  const dx = bx - ax;
  const dy = by - ay;
  const clip = (p: number, q: number): boolean => {
    if (p === 0) return q >= 0;
    const r = q / p;
    if (p < 0) {
      if (r > t1) return false;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return false;
      if (r < t1) t1 = r;
    }
    return true;
  };
  return clip(-dx, ax - x0) && clip(dx, x1 - ax) && clip(-dy, ay - y0) && clip(dy, y1 - ay);
}

/** Least distance between segment a→b and the box, in the same units. */
export function segmentBoxDistance(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  box: { x0: number; y0: number; x1: number; y1: number }
): number {
  const { x0, y0, x1, y1 } = box;
  if (segmentHitsBox(ax, ay, bx, by, x0, y0, x1, y1)) return 0;
  return Math.min(
    pointBoxDistance(ax, ay, x0, y0, x1, y1),
    pointBoxDistance(bx, by, x0, y0, x1, y1),
    pointSegmentDistance(x0, y0, ax, ay, bx, by),
    pointSegmentDistance(x1, y0, ax, ay, bx, by),
    pointSegmentDistance(x0, y1, ax, ay, bx, by),
    pointSegmentDistance(x1, y1, ax, ay, bx, by)
  );
}

/**
 * Every tile at zoom z with some part within `halfWidthM` (ground metres) of a
 * line: a round-ended buffer, measured in the tile grid with the Mercator scale
 * of each segment's latitude (exact enough over a few km; the corridor is a
 * buffer, not a boundary).
 */
export function corridorTiles(lines: RouteLine[], z: number, halfWidthM: number): TileId[] {
  const n = 2 ** z;
  const found = new Map<string, TileId>();
  for (const line of lines) {
    const pts = line.points.map(p => lonLatToTileXY(p.lon, p.lat, z));
    const segments = pts.length === 1 ? [[0, 0]] : pts.slice(1).map((_, i) => [i, i + 1]);
    for (const [i, j] of segments) {
      const a = pts[i];
      const b = pts[j];
      const midLat = (line.points[i].lat + line.points[j].lat) / 2;
      const metresPerTile = (2 * Math.PI * MERCATOR_RADIUS_M * Math.cos((midLat * Math.PI) / 180)) / n;
      const h = halfWidthM / metresPerTile;
      const xMin = Math.max(0, Math.floor(Math.min(a.x, b.x) - h));
      const xMax = Math.min(n - 1, Math.floor(Math.max(a.x, b.x) + h));
      const yMin = Math.max(0, Math.floor(Math.min(a.y, b.y) - h));
      const yMax = Math.min(n - 1, Math.floor(Math.max(a.y, b.y) + h));
      for (let x = xMin; x <= xMax; x++) {
        for (let y = yMin; y <= yMax; y++) {
          const key = `${z}/${x}/${y}`;
          if (found.has(key)) continue;
          if (segmentBoxDistance(a.x, a.y, b.x, b.y, { x0: x, y0: y, x1: x + 1, y1: y + 1 }) <= h) {
            found.set(key, { z, x, y });
          }
        }
      }
    }
  }
  return [...found.values()].sort((p, q) => p.x - q.x || p.y - q.y);
}

/** The pack's tiles, zoom by zoom, at {@link TOPO50_CORRIDOR_HALF_WIDTH_M}. */
export function planTopo50Tiles(
  lines: RouteLine[],
  halfWidths: Readonly<Record<number, number>> = TOPO50_CORRIDOR_HALF_WIDTH_M
): Map<number, TileId[]> {
  const plan = new Map<number, TileId[]>();
  for (const [zoom, halfWidthM] of Object.entries(halfWidths)) {
    plan.set(Number(zoom), corridorTiles(lines, Number(zoom), halfWidthM));
  }
  return plan;
}

/** The extent of a set of tiles, in degrees. */
export function tilesLonLatBounds(tiles: TileId[]): { west: number; south: number; east: number; north: number } {
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  for (const tile of tiles) {
    const b = tileLonLatBounds(tile);
    west = Math.min(west, b.west);
    south = Math.min(south, b.south);
    east = Math.max(east, b.east);
    north = Math.max(north, b.north);
  }
  if (!Number.isFinite(west)) throw new Error('no tiles');
  return { west, south, east, north };
}

// --- Rendering ---------------------------------------------------------------

/**
 * GDAL resampling for a tile at zoom z. Lanczos where the tile is near the
 * source's 4.23 m/px (z13–z15: a slight upsample at z15, up to ~4× down at z13),
 * keeping lines and lettering sharp; area averaging further out, where each
 * output pixel stands for dozens of source pixels and lanczos rings.
 */
export function topo50Resampling(z: number): 'lanczos' | 'average' {
  return z >= 13 ? 'lanczos' : 'average';
}

// --- Source metadata ---------------------------------------------------------

/**
 * The date LINZ last updated the layer's data, from the `nz-topo50-maps.txt` an
 * LDS export carries ("- updated with new data on 30 Sep 2026"), as YYYY-MM-DD.
 * Null when the line is absent.
 */
export function parseLdsUpdatedDate(text: string): string | null {
  const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  let latest: string | null = null;
  for (const match of text.matchAll(/updated with new data on (\d{1,2}) ([A-Za-z]{3})[a-z]* (\d{4})/g)) {
    const month = months.indexOf(match[2].toLowerCase());
    if (month < 0) continue;
    const date = `${match[3]}-${String(month + 1).padStart(2, '0')}-${match[1].padStart(2, '0')}`;
    if (!latest || date > latest) latest = date;
  }
  return latest;
}

export interface Topo50MetadataInput {
  trailName: string;
  section: Topo50Section;
  /** Extent of the tiles, degrees. */
  bounds: { west: number; south: number; east: number; north: number };
  minZoom: number;
  maxZoom: number;
  /** When LINZ last updated the source (parseLdsUpdatedDate), if known. */
  sourceUpdated: string | null;
  /** Build date, YYYY-MM-DD. */
  built: string;
}

/** The MBTiles `metadata` rows, every one a string as the table stores them. */
export function topo50Metadata(input: Topo50MetadataInput): Record<string, string> {
  const { west, south, east, north } = input.bounds;
  const round = (v: number) => Number(v.toFixed(6));
  const centerZoom = Math.min(input.maxZoom, Math.max(input.minZoom, 10));
  const source = `LINZ Data Service layer ${TOPO50_LDS_LAYER} (${TOPO50_LDS_LAYER_URL})${
    input.sourceUpdated ? `, data updated ${input.sourceUpdated}` : ''
  }`;
  return {
    name: `${input.trailName}: NZ Topo50, ${input.section.label}`,
    description: `NZ Topo50 along ${input.trailName}, ${input.section.label}: a 5 km corridor either side of the route to z14 and 2 km at z15. Source: ${source}. Built ${input.built}.`,
    attribution: TOPO50_ATTRIBUTION,
    format: 'png',
    type: 'baselayer',
    version: input.built,
    minzoom: String(input.minZoom),
    maxzoom: String(input.maxZoom),
    bounds: [west, south, east, north].map(round).join(','),
    center: [round((west + east) / 2), round((south + north) / 2), centerZoom].join(','),
  };
}

// --- PNG checks --------------------------------------------------------------

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export interface PngInfo {
  width: number;
  height: number;
  bitDepth: number;
  /** 3 = palette (indexed), 6 = RGBA. */
  colorType: number;
  /** Palette entries (PLTE), 0 when there is none. */
  paletteSize: number;
  /** tRNS alpha per palette entry, as many as the chunk lists (the rest are opaque). */
  paletteAlpha: number[];
}

/** Read a PNG's header and palette chunks; throws on anything that is not a PNG. */
export function readPngInfo(png: Uint8Array): PngInfo {
  const buf = Buffer.from(png.buffer, png.byteOffset, png.byteLength);
  if (buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) throw new Error('not a PNG');
  let offset = 8;
  let info: PngInfo | null = null;
  while (offset + 8 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.toString('latin1', offset + 4, offset + 8);
    const data = buf.subarray(offset + 8, offset + 8 + length);
    if (data.length !== length) throw new Error(`PNG chunk ${type} is cut off`);
    if (type === 'IHDR') {
      info = {
        width: data.readUInt32BE(0),
        height: data.readUInt32BE(4),
        bitDepth: data[8],
        colorType: data[9],
        paletteSize: 0,
        paletteAlpha: [],
      };
    } else if (!info) {
      throw new Error('PNG does not start with IHDR');
    } else if (type === 'PLTE') {
      info.paletteSize = length / 3;
    } else if (type === 'tRNS' && info.colorType === 3) {
      info.paletteAlpha = [...data];
    } else if (type === 'IDAT') {
      return info;
    } else if (type === 'IEND') {
      break;
    }
    offset += 12 + length;
  }
  throw new Error(info ? 'PNG ends before its image data' : 'PNG has no IHDR');
}

/** A 256×256 palette PNG, as every tile in a pack must be. */
export function isPaletteTile(info: PngInfo): boolean {
  return info.colorType === 3 && info.bitDepth <= 8 && info.width === 256 && info.height === 256;
}

/**
 * True when every palette colour is fully transparent, so the tile draws
 * nothing (pngquant turns an empty tile into a one-colour, alpha-0 palette).
 * Such tiles are left out of the pack; a missing tile draws the same.
 */
export function isBlankPaletteTile(info: PngInfo): boolean {
  return (
    info.colorType === 3 &&
    info.paletteSize > 0 &&
    info.paletteAlpha.length >= info.paletteSize &&
    info.paletteAlpha.slice(0, info.paletteSize).every(alpha => alpha === 0)
  );
}
