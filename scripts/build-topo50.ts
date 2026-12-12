/**
 * NZ Topo50 offline packs (issue #414): `npm run build:topo50 -- --source <dir> [--trail te_araroa] [--section north|south]`.
 *
 * Cuts LINZ's NZ Topo50 map sheets (the LDS GeoTIFF export of layer 50767,
 * CC BY 4.0) into a raster MBTiles per section of a trail, for the app to
 * offer as an optional download beside the trail's vector pack:
 *   1. Mosaics the sheets into one VRT (EPSG:2193).
 *   2. Plans the tiles: a 5 km corridor either side of the section's route at
 *      z8–z14, 2 km at z15, the main track cut at its route breaks, alternates
 *      and side trips included (scripts/lib/topo50-pack.ts).
 *   3. Renders each tile whole from the sheets (gdalwarp to EPSG:3857, lanczos
 *      at z13–z15, average below), and quantises it to a palette PNG (pngquant).
 *      Tiles with nothing on them (beyond the sheets) are left out.
 *   4. Writes `public/data/tiles/<trailId>.topo50-<section>/topo50.mbtiles` and a
 *      `manifest.json` with `kind: 'raster'`, which `upload:tiles` publishes like
 *      any pack (maintainer only).
 *
 * The tiles come from the GeoTIFF export, never from LINZ's tile service: that
 * service is rate limited and its key is shared (plans/mobile-nz-topo50.md).
 *
 * Prerequisites: GDAL (gdalbuildvrt, gdalwarp, gdal_translate), pngquant, sqlite3;
 * the trail built (`npm run build:trails`). Runbook: docs/topo50-packs.md.
 */

import { execFile, execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { promisify } from 'util';
import {
  PROJECT_ROOT,
  cleanWorkDir,
  ensureDir,
  formatBytes,
  validateMbtilesArtifact,
  writeManifest,
} from './tile-pipeline.js';
import {
  TOPO50_MAX_ZOOM,
  TOPO50_MIN_ZOOM,
  TOPO50_PACK_FILE,
  TOPO50_TRAILS,
  corridorTiles,
  isBlankPaletteTile,
  isPaletteTile,
  parseLdsUpdatedDate,
  planTopo50Tiles,
  readPngInfo,
  routeLinesBounds,
  sectionRouteLines,
  tileKey,
  tileMercatorBounds,
  tilesLonLatBounds,
  tmsRow,
  topo50Metadata,
  topo50PackId,
  topo50Resampling,
  type TileId,
  type Topo50TrailInput,
} from './lib/topo50-pack.js';

const execFileAsync = promisify(execFile);

const GENERATED_DIR = path.join(PROJECT_ROOT, 'public/data/generated');
const WORK_ROOT = path.join(PROJECT_ROOT, 'data/tiles/topo50');
const OUTPUT_ROOT = path.join(PROJECT_ROOT, 'public/data/tiles');
const DEFAULT_SOURCE_DIR = path.join(PROJECT_ROOT, 'data/topo50');

/**
 * Palette size. 64 colours keep Topo50's flat fills, lines and lettering
 * indistinguishable from the full-colour render at 3× zoom: Te Araroa's packs
 * were 428 MB (North Island) and 484 MB (South) in 2026-12; 128 colours cost
 * ~20 % more and 256 ~45 % more (docs/architecture/build-scripts.md).
 */
const DEFAULT_COLORS = 64;

interface CliArgs {
  trail: string;
  sections: string[];
  source: string;
  jobs: number;
  colors: number;
  resume: boolean;
  keepWork: boolean;
}

function usage(message: string): never {
  console.error(message);
  console.error(
    'Usage: npm run build:topo50 -- [--source <dir of LDS GeoTIFFs>] [--trail te_araroa] [--section north] ' +
      '[--jobs N] [--colors 64] [--resume] [--keep-work]'
  );
  process.exit(1);
}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = {
    trail: 'te_araroa',
    sections: [],
    source: DEFAULT_SOURCE_DIR,
    jobs: Math.max(1, os.availableParallelism() - 1),
    colors: DEFAULT_COLORS,
    resume: false,
    keepWork: false,
  };
  const value = (i: number): string => {
    const v = argv[i];
    if (v === undefined || v.startsWith('--')) usage(`${argv[i - 1]} needs a value`);
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    switch (argv[i]) {
      case '--trail':
        args.trail = value(++i);
        break;
      case '--section':
        args.sections.push(value(++i));
        break;
      case '--source':
        args.source = path.resolve(value(++i));
        break;
      case '--jobs':
        args.jobs = Number(value(++i));
        if (!Number.isInteger(args.jobs) || args.jobs < 1) usage('--jobs must be a positive integer');
        break;
      case '--colors':
        args.colors = Number(value(++i));
        if (!Number.isInteger(args.colors) || args.colors < 2 || args.colors > 256) usage('--colors must be 2–256');
        break;
      case '--resume':
        args.resume = true;
        break;
      case '--keep-work':
        args.keepWork = true;
        break;
      default:
        usage(`Unknown argument: ${argv[i]}`);
    }
  }
  return args;
}

