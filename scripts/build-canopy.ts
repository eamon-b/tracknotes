/**
 * Tree-canopy density archive for the canopy basemap (`src/lib/basemap-style.ts`).
 *
 * Builds `canopy.pmtiles` with two vector layers:
 *   - `canopy`: polygons with one property, `c`, the canopy class 1..5 of
 *     `CANOPY_CLASSES` (below the first class the ground is open: no feature);
 *   - `coverage`: the area the classes were built for, so the style can paint
 *     the ground over OSM forest there.
 *
 * Source: Hansen/UMD/Google/USGS/NASA Global Forest Change `treecover2000`
 * (% canopy closure in 2000, 30 m, CC BY 4.0), 10°×10° GeoTIFFs.
 *
 * Coverage is every 0.25° cell within BUFFER_KM of a bundled trail (its main
 * track, split at route breaks, plus alternates and side trips), so long
 * trails get corridors rather than bounding boxes. The cells are processed in
 * 1° blocks: each block is warped out of its Hansen tile (averaging, which also
 * smooths), masked to its cells, classified, sieved and polygonised, once per
 * zoom band (a coarse grid for z8–9, a fine one for z10–12). Finished blocks
 * are kept under data/canopy-cache/ with a stamp of their inputs, so a re-run
 * skips them; raw Hansen tiles are cached there too.
 *
 * Usage:
 *   npm run build:canopy                                 # every bundled trail
 *   npm run build:canopy -- --trails overland,te_araroa  # some trails
 *   npm run build:canopy -- --bbox 174.8,-41.3,175.9,-40.3  # only cells in a box
 *   npm run build:canopy -- --cells-only                 # count cells/blocks/tiles, download nothing
 *   npm run build:canopy -- --pack overland              # cut a trail's canopy.mbtiles from the archive
 *
 * Prerequisites: GDAL >= 3.11 (`gdal raster reclassify|sieve|polygonize`),
 * gdalwarp, tippecanoe, tile-join, pmtiles, sqlite3, curl.
 */

import * as fs from 'fs';
import * as path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { fileURLToPath } from 'url';
import { CANOPY_CLASSES, CANOPY_MIN_ZOOM as STYLE_CANOPY_MIN_ZOOM } from '../src/lib/basemap-style.js';
import {
  PROJECT_ROOT,
  ensureDir,
  formatBytes,
  fileSizeBytes,
  validateMbtilesArtifact,
  type MbtilesZoomExpectation,
} from './tile-pipeline.js';

const execFileAsync = promisify(execFile);

// --- Settings -------------------------------------------------------------

/** Coverage grid cell, in degrees. */
export const CELL_DEG = 0.25;
/**
 * How far either side of a trail the classes are built, in km: wide enough
 * that the coverage edge (canopy inside, OSM forest outside) is off screen at
 * a trail page's overview zoom, where 20 km showed as a hard band.
 */
export const BUFFER_KM = 100;
/**
 * A pack's own region for `--pack`: the 20 km corridor `build-tiles.ts` cuts
 * every pack to, not the archive's wider coverage.
 */
export const PACK_BUFFER_KM = 20;
/**
 * Archive bytes per km² of coverage, measured on the build of 2026-12-13
 * (473.9 MB for ~2,383,800 km² at z8–12), for `--cells-only`'s size estimate.
 */
export const ESTIMATE_BYTES_PER_KM2 = 473.9e6 / 2_383_775;
/** Processing block, in degrees: one warp/polygonise per block and band. */
export const BLOCK_DEG = 1;
/** Hansen tiles are 10°×10°, named by their top-left corner. */
export const HANSEN_TILE_DEG = 10;
export const HANSEN_BASE_URL =
  'https://storage.googleapis.com/earthenginepartners-hansen/GFC-2023-v1.11/Hansen_GFC-2023-v1.11_treecover2000';
export const CANOPY_ATTRIBUTION =
  '<a href="https://glad.earthengine.app/view/global-forest-change">Hansen/UMD/Google/USGS/NASA Global Forest Change</a> (CC BY 4.0)';

/** The style draws canopy from this zoom (OSM forest below), so no tiles are built under it. */
export const CANOPY_MIN_ZOOM = STYLE_CANOPY_MIN_ZOOM;
export const CANOPY_MAX_ZOOM = 12;
/** What every canopy archive and pack must actually contain. */
export const CANOPY_ZOOM_EXPECTATION: MbtilesZoomExpectation = {
  minZoom: CANOPY_MIN_ZOOM,
  maxZoom: CANOPY_MAX_ZOOM,
};

/**
 * One generalisation level: the grid the block is averaged onto (degrees,
 * the averaging is the blur), the finer grid that is cubic-spline resampled
 * onto before classing (so class boundaries follow curves rather than the
 * averaging grid's pixel steps), the sieve threshold in pixels of that finer
 * grid (patches of fewer merge into their neighbours), the zooms it is tiled
 * for, and tippecanoe's simplification (in tile units; the finer grid's
 * remaining steps are under it, so they become diagonals). Coarse pixels for
 * low zooms keep those tiles small and continuous instead of a dust of tiny
 * polygons.
 */