function checkDependencies(): void {
  const missing = ['gdalbuildvrt', 'gdalwarp', 'gdal_translate', 'pngquant', 'sqlite3'].filter(tool => {
    try {
      execFileSync('sh', ['-c', `command -v ${tool}`], { stdio: 'ignore' });
      return false;
    } catch {
      return true;
    }
  });
  if (missing.length > 0) {
    throw new Error(`missing ${missing.join(', ')} (Fedora: dnf install gdal pngquant sqlite)`);
  }
}

function loadTrail(trailId: string): { name: string; trail: Topo50TrailInput } {
  const file = path.join(GENERATED_DIR, `${trailId}.json`);
  if (!fs.existsSync(file)) {
    const sync = trailId === 'te_araroa' ? 'npm run sync:te-araroa && ' : '';
    throw new Error(`${file} not found: build the trail first (${sync}npm run build:trails)`);
  }
  const json = JSON.parse(fs.readFileSync(file, 'utf-8'));
  return { name: json.config?.name ?? trailId, trail: json };
}

/**
 * One VRT over every sheet. `-allow_projection_difference -a_srs EPSG:2193`:
 * every sheet is NZTM2000, but a few declare it by EPSG code and the rest by an
 * unnamed WKT of the same projection, which gdalbuildvrt otherwise takes for a
 * different CRS and skips (four sheets in the 2026-12 export). The sheets carry
 * an alpha band, which the VRT composites by (`UseMaskBand`), so the transparent
 * margin of one sheet never covers its neighbour.
 */
function buildSourceVrt(sourceDir: string, workDir: string): { vrt: string; sheets: number } {
  if (!fs.existsSync(sourceDir)) {
    throw new Error(
      `${sourceDir} does not exist: export the GeoTIFFs from LDS and pass --source (docs/topo50-packs.md)`
    );
  }
  const sheets = fs
    .readdirSync(sourceDir)
    .filter(f => /\.tif{1,2}$/i.test(f))
    .sort()
    .map(f => path.join(sourceDir, f));
  if (sheets.length === 0) throw new Error(`no .tif sheets in ${sourceDir}`);
  const list = path.join(workDir, 'sheets.txt');
  fs.writeFileSync(list, sheets.join('\n') + '\n');
  const vrt = path.join(workDir, 'topo50.vrt');
  execFileSync(
    'gdalbuildvrt',
    ['-q', '-overwrite', '-allow_projection_difference', '-a_srs', 'EPSG:2193', '-input_file_list', list, vrt],
    { stdio: ['ignore', 'inherit', 'inherit'] }
  );
  const sources = (fs.readFileSync(vrt, 'utf-8').match(/<SourceFilename/g) ?? []).length;
  const bands = 4;
  if (sources !== sheets.length * bands) {
    throw new Error(`the VRT holds ${sources / bands} of ${sheets.length} sheets: gdalbuildvrt skipped some`);
  }
  return { vrt, sheets: sheets.length };
}

/** The LDS export's layer description, if it is beside the sheets: when LINZ last updated the data. */
function sourceUpdatedDate(sourceDir: string): string | null {
  const file = path.join(sourceDir, 'nz-topo50-maps.txt');
  if (!fs.existsSync(file)) return null;
  return parseLdsUpdatedDate(fs.readFileSync(file, 'utf-8'));
}

/** Environment for every GDAL process: a modest cache each (many run at once), no .aux.xml sidecars. */
const GDAL_ENV = { ...process.env, GDAL_CACHEMAX: '256', GDAL_PAM_ENABLED: 'NO' };

interface RenderResult {
  tile: TileId;
  /** Null for a blank tile, left out of the pack. */
  file: string | null;
}

async function renderTile(
  tile: TileId,
  vrt: string,
  tilesDir: string,
  scratch: string,
  colors: number,
  resume: boolean
): Promise<RenderResult> {
  const out = path.join(tilesDir, `${tile.z}`, `${tile.x}`, `${tile.y}.png`);
  const blankMarker = `${out}.blank`;
  if (resume && fs.existsSync(blankMarker)) return { tile, file: null };
  if (resume && fs.existsSync(out) && isPaletteTile(readPngInfo(fs.readFileSync(out)))) return { tile, file: out };

  const b = tileMercatorBounds(tile);
  const tif = `${scratch}.tif`;
  const rgba = `${scratch}.png`;
  await execFileAsync(
    'gdalwarp',
    [
      '-q',
      '-overwrite',
      '-t_srs',
      'EPSG:3857',
      '-te',
      String(b.minX),
      String(b.minY),
      String(b.maxX),
      String(b.maxY),
      '-ts',
      '256',
      '256',
      '-r',
      topo50Resampling(tile.z),
      '-of',
      'GTiff',
      vrt,
      tif,
    ],
    { env: GDAL_ENV }
  );
  await execFileAsync('gdal_translate', ['-q', '-of', 'PNG', tif, rgba], { env: GDAL_ENV });
  fs.mkdirSync(path.dirname(out), { recursive: true });
  // No dithering: Topo50 is flat fills, lines and lettering, which dithering only speckles (and bloats).
  await execFileAsync('pngquant', [String(colors), '--nofs', '--strip', '--force', '--output', out, rgba]);
  const info = readPngInfo(fs.readFileSync(out));
  if (!isPaletteTile(info)) {
    throw new Error(`tile ${tileKey(tile)}: pngquant wrote colour type ${info.colorType}, not a 256 px palette PNG`);
  }
  if (isBlankPaletteTile(info)) {
    fs.rmSync(out);
    fs.writeFileSync(blankMarker, '');
    return { tile, file: null };
  }
  return { tile, file: out };
}

/**
 * Render every tile, `jobs` at a time. The low zooms go first: a z8 tile reads
 * ~150 km of sheets and takes the better part of a minute, so started last
 * they would leave the run waiting on a few processes.
 */
async function renderAll(tiles: TileId[], vrt: string, workDir: string, args: CliArgs): Promise<RenderResult[]> {
  const tilesDir = path.join(workDir, 'tiles');
  const scratchDir = path.join(workDir, 'scratch');
  ensureDir(scratchDir);
  const queue = [...tiles].sort((a, b) => a.z - b.z || a.x - b.x || a.y - b.y);
  const results: RenderResult[] = [];
  const started = Date.now();
  let next = 0;
  let lastReport = 0;
  const worker = async (slot: number): Promise<void> => {
    const scratch = path.join(scratchDir, `slot-${slot}`);
    while (next < queue.length) {
      const tile = queue[next++];
      results.push(await renderTile(tile, vrt, tilesDir, scratch, args.colors, args.resume));
      if (results.length - lastReport >= 1000 || results.length === queue.length) {
        lastReport = results.length;
        const seconds = (Date.now() - started) / 1000;
        console.log(`    ${results.length}/${queue.length} tiles (z${tile.z}), ${seconds.toFixed(0)} s`);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(args.jobs, queue.length) }, (_, slot) => worker(slot)));
  return results;
}

const sqlString = (value: string): string => `'${value.replace(/'/g, "''")}'`;