export interface CanopyBand {
  name: 'lo' | 'hi';
  resDeg: number;
  smoothDeg: number;
  sievePixels: number;
  minZoom: number;
  maxZoom: number;
  simplification: number;
}

export const CANOPY_BANDS: readonly CanopyBand[] = [
  // ~220 m averages drawn at ~55 m; patches under ~25 ha dropped. MapLibre
  // draws 512 px vector tiles, so z9 tiles are what shows at map zoom 10–11:
  // unsmoothed, their 220 m steps showed on high-DPI screens.
  {
    name: 'lo',
    resDeg: 0.002,
    smoothDeg: 0.0005,
    sievePixels: 96,
    minZoom: CANOPY_MIN_ZOOM,
    maxZoom: 9,
    simplification: 8,
  },
  // ~55 m averages drawn at ~14 m; patches under ~3 ha dropped.
  {
    name: 'hi',
    resDeg: 0.0005,
    smoothDeg: 0.000125,
    sievePixels: 192,
    minZoom: 10,
    maxZoom: CANOPY_MAX_ZOOM,
    simplification: 8,
  },
];

/** Bump when block processing changes, so cached blocks are rebuilt. */
export const BLOCK_PIPELINE_VERSION = 3;

const CACHE_DIR = path.join(PROJECT_ROOT, 'data/canopy-cache');
const HANSEN_DIR = path.join(CACHE_DIR, 'hansen');
const BLOCKS_DIR = path.join(CACHE_DIR, 'blocks');
const OUTPUT_DIR = path.join(PROJECT_ROOT, 'data/canopy');
export const DEFAULT_CANOPY_ARCHIVE = path.join(OUTPUT_DIR, 'canopy.pmtiles');
const DEFAULT_GENERATED_DIR = path.join(PROJECT_ROOT, 'public/data/generated');

// --- Pure: trail lines ----------------------------------------------------

export interface LatLon {
  lat: number;
  lon: number;
}

interface GeneratedTrail {
  config?: { id?: string };
  track?: { points?: LatLon[]; breaks?: { index: number }[] };
  alternates?: { points?: LatLon[] }[];
  sideTrips?: { points?: LatLon[] }[];
}

/**
 * The lines a trail's corridor follows: the main track cut at its route breaks
 * (no corridor across a ferry or lake crossing), then every alternate and
 * side trip.
 */
export function trailLines(trail: GeneratedTrail): LatLon[][] {
  const lines: LatLon[][] = [];
  const points = trail.track?.points ?? [];
  const cuts = (trail.track?.breaks ?? [])
    .map(b => b.index)
    .filter(i => Number.isInteger(i) && i > 0 && i < points.length)
    .sort((a, b) => a - b);
  let start = 0;
  for (const cut of [...cuts, points.length]) {
    if (cut > start) lines.push(points.slice(start, cut));
    start = cut;
  }
  for (const extra of [...(trail.alternates ?? []), ...(trail.sideTrips ?? [])]) {
    if (extra.points && extra.points.length > 0) lines.push(extra.points);
  }
  return lines.filter(line => line.length > 0);
}

const KM_PER_DEG = 111.32;

/** Approximate km between two points (equirectangular; fine at corridor scale). */
export function approxKm(a: LatLon, b: LatLon): number {
  const cos = Math.cos((((a.lat + b.lat) / 2) * Math.PI) / 180);
  return Math.hypot((b.lat - a.lat) * KM_PER_DEG, (b.lon - a.lon) * KM_PER_DEG * cos);
}

/** The line's points with extra ones inserted so no step is longer than `maxStepKm`. */
export function densify(line: LatLon[], maxStepKm: number): LatLon[] {
  if (line.length < 2) return line.slice();
  const out: LatLon[] = [line[0]];
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1];
    const b = line[i];
    const steps = Math.ceil(approxKm(a, b) / maxStepKm);
    for (let s = 1; s < steps; s++) {
      const t = s / steps;
      out.push({ lat: a.lat + (b.lat - a.lat) * t, lon: a.lon + (b.lon - a.lon) * t });
    }
    out.push(b);
  }
  return out;
}

// --- Pure: cells ------------------------------------------------------------

/** A coverage cell, by integer index: its SW corner is (ix, iy) × CELL_DEG. */
export interface Cell {
  ix: number;
  iy: number;
}

export const cellKey = (c: Cell): string => `${c.ix},${c.iy}`;

export function parseCellKey(key: string): Cell {
  const [ix, iy] = key.split(',').map(Number);
  return { ix, iy };
}