/** Write the MBTiles with the sqlite3 CLI, reading each tile from disk (`readfile`). */
function writeMbtiles(file: string, metadata: Record<string, string>, tiles: RenderResult[]): void {
  if (fs.existsSync(file)) fs.rmSync(file);
  const sql = [
    'PRAGMA journal_mode = OFF;',
    'PRAGMA synchronous = OFF;',
    'BEGIN;',
    'CREATE TABLE metadata (name text, value text);',
    'CREATE UNIQUE INDEX metadata_name ON metadata (name);',
    'CREATE TABLE tiles (zoom_level integer, tile_column integer, tile_row integer, tile_data blob);',
    ...Object.entries(metadata).map(([k, v]) => `INSERT INTO metadata VALUES (${sqlString(k)}, ${sqlString(v)});`),
    ...tiles
      .filter(r => r.file !== null)
      .sort((a, b) => a.tile.z - b.tile.z || a.tile.x - b.tile.x || a.tile.y - b.tile.y)
      .map(
        r => `INSERT INTO tiles VALUES (${r.tile.z}, ${r.tile.x}, ${tmsRow(r.tile)}, readfile(${sqlString(r.file!)}));`
      ),
    'CREATE UNIQUE INDEX tile_index ON tiles (zoom_level, tile_column, tile_row);',
    'COMMIT;',
  ].join('\n');
  // stdout ignored: the PRAGMAs echo their result; errors still reach stderr.
  execFileSync('sqlite3', ['-bail', file], { input: sql, stdio: ['pipe', 'ignore', 'inherit'] });
}

const sqlite = (file: string, query: string): string =>
  execFileSync('sqlite3', [file, query], { encoding: 'utf-8' }).trim();

/**
 * What validateMbtilesArtifact cannot know about a raster pack: the format
 * metadata, that every tile is a 256 px palette PNG, and the count per zoom.
 */
function validateRasterPack(file: string, expected: Map<number, number>): void {
  const name = path.basename(file);
  const format = sqlite(file, "SELECT value FROM metadata WHERE name = 'format';");
  if (format !== 'png') throw new Error(`${name} metadata format is "${format}", not png`);
  // IHDR: bytes 17–24 width and height (256, 256), byte 26 colour type (3 = palette).
  const notPalette = Number(
    sqlite(
      file,
      "SELECT count(*) FROM tiles WHERE hex(substr(tile_data, 1, 8)) != '89504E470D0A1A0A' " +
        "OR hex(substr(tile_data, 17, 8)) != '0000010000000100' OR hex(substr(tile_data, 26, 1)) != '03';"
    )
  );
  if (notPalette !== 0) throw new Error(`${name}: ${notPalette} tile(s) are not 256 px palette PNGs`);
  const counts = new Map(
    sqlite(file, 'SELECT zoom_level, count(*) FROM tiles GROUP BY zoom_level;')
      .split('\n')
      .map(line => line.split('|').map(Number) as [number, number])
  );
  for (const [zoom, count] of expected) {
    if ((counts.get(zoom) ?? 0) !== count) {
      throw new Error(`${name} has ${counts.get(zoom) ?? 0} tiles at z${zoom}, expected ${count}`);
    }
  }
  console.log(`    ✓ ${name}: format png, every tile a 256 px palette PNG`);
}

async function buildSection(
  args: CliArgs,
  trailName: string,
  trail: Topo50TrailInput,
  sectionId: string,
  vrt: string,
  sourceUpdated: string | null
): Promise<void> {
  const config = TOPO50_TRAILS[args.trail];
  const section = config.sections.find(s => s.id === sectionId)!;
  const packId = topo50PackId(args.trail, sectionId);
  const started = Date.now();
  console.log(`\n${packId} (${trailName}, ${section.label})`);
  console.log('─'.repeat(40));

  const lines = sectionRouteLines(trail, config, sectionId);
  console.log(`  Route: ${lines.length} line(s): ${lines.map(l => l.name).join('; ')}`);
  const plan = planTopo50Tiles(lines);
  const allTiles = [...plan.values()].flat();
  for (const [zoom, tiles] of plan) console.log(`    z${zoom}: ${tiles.length} tiles`);
  console.log(`    ${allTiles.length} tiles in all`);

  const workDir = path.join(WORK_ROOT, packId);
  if (!args.resume) cleanWorkDir(workDir);
  ensureDir(workDir);
  console.log(`  Rendering (${args.jobs} at a time, ${args.colors} colours)...`);
  const results = await renderAll(allTiles, vrt, workDir, args);

  // A blank tile under the route itself means the export is missing sheets.
  const blank = new Set(results.filter(r => r.file === null).map(r => tileKey(r.tile)));
  const onRoute = corridorTiles(lines, TOPO50_MAX_ZOOM, 0).filter(t => blank.has(tileKey(t)));
  if (onRoute.length > 0) {
    throw new Error(
      `${onRoute.length} tile(s) on the route itself have no map (${onRoute.slice(0, 5).map(tileKey).join(', ')}): ` +
        'is the GeoTIFF export missing sheets?'
    );
  }
  const expected = new Map<number, number>();
  for (const [zoom, tiles] of plan) {
    expected.set(zoom, tiles.filter(t => !blank.has(tileKey(t))).length);
  }
  console.log(`  ${blank.size} blank tile(s) left out (beyond the sheets)`);

  const outputDir = path.join(OUTPUT_ROOT, packId);
  ensureDir(outputDir);
  const workMbtiles = path.join(workDir, TOPO50_PACK_FILE);
  const kept = allTiles.filter(t => !blank.has(tileKey(t)));
  const metadata = topo50Metadata({
    trailName,
    section,
    bounds: tilesLonLatBounds(kept),
    minZoom: TOPO50_MIN_ZOOM,
    maxZoom: TOPO50_MAX_ZOOM,
    sourceUpdated,
    built: new Date().toISOString().slice(0, 10),
  });
  writeMbtiles(workMbtiles, metadata, results);
  // Validate before publishing: a bad build must not overwrite a good pack.
  validateMbtilesArtifact(workMbtiles, { minZoom: TOPO50_MIN_ZOOM, maxZoom: TOPO50_MAX_ZOOM });
  validateRasterPack(workMbtiles, expected);
  const outputMbtiles = path.join(outputDir, TOPO50_PACK_FILE);
  fs.copyFileSync(workMbtiles, outputMbtiles);

  const manifest = writeManifest(
    packId,
    outputDir,
    routeLinesBounds(lines),
    [
      {
        name: TOPO50_PACK_FILE,
        path: outputMbtiles,
        expectedZoom: { minZoom: TOPO50_MIN_ZOOM, maxZoom: TOPO50_MAX_ZOOM },
      },
    ],
    { kind: 'raster', zoomRange: [TOPO50_MIN_ZOOM, TOPO50_MAX_ZOOM] }
  );
  if (!args.keepWork) cleanWorkDir(workDir);

  const minutes = ((Date.now() - started) / 60_000).toFixed(1);
  console.log(`\n  ✓ ${packId}: ${kept.length} tiles, ${formatBytes(manifest.totalSize)}, ${minutes} min`);
  console.log(`    ${outputDir}`);
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const config = TOPO50_TRAILS[args.trail];
  if (!config) usage(`No Topo50 packs are defined for "${args.trail}" (${Object.keys(TOPO50_TRAILS).join(', ')})`);
  const sections = args.sections.length > 0 ? args.sections : config.sections.map(s => s.id);
  for (const id of sections) {
    if (!config.sections.some(s => s.id === id)) {
      usage(`Unknown section "${id}" for ${args.trail} (${config.sections.map(s => s.id).join(', ')})`);
    }
  }

  console.log('NZ Topo50 offline packs');
  console.log('=======================');
  checkDependencies();
  const { name, trail } = loadTrail(args.trail);

  const sharedWork = path.join(WORK_ROOT, `${args.trail}.source`);
  ensureDir(sharedWork);
  const { vrt, sheets } = buildSourceVrt(args.source, sharedWork);
  const sourceUpdated = sourceUpdatedDate(args.source);
  console.log(`Source: ${sheets} sheets in ${args.source}${sourceUpdated ? `, LINZ data of ${sourceUpdated}` : ''}`);

  for (const sectionId of sections) {
    await buildSection(args, name, trail, sectionId, vrt, sourceUpdated);
  }
  if (!args.keepWork) cleanWorkDir(sharedWork);
}

main().catch(error => {
  console.error(`\n✗ ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