export function cellBounds(c: Cell, cellDeg = CELL_DEG): { west: number; south: number; east: number; north: number } {
  return { west: c.ix * cellDeg, south: c.iy * cellDeg, east: (c.ix + 1) * cellDeg, north: (c.iy + 1) * cellDeg };
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/**
 * Add to `into` every cell any part of which lies within `bufferKm` of a
 * point. Distance is measured to the cell's nearest edge, so a trail running
 * just outside a cell still covers it.
 */
export function addCellsNearPoint(
  into: Set<string>,
  p: LatLon,
  bufferKm: number = BUFFER_KM,
  cellDeg: number = CELL_DEG
): void {
  const cos = Math.max(0.01, Math.cos((p.lat * Math.PI) / 180));
  const dLat = bufferKm / KM_PER_DEG;
  const dLon = bufferKm / (KM_PER_DEG * cos);
  const iyMin = Math.floor((p.lat - dLat) / cellDeg);
  const iyMax = Math.floor((p.lat + dLat) / cellDeg);
  const ixMin = Math.floor((p.lon - dLon) / cellDeg);
  const ixMax = Math.floor((p.lon + dLon) / cellDeg);
  for (let iy = iyMin; iy <= iyMax; iy++) {
    const south = iy * cellDeg;
    const nearLat = clamp(p.lat, south, south + cellDeg);
    if (south < -90 || south >= 90) continue;
    for (let ix = ixMin; ix <= ixMax; ix++) {
      const west = ix * cellDeg;
      if (west < -180 || west >= 180) continue;
      const nearLon = clamp(p.lon, west, west + cellDeg);
      const km = Math.hypot((nearLat - p.lat) * KM_PER_DEG, (nearLon - p.lon) * KM_PER_DEG * cos);
      if (km <= bufferKm) into.add(cellKey({ ix, iy }));
    }
  }
}

/** Every cell within `bufferKm` of any of the lines. */
export function cellsForLines(
  lines: LatLon[][],
  bufferKm: number = BUFFER_KM,
  cellDeg: number = CELL_DEG
): Set<string> {
  const cells = new Set<string>();
  // Steps well under a cell, so no cell the line passes near is skipped.
  const step = Math.min(1, bufferKm / 4);
  for (const line of lines) {
    for (const p of densify(line, step)) addCellsNearPoint(cells, p, bufferKm, cellDeg);
  }
  return cells;
}

export interface BBox {
  west: number;
  south: number;
  east: number;
  north: number;
}

/** The cells that overlap the box (edges touching do not count). */
export function filterCellsToBBox(cells: Iterable<string>, box: BBox, cellDeg: number = CELL_DEG): Set<string> {
  const out = new Set<string>();
  for (const key of cells) {
    const b = cellBounds(parseCellKey(key), cellDeg);
    if (b.east > box.west && b.west < box.east && b.north > box.south && b.south < box.north) out.add(key);
  }
  return out;
}

// --- Pure: blocks and Hansen tiles ------------------------------------------

/** A processing block, by its SW corner in whole degrees. */
export interface Block {
  lon: number;
  lat: number;
}

/** `S42E145` for the block whose SW corner is 42°S 145°E. */
export function blockName(b: Block): string {
  const ns = b.lat < 0 ? 'S' : 'N';
  const ew = b.lon < 0 ? 'W' : 'E';
  return `${ns}${String(Math.abs(b.lat)).padStart(2, '0')}${ew}${String(Math.abs(b.lon)).padStart(3, '0')}`;
}

/** The cells grouped by the 1° block that holds them, keyed by block name, each list sorted. */
export function groupCellsByBlock(
  cells: Iterable<string>,
  cellDeg: number = CELL_DEG,
  blockDeg: number = BLOCK_DEG
): Map<string, { block: Block; cells: string[] }> {
  const perBlock = Math.round(blockDeg / cellDeg);
  const groups = new Map<string, { block: Block; cells: string[] }>();
  for (const key of cells) {
    const c = parseCellKey(key);
    const block = { lon: Math.floor(c.ix / perBlock) * blockDeg, lat: Math.floor(c.iy / perBlock) * blockDeg };
    const name = blockName(block);
    let group = groups.get(name);
    if (!group) groups.set(name, (group = { block, cells: [] }));
    group.cells.push(key);
  }
  for (const group of groups.values()) group.cells.sort();
  return groups;
}

/**
 * The Hansen tile holding a block, named by the tile's top-left corner:
 * `40S_140E` covers 40–50°S, 140–150°E; `00N_010W` covers 0–10°S, 10–0°W.
 */
export function hansenTileForBlock(b: Block, blockDeg: number = BLOCK_DEG): string {
  const top = Math.ceil((b.lat + blockDeg) / HANSEN_TILE_DEG) * HANSEN_TILE_DEG;
  const left = Math.floor(b.lon / HANSEN_TILE_DEG) * HANSEN_TILE_DEG;
  const lat = `${String(Math.abs(top)).padStart(2, '0')}${top < 0 ? 'S' : 'N'}`;
  const lon = `${String(Math.abs(left)).padStart(3, '0')}${left < 0 ? 'W' : 'E'}`;
  return `${lat}_${lon}`;
}

export const hansenUrl = (tile: string): string => `${HANSEN_BASE_URL}_${tile}.tif`;

// --- Pure: classification ----------------------------------------------------

/**
 * The `gdal raster reclassify` mapping for the canopy classes: each class's
 * `[min, max)` range of % canopy to its `c`, and everything else (open ground,
 * the masked-out rest of the block) to 0.
 */
export function reclassifyMapping(
  classes: readonly { c: number; min: number; max: number }[] = CANOPY_CLASSES
): string {
  const ranges = [...classes].sort((a, b) => a.min - b.min);
  for (let i = 0; i < ranges.length; i++) {
    const r = ranges[i];
    if (!(r.min < r.max)) throw new Error(`Canopy class ${r.c} has an empty range [${r.min}, ${r.max})`);
    if (r.c < 1 || r.c > 254 || !Number.isInteger(r.c)) throw new Error(`Canopy class ${r.c} is not 1..254`);
    if (i > 0 && ranges[i - 1].max > r.min) throw new Error(`Canopy classes ${ranges[i - 1].c} and ${r.c} overlap`);
  }
  return [...ranges.map(r => `[${r.min},${r.max})=${r.c}`), 'DEFAULT=0'].join('; ');
}

/** What a finished block was built from; a different stamp rebuilds it. */
export function blockStamp(
  cells: readonly string[],
  bands: readonly CanopyBand[] = CANOPY_BANDS,
  mapping: string = reclassifyMapping()
): string {
  return JSON.stringify({
    v: BLOCK_PIPELINE_VERSION,
    mapping,
    bands: bands.map(b => [b.name, b.resDeg, b.smoothDeg, b.sievePixels]),
    cells,
  });
}

/** GeoJSON squares for cells, the cutline that masks a block to its cells. */
export function cellsGeoJson(cells: Iterable<string>, cellDeg: number = CELL_DEG): string {
  const features = [...cells].map(key => {
    const b = cellBounds(parseCellKey(key), cellDeg);
    return {
      type: 'Feature',
      properties: {},
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [b.west, b.south],
            [b.east, b.south],
            [b.east, b.north],
            [b.west, b.north],
            [b.west, b.south],
          ],
        ],
      },
    };
  });
  return JSON.stringify({ type: 'FeatureCollection', features });
}

/**
 * The cells as an Esri ASCII grid (1 = covered, 0 = not) over their bounding
 * box. Polygonising it gives the union of the cells as simple polygons, holes
 * and all, without a geometry library.
 */
export function coverageAsciiGrid(cells: Iterable<string>, cellDeg: number = CELL_DEG): string {
  const list = [...cells].map(parseCellKey);
  if (list.length === 0) throw new Error('No coverage cells');
  const ixMin = Math.min(...list.map(c => c.ix));
  const ixMax = Math.max(...list.map(c => c.ix));
  const iyMin = Math.min(...list.map(c => c.iy));
  const iyMax = Math.max(...list.map(c => c.iy));
  const ncols = ixMax - ixMin + 1;
  const nrows = iyMax - iyMin + 1;
  const rows: Uint8Array[] = Array.from({ length: nrows }, () => new Uint8Array(ncols));
  // Row 0 is the northernmost.
  for (const c of list) rows[iyMax - c.iy][c.ix - ixMin] = 1;
  return [
    `ncols ${ncols}`,
    `nrows ${nrows}`,
    `xllcorner ${ixMin * cellDeg}`,
    `yllcorner ${iyMin * cellDeg}`,
    `cellsize ${cellDeg}`,
    'NODATA_value 0',
    ...rows.map(r => r.join(' ')),
    '',
  ].join('\n');
}

// --- Pure: CLI ----------------------------------------------------------------

export interface CanopyArgs {
  trails: string[] | null;
  bbox: BBox | null;
  cellsOnly: boolean;
  pack: string | null;
  out: string;
  archive: string;
  generatedDir: string;
  bufferKm: number;
  jobs: number;
  downloads: number;
  verbose: boolean;
}

export function parseCanopyArgs(argv: string[]): CanopyArgs {
  const args: CanopyArgs = {
    trails: null,
    bbox: null,
    cellsOnly: false,
    pack: null,
    out: '',
    archive: DEFAULT_CANOPY_ARCHIVE,
    generatedDir: DEFAULT_GENERATED_DIR,
    bufferKm: BUFFER_KM,
    jobs: 8,
    downloads: 3,
    verbose: false,
  };
  const value = (i: number, flag: string): string => {
    const v = argv[i];
    if (v === undefined || v.startsWith('--')) throw new Error(`${flag} needs a value`);
    return v;
  };
  const positiveInt = (v: string, flag: string): number => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1) throw new Error(`${flag} must be a positive integer, got ${v}`);
    return n;
  };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    switch (flag) {
      case '--trails':
        args.trails = value(++i, flag)
          .split(',')
          .map(s => s.trim())
          .filter(Boolean);
        break;
      case '--bbox': {
        const parts = value(++i, flag).split(',').map(Number);
        if (
          parts.length !== 4 ||
          parts.some(n => !Number.isFinite(n)) ||
          parts[0] >= parts[2] ||
          parts[1] >= parts[3]
        ) {
          throw new Error('--bbox must be west,south,east,north');
        }
        args.bbox = { west: parts[0], south: parts[1], east: parts[2], north: parts[3] };
        break;
      }
      case '--cells-only':
        args.cellsOnly = true;
        break;
      case '--pack':
        args.pack = value(++i, flag);
        break;
      case '--out':
        args.out = path.resolve(value(++i, flag));
        break;
      case '--archive':
        args.archive = path.resolve(value(++i, flag));
        break;
      case '--buffer-km':
        args.bufferKm = positiveInt(value(++i, flag), flag);
        break;
      case '--generated-dir':
        args.generatedDir = path.resolve(value(++i, flag));
        break;
      case '--jobs':
        args.jobs = positiveInt(value(++i, flag), flag);
        break;
      case '--downloads':
        args.downloads = positiveInt(value(++i, flag), flag);
        break;
      case '--verbose':
        args.verbose = true;
        break;
      default:
        throw new Error(`Unknown argument: ${flag}`);
    }
  }
  if (!args.out) {
    args.out = args.pack ? path.join(OUTPUT_DIR, 'packs', args.pack, 'canopy.mbtiles') : DEFAULT_CANOPY_ARCHIVE;
  }
  return args;
}

// --- Side effects: commands -------------------------------------------------

async function sh(cmd: string, args: string[], opts: { cwd?: string; verbose?: boolean } = {}): Promise<string> {
  if (opts.verbose) console.log(`    $ ${cmd} ${args.join(' ')}`);
  try {
    const { stdout } = await execFileAsync(cmd, args, { cwd: opts.cwd, maxBuffer: 64 * 1024 * 1024 });
    return stdout.trim();
  } catch (error) {
    const e = error as { stderr?: string; message?: string };
    throw new Error(
      `${cmd} ${args.join(' ')} failed: ${(e.stderr || e.message || '').trim().split('\n').slice(-3).join(' | ')}`,
      { cause: error }
    );
  }
}

async function checkTools(): Promise<void> {
  const missing: string[] = [];
  for (const [cmd, args] of [
    ['gdal', ['raster', 'sieve', '--help']],
    ['gdal', ['raster', 'reclassify', '--help']],
    ['gdal', ['raster', 'polygonize', '--help']],
    ['gdalwarp', ['--version']],
    ['tippecanoe', ['--version']],
    ['tile-join', ['--version']],
    ['pmtiles', ['version']],
    ['sqlite3', ['--version']],
    ['curl', ['--version']],
  ] as const) {
    try {
      await execFileAsync(cmd, [...args]);
    } catch (error) {
      // tippecanoe/tile-join --version exit 1 on some builds but still print.
      const e = error as { code?: unknown; stderr?: string };
      if (e.code === 'ENOENT' || (cmd === 'gdal' && !/Usage/.test(e.stderr ?? ''))) missing.push(`${cmd} ${args[0]}`);
    }
  }
  if (missing.length > 0) {
    throw new Error(`Missing tools: ${missing.join(', ')} (needs GDAL >= 3.11, tippecanoe, tile-join, pmtiles)`);
  }
}

/** Run `tasks` with at most `limit` in flight. */
async function pool<T>(items: T[], limit: number, task: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) await task(items[next++]);
  });
  await Promise.all(workers);
}

/** Download a whole Hansen tile once; later runs reuse it. */
async function ensureHansenTile(tile: string, verbose: boolean): Promise<string> {
  ensureDir(HANSEN_DIR);
  const dest = path.join(HANSEN_DIR, `treecover2000_${tile}.tif`);
  if (fs.existsSync(dest)) return dest;
  const part = `${dest}.part`;
  console.log(`  Downloading Hansen ${tile}...`);
  const started = Date.now();
  // -C - resumes a .part left by an interrupted run.
  await sh('curl', ['-sSfL', '--retry', '5', '--retry-delay', '5', '-C', '-', '-o', part, hansenUrl(tile)], {
    verbose,
  });
  // Opening it checks the download is a whole GeoTIFF, not an error page.
  await sh('gdalinfo', [part]);
  fs.renameSync(part, dest);
  console.log(`    ✓ ${tile}: ${formatBytes(fileSizeBytes(dest))} in ${Math.round((Date.now() - started) / 1000)} s`);
  return dest;
}

const blockDir = (name: string): string => path.join(BLOCKS_DIR, name);
const bandFile = (name: string, band: CanopyBand): string => path.join(blockDir(name), `${band.name}.geojsons`);
const stampFile = (name: string): string => path.join(blockDir(name), 'done.json');

function blockIsDone(name: string, stamp: string): boolean {
  try {
    return (
      fs.readFileSync(stampFile(name), 'utf-8') === stamp && CANOPY_BANDS.every(b => fs.existsSync(bandFile(name, b)))
    );
  } catch {
    return false;
  }
}

/**
 * One block, every band: warp (average) onto the band's grid masked to the
 * block's cells, classify, sieve, polygonise to GeoJSONSeq.
 */
async function processBlock(
  name: string,
  block: Block,
  cells: string[],
  hansenPath: string,
  stamp: string,
  verbose: boolean
): Promise<void> {
  const dir = blockDir(name);
  fs.rmSync(dir, { recursive: true, force: true });
  ensureDir(dir);
  const work = path.join(dir, 'work');
  ensureDir(work);
  const allCells = cells.length === Math.round(BLOCK_DEG / CELL_DEG) ** 2;
  const cutline = path.join(work, 'cells.geojson');
  if (!allCells) fs.writeFileSync(cutline, cellsGeoJson(cells));
  const mapping = reclassifyMapping();
  const te = [block.lon, block.lat, block.lon + BLOCK_DEG, block.lat + BLOCK_DEG].map(String);

  for (const band of CANOPY_BANDS) {
    const avg = path.join(work, `${band.name}-avg.tif`);
    const smooth = path.join(work, `${band.name}-smooth.tif`);
    const cls = path.join(work, `${band.name}-class.tif`);
    const sieved = path.join(work, `${band.name}-sieved.tif`);
    const out = bandFile(name, band);
    // Outside the cells is 0, open ground, with no nodata: the sieve must see
    // open ground as a real class, or a speck of forest surrounded by nodata
    // has no neighbour to merge into and survives.
    await sh(
      'gdalwarp',
      [
        '-q',
        '-overwrite',
        '-te',
        ...te,
        '-tr',
        String(band.resDeg),
        String(band.resDeg),
        '-r',
        'average',
        ...(allCells ? [] : ['-cutline', cutline]),
        '-dstnodata',
        'None',
        '-wo',
        'INIT_DEST=0',
        '-co',
        'COMPRESS=DEFLATE',
        hansenPath,
        avg,
      ],
      { verbose }
    );
    // Cubic spline is approximating, not interpolating: a smooth surface
    // through the averages, so thresholding it gives curved class edges.
    if (band.smoothDeg === band.resDeg) fs.copyFileSync(avg, smooth);
    else
      await sh(
        'gdalwarp',
        [
          '-q',
          '-overwrite',
          '-tr',
          String(band.smoothDeg),
          String(band.smoothDeg),
          '-r',
          'cubicspline',
          '-co',
          'COMPRESS=DEFLATE',
          avg,
          smooth,
        ],
        { verbose }
      );
    await sh('gdal', ['raster', 'reclassify', '-m', mapping, '--ot', 'Byte', '--co', 'COMPRESS=DEFLATE', smooth, cls], {
      verbose,
    });
    await sh('gdal', ['raster', 'edit', '--nodata', 'none', cls], { verbose });
    await sh(
      'gdal',
      ['raster', 'sieve', '-s', String(band.sievePixels), '--co', 'COMPRESS=DEFLATE', cls, sieved],
      // The sieve writes a scratch file into the working directory.
      { verbose, cwd: work }
    );
    // Now 0 is "no feature".
    await sh('gdal', ['raster', 'edit', '--nodata', '0', sieved], { verbose });
    await sh(
      'gdal',
      [
        'raster',
        'polygonize',
        '--attribute-name',
        'c',
        '-l',
        'canopy',
        '-f',
        'GeoJSONSeq',
        '--lco',
        'COORDINATE_PRECISION=6',
        sieved,
        out,
      ],
      { verbose }
    );
  }
  fs.rmSync(work, { recursive: true, force: true });
  fs.writeFileSync(stampFile(name), stamp);
}

// --- Side effects: coverage and tiling -----------------------------------------

/** Read the bundled trails' generated JSON and return each trail's cells. */
function trailCells(generatedDir: string, only: string[] | null, bufferKm: number): Map<string, Set<string>> {
  if (!fs.existsSync(generatedDir)) {
    throw new Error(`${generatedDir} not found: run npm run build:trails first (or pass --generated-dir)`);
  }
  const files = fs
    .readdirSync(generatedDir)
    .filter(f => f.endsWith('.json') && f !== 'index.json')
    .sort();
  const result = new Map<string, Set<string>>();
  for (const file of files) {
    const trail = JSON.parse(fs.readFileSync(path.join(generatedDir, file), 'utf-8')) as GeneratedTrail;
    const id = trail.config?.id ?? path.basename(file, '.json');
    if (only && !only.includes(id)) continue;
    const lines = trailLines(trail);
    if (lines.length === 0) continue;
    result.set(id, cellsForLines(lines, bufferKm));
  }
  if (only) {
    const missing = only.filter(id => !result.has(id));
    if (missing.length > 0) throw new Error(`No generated trail data for: ${missing.join(', ')}`);
  }
  return result;
}

/** The union of the cells as GeoJSON polygons (written to `outPath`). */
async function writeCoverage(cells: Set<string>, workDir: string, outPath: string, verbose: boolean): Promise<void> {
  const grid = path.join(workDir, 'coverage.asc');
  fs.writeFileSync(grid, coverageAsciiGrid(cells));
  fs.writeFileSync(
    path.join(workDir, 'coverage.prj'),
    'GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]]'
  );
  fs.rmSync(outPath, { force: true });
  await sh('gdal', ['raster', 'polygonize', '-l', 'coverage', '-f', 'GeoJSON', grid, outPath], { verbose });
}

/** Concatenate every block's band output into one GeoJSONSeq file. */
function concatBand(names: string[], band: CanopyBand, outPath: string): number {
  const fd = fs.openSync(outPath, 'w');
  let bytes = 0;
  try {
    for (const name of names) {
      const data = fs.readFileSync(bandFile(name, band));
      if (data.length === 0) continue;
      fs.writeSync(fd, data);
      if (data[data.length - 1] !== 0x0a) fs.writeSync(fd, '\n');
      bytes += data.length;
    }
  } finally {
    fs.closeSync(fd);
  }
  return bytes;
}

/**
 * tippecanoe flags for one band. Every polygon of a class carries the same
 * `c`, so `--coalesce --reorder` merges them into a few multipolygons per tile;
 * `--detect-shared-borders` simplifies the borders two classes share the same
 * way on both sides, so simplification opens no slivers between them.
 */
export function bandTippecanoeArgs(
  band: CanopyBand,
  canopyPath: string,
  coveragePath: string,
  outPath: string
): string[] {
  return [
    '-o',
    outPath,
    '--force',
    '-Z',
    String(band.minZoom),
    '-z',
    String(band.maxZoom),
    '-L',
    `canopy:${canopyPath}`,
    '-L',
    `coverage:${coveragePath}`,
    '-y',
    'c',
    '-P',
    '--coalesce',
    '--reorder',
    '--detect-shared-borders',
    `--simplification=${band.simplification}`,
    '--coalesce-smallest-as-needed',
    '--quiet',
    '-n',
    'Tracknotes canopy',
    '-N',
    'Tree-canopy density classes (c = 1..5) and the coverage they were built for',
    '-A',
    CANOPY_ATTRIBUTION,
  ];
}

async function tileArchive(names: string[], cells: Set<string>, outPath: string, verbose: boolean): Promise<void> {
  const work = path.join(OUTPUT_DIR, 'work');
  fs.rmSync(work, { recursive: true, force: true });
  ensureDir(work);
  const coverage = path.join(work, 'coverage.geojson');
  await writeCoverage(cells, work, coverage, verbose);

  const parts: string[] = [];
  for (const band of CANOPY_BANDS) {
    const all = path.join(work, `${band.name}.geojsons`);
    const bytes = concatBand(names, band, all);
    console.log(`  Tiling ${band.name} (z${band.minZoom}–${band.maxZoom}) from ${formatBytes(bytes)} of polygons...`);
    // Relative paths run in the work dir, so the archive's generator_options
    // metadata names no local directories.
    const mbtiles = `${band.name}.mbtiles`;
    await sh('tippecanoe', bandTippecanoeArgs(band, path.basename(all), path.basename(coverage), mbtiles), {
      verbose,
      cwd: work,
    });
    parts.push(mbtiles);
  }

  const joined = path.join(work, 'canopy.mbtiles');
  await sh('tile-join', ['-o', 'canopy.mbtiles', '--force', '--quiet', '-n', 'Tracknotes canopy', ...parts], {
    verbose,
    cwd: work,
  });
  validateMbtilesArtifact(joined, CANOPY_ZOOM_EXPECTATION);
  const largest = await sh('sqlite3', [
    joined,
    'SELECT zoom_level, tile_column, (1 << zoom_level) - 1 - tile_row, length(tile_data) FROM tiles ORDER BY length(tile_data) DESC LIMIT 1;',
  ]);
  const count = await sh('sqlite3', [joined, 'SELECT count(*) FROM tiles;']);

  ensureDir(path.dirname(outPath));
  const tmp = `${outPath}.tmp.pmtiles`;
  await sh('pmtiles', ['convert', joined, tmp], { verbose });
  await sh('pmtiles', ['verify', tmp], { verbose });
  fs.renameSync(tmp, outPath);
  fs.rmSync(work, { recursive: true, force: true });

  const [z, x, y, size] = largest.split('|');
  console.log(`\n  ✓ ${outPath}`);
  console.log(`    ${formatBytes(fileSizeBytes(outPath))}, ${count} tiles, z${CANOPY_MIN_ZOOM}–${CANOPY_MAX_ZOOM}`);
  console.log(`    largest tile ${z}/${x}/${y}: ${formatBytes(Number(size))} (gzipped)`);
}

/**
 * Cut a canopy.mbtiles for an offline pack from the archive: every tile of
 * z8–12 touching `regionPath` (a GeoJSON polygon), converted to MBTiles for
 * MapLibre React Native and validated. Used by build-tiles.ts and `--pack`.
 */
export async function cutCanopyMbtiles(
  archive: string,
  regionPath: string,
  outPath: string,
  verbose = false
): Promise<void> {
  if (!fs.existsSync(archive)) throw new Error(`Canopy archive not found: ${archive} (npm run build:canopy)`);
  ensureDir(path.dirname(outPath));
  const tmpPmtiles = `${outPath}.extract.pmtiles`;
  const tmpMbtiles = `${outPath}.tmp.mbtiles`;
  try {
    await sh(
      'pmtiles',
      [
        'extract',
        archive,
        tmpPmtiles,
        `--region=${regionPath}`,
        `--minzoom=${CANOPY_MIN_ZOOM}`,
        `--maxzoom=${CANOPY_MAX_ZOOM}`,
      ],
      { verbose }
    );
    await sh('tile-join', ['-o', tmpMbtiles, '--force', '--quiet', tmpPmtiles], { verbose });
    validateMbtilesArtifact(tmpMbtiles, CANOPY_ZOOM_EXPECTATION);
    fs.renameSync(tmpMbtiles, outPath);
  } finally {
    fs.rmSync(tmpPmtiles, { force: true });
    fs.rmSync(tmpMbtiles, { force: true });
  }
}

// --- Main ---------------------------------------------------------------------

async function main(): Promise<void> {
  const args = parseCanopyArgs(process.argv.slice(2));
  const started = Date.now();
  const perTrail = trailCells(
    args.generatedDir,
    args.pack ? [args.pack] : args.trails,
    args.pack ? PACK_BUFFER_KM : args.bufferKm
  );

  if (args.pack) {
    // The pack's region is its own 20 km corridor of cells, not the archive's
    // wider coverage: pmtiles extract takes only the tiles touching it.
    const work = path.join(OUTPUT_DIR, 'packs', args.pack);
    ensureDir(work);
    const region = path.join(work, 'region.geojson');
    await writeCoverage(perTrail.get(args.pack)!, work, region, args.verbose);
    await cutCanopyMbtiles(args.archive, region, args.out, args.verbose);
    console.log(`✓ ${args.out}: ${formatBytes(fileSizeBytes(args.out))}`);
    return;
  }

  let cells = new Set<string>();
  for (const [id, set] of perTrail) {
    console.log(`  ${id}: ${set.size} cells`);
    for (const key of set) cells.add(key);
  }
  if (args.bbox) cells = filterCellsToBBox(cells, args.bbox);
  if (cells.size === 0) throw new Error('No coverage cells: check --trails / --bbox');

  const blocks = groupCellsByBlock(cells);
  const byTile = new Map<string, string[]>();
  for (const [name, { block }] of blocks) {
    const tile = hansenTileForBlock(block);
    byTile.set(tile, [...(byTile.get(tile) ?? []), name]);
  }
  const areaKm2 = [...cells].reduce((sum, key) => {
    const b = cellBounds(parseCellKey(key));
    return sum + (CELL_DEG * KM_PER_DEG) ** 2 * Math.cos((((b.south + b.north) / 2) * Math.PI) / 180);
  }, 0);
  console.log(
    `\nCoverage: ${cells.size} cells (~${Math.round(areaKm2).toLocaleString()} km²) in ${blocks.size} blocks ` +
      `from ${byTile.size} Hansen tiles: ${[...byTile.keys()].sort().join(' ')}`
  );
  const uncached = [...byTile.keys()].filter(t => !fs.existsSync(path.join(HANSEN_DIR, `treecover2000_${t}.tif`)));
  console.log(
    `  ${uncached.length} Hansen tile(s) to download (~${uncached.length * 100} MB at ~100 MB each)` +
      (uncached.length ? `: ${uncached.sort().join(' ')}` : '')
  );
  console.log(
    `  Expected archive: ~${formatBytes(areaKm2 * ESTIMATE_BYTES_PER_KM2)} (scaled by area from the last build)`
  );
  if (args.cellsOnly) return;

  await checkTools();

  const stamps = new Map([...blocks].map(([name, g]) => [name, blockStamp(g.cells)]));
  const todo = new Map<string, string[]>();
  for (const [tile, names] of byTile) {
    const pending = names.filter(name => !blockIsDone(name, stamps.get(name)!));
    if (pending.length > 0) todo.set(tile, pending);
  }
  const pendingCount = [...todo.values()].reduce((n, l) => n + l.length, 0);
  console.log(`  ${blocks.size - pendingCount} blocks already built, ${pendingCount} to build\n`);

  const failures: string[] = [];
  let done = 0;
  // Downloads run a few at a time; each tile's blocks start as soon as it lands.
  const tiles = [...todo.keys()].sort();
  const blockQueue: Promise<void>[] = [];
  let active = 0;
  const waiting: (() => void)[] = [];
  const slot = async (): Promise<void> => {
    if (active < args.jobs) {
      active++;
      return;
    }
    await new Promise<void>(resolve => waiting.push(resolve));
  };
  const release = (): void => {
    const next = waiting.shift();
    if (next) next();
    else active--;
  };

  await pool(tiles, args.downloads, async tile => {
    let hansen: string;
    try {
      hansen = await ensureHansenTile(tile, args.verbose);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      failures.push(`${tile}: download failed: ${message}`);
      return;
    }
    for (const name of todo.get(tile)!) {
      blockQueue.push(
        (async () => {
          await slot();
          try {
            const g = blocks.get(name)!;
            await processBlock(name, g.block, g.cells, hansen, stamps.get(name)!, args.verbose);
            done++;
            if (done % 10 === 0 || done === pendingCount) console.log(`    blocks ${done}/${pendingCount}`);
          } catch (error) {
            failures.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
          } finally {
            release();
          }
        })()
      );
    }
  });
  await Promise.all(blockQueue);

  if (failures.length > 0) {
    console.error(`\n✗ ${failures.length} failure(s); re-run to retry (finished blocks are kept):`);
    for (const f of failures) console.error(`  ${f}`);
    process.exit(1);
  }

  const names = [...blocks.keys()].sort();
  await tileArchive(names, cells, args.out, args.verbose);
  console.log(`    built in ${Math.round((Date.now() - started) / 1000)} s`);
}

// Only run as a CLI: tests import the pure helpers, and importing must never
// start a multi-gigabyte download.
const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invokedPath === path.resolve(fileURLToPath(import.meta.url))) {
  main().catch(error => {
    console.error('Fatal error:', error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
