/**
 * Topographic Tile Pipeline
 *
 * Generates MBTiles files for each trail from open data:
 *   1. Creates corridor polygon from GPX track (buffered 20km)
 *   2. Clips the Copernicus GLO-30 DEM to the corridor (fetch it first with
 *      fetch-dem-copernicus.ts)
 *   3. Generates contour line vector tiles
 *   4. Extracts base map vector tiles from Protomaps
 *   5. Cuts tree-canopy tiles from the canopy archive (build-canopy.ts), when built
 *   6. Writes tile manifest JSON
 *
 * Prerequisites: gdal (3.6+), tippecanoe, pmtiles CLI
 *
 * Usage:
 *   npx tsx scripts/build-tiles.ts                    # All trails
 *   npx tsx scripts/build-tiles.ts --trail bibbulmun  # Single trail
 *   npx tsx scripts/build-tiles.ts --skip-base        # Skip base map extraction
 *   npx tsx scripts/build-tiles.ts --skip-contours    # Skip contour generation
 *   npx tsx scripts/build-tiles.ts --skip-canopy      # Skip canopy.mbtiles
 */

import * as fs from 'fs';
import * as path from 'path';
import { JSDOM } from 'jsdom';
import type { TrailTileConfig } from '../src/lib/types.js';
import { parseCoordinate } from '../src/lib/parse-coordinate.js';
import {
  PROJECT_ROOT,
  run,
  ensureDir,
  cleanWorkDir,
  formatBytes,
  checkDependencies,
  clipDem,
  generateContours,
  classifyAndTileContours,
  extractBaseTiles,
  writeManifest,
  validateMbtilesArtifact,
  projectedEpsgFor,
  BASE_ZOOM_EXPECTATION,
  CONTOUR_ZOOM_EXPECTATION,
} from './tile-pipeline.js';
import { DEFAULT_DEM_DIR as GLO30_DEM_DIR, demTilePath, tileListCachePath } from './fetch-dem-copernicus.js';
import { demTileName, parseTileListNames, type DemTile } from './lib/world-grid.js';
import { CANOPY_ZOOM_EXPECTATION, DEFAULT_CANOPY_ARCHIVE, cutCanopyMbtiles } from './build-canopy.js';

// --- Path setup ---

const TRAILS_DATA_DIR = path.join(PROJECT_ROOT, 'data/trails');
const TILES_WORK_DIR = path.join(PROJECT_ROOT, 'data/tiles');
const TILES_OUTPUT_DIR = path.join(PROJECT_ROOT, 'public/data/tiles');

// --- Projection per trail ---
// Optional overrides for trails where auto-detection from the track centroid
// isn't suitable. Auto-detection uses projectedEpsgFor() from tile-pipeline.ts:
// MGA (EPSG:283XX, XX = zone) in Australia, UTM elsewhere.

const TRAIL_TILE_CONFIGS: Record<string, TrailTileConfig> = {
  bibbulmun: { epsg: 28350 },
  cape_to_cape: { epsg: 28350 },
  heysen: { epsg: 28354 },
  larapinta: { epsg: 28353 },
  aawt: { epsg: 28355 },
  'hume-and-hovell': { epsg: 28355 },
  // NZTM2000: one transverse Mercator for all of New Zealand. The route spans
  // UTM zones 58-60, so the centroid's UTM zone would stretch both ends.
  te_araroa: { epsg: 2193 },
};

const BUFFER_DISTANCE_METERS = 20_000; // 20km corridor buffer

// --- CLI argument parsing ---

interface CliArgs {
  trail: string | null; // --trail <id> to process single trail
  skipBase: boolean; // --skip-base
  skipContours: boolean; // --skip-contours
  skipCanopy: boolean; // --skip-canopy
  canopyFile: string; // --canopy-file <path> (default data/canopy/canopy.pmtiles)
  protomapsUrl: string | null; // --protomaps-url <url> (remote PMTiles URL)
  protomapsFile: string | null; // --protomaps-file <path> (local PMTiles file)
  verbose: boolean; // --verbose
}

function parseArgs(): CliArgs {
  const args = process.argv.slice(2);
  const result: CliArgs = {
    trail: null,
    skipBase: false,
    skipContours: false,
    skipCanopy: false,
    canopyFile: DEFAULT_CANOPY_ARCHIVE,
    protomapsUrl: null,
    protomapsFile: null,
    verbose: false,
  };

  for (let i = 0; i < args.length; i++) {
    switch (args[i]) {
      case '--trail':
        result.trail = args[++i];
        break;
      case '--skip-base':
        result.skipBase = true;
        break;
      case '--skip-contours':
        result.skipContours = true;
        break;
      case '--skip-canopy':
        result.skipCanopy = true;
        break;
      case '--canopy-file':
        result.canopyFile = path.resolve(args[++i]);
        break;
      case '--protomaps-url':
        result.protomapsUrl = args[++i];
        break;
      case '--protomaps-file':
        result.protomapsFile = args[++i];
        break;
      case '--verbose':
        result.verbose = true;
        break;
      default:
        console.error(`Unknown argument: ${args[i]}`);
        process.exit(1);
    }
  }

  return result;
}

// --- Utility functions (local helpers not shared) ---

// --- GPX track reading ---

interface TrackPoint {
  lat: number;
  lon: number;
}

function readGpxTrackPoints(gpxPath: string): TrackPoint[] {
  const xml = fs.readFileSync(gpxPath, 'utf-8');
  const dom = new JSDOM(xml, { contentType: 'text/xml' });
  const doc = dom.window.document;

  const points: TrackPoint[] = [];
  const fileName = path.basename(gpxPath);

  // Get all track points
  const trkpts = doc.querySelectorAll('trkseg trkpt');
  for (const pt of Array.from(trkpts) as Element[]) {
    points.push({
      lat: parseCoordinate(pt.getAttribute('lat'), 'lat', `trkpt in ${fileName}`),
      lon: parseCoordinate(pt.getAttribute('lon'), 'lon', `trkpt in ${fileName}`),
    });
  }

  // Fall back to route points if no tracks
  if (points.length === 0) {
    const rtepts = doc.querySelectorAll('rte rtept');
    for (const pt of Array.from(rtepts) as Element[]) {
      points.push({
        lat: parseCoordinate(pt.getAttribute('lat'), 'lat', `rtept in ${fileName}`),
        lon: parseCoordinate(pt.getAttribute('lon'), 'lon', `rtept in ${fileName}`),
      });
    }
  }

  return points;
}

function computeBounds(points: TrackPoint[]): { west: number; south: number; east: number; north: number } {
  let west = Infinity,
    south = Infinity,
    east = -Infinity,
    north = -Infinity;
  for (const p of points) {
    if (p.lon < west) west = p.lon;
    if (p.lon > east) east = p.lon;
    if (p.lat < south) south = p.lat;
    if (p.lat > north) north = p.lat;
  }
  return { west, south, east, north };
}

/**
 * Copernicus GLO-30 tiles covering `bounds` plus the corridor buffer.
 *
 * The bucket's land mask (the tileList.txt fetch-dem-copernicus caches) says
 * which 1° tiles exist; a land tile missing on disk fails the build with the
 * command that fetches it, rather than tracing contours with a hole in them.
 */
function glo30TilesForBounds(bounds: { west: number; south: number; east: number; north: number }): string[] {
  // 20 km is < 0.25° of latitude anywhere, and of longitude below ~45°;
  // 0.5° is generous enough at the latitudes the trails reach.
  const pad = 0.5;
  const fetchHint = `npx tsx scripts/fetch-dem-copernicus.ts --bbox ${Math.floor(bounds.west - pad)} ${Math.floor(bounds.south - pad)} ${Math.ceil(bounds.east + pad)} ${Math.ceil(bounds.north + pad)}`;

  const listPath = tileListCachePath(GLO30_DEM_DIR);
  if (!fs.existsSync(listPath)) {
    throw new Error(`Copernicus DEM not fetched (no ${listPath}). Run: ${fetchHint}`);
  }
  const land = parseTileListNames(fs.readFileSync(listPath, 'utf-8'));

  const tiles: DemTile[] = [];
  for (let lon = Math.floor(bounds.west - pad); lon < Math.ceil(bounds.east + pad); lon++) {
    for (let lat = Math.floor(bounds.south - pad); lat < Math.ceil(bounds.north + pad); lat++) {
      tiles.push({ lon, lat });
    }
  }
  const needed = tiles.filter(t => land.has(demTileName(t)));
  const missing = needed.filter(t => !fs.existsSync(demTilePath(GLO30_DEM_DIR, t)));
  if (missing.length > 0) {
    throw new Error(
      `${missing.length} Copernicus DEM tile(s) missing (${missing.slice(0, 5).map(demTileName).join(', ')}${missing.length > 5 ? ', …' : ''}). Run: ${fetchHint}`
    );
  }
  return needed.map(t => demTilePath(GLO30_DEM_DIR, t));
}

// --- Pipeline step functions ---

/**
 * Step 1: Generate corridor polygon from GPX track.
 * Buffers the track by BUFFER_DISTANCE_METERS in the trail's MGA zone,
 * then transforms back to WGS84.
 */
function generateCorridor(gpxPath: string, corridorPath: string, epsg: number, verbose: boolean): void {
  console.log('  Step 1: Generating corridor polygon...');

  const cmd = [
    'ogr2ogr',
    '-f',
    'GeoJSON',
    `"${corridorPath}"`,
    `"${gpxPath}"`,
    '-dialect',
    'sqlite',
    '-sql',
    `"SELECT ST_Union(ST_Transform(ST_Buffer(ST_Transform(geometry, ${epsg}), ${BUFFER_DISTANCE_METERS}), 4326)) AS geometry FROM tracks"`,
  ].join(' ');

  run(cmd, { verbose });
  console.log(`    ✓ Corridor: ${corridorPath}`);
}

// --- Main pipeline ---

interface TrailConfig {
  id: string;
  gpxFile: string;
  country?: string;
}

function findGpxFile(trailDir: string): string | null {
  const files = fs.readdirSync(trailDir);
  return files.find(f => f.toLowerCase().endsWith('.gpx')) || null;
}

function loadTrailConfig(trailDir: string): TrailConfig {
  const configPath = path.join(trailDir, 'trail.json');
  if (!fs.existsSync(configPath)) {
    throw new Error(`No trail.json found in ${trailDir}`);
  }
  const raw = JSON.parse(fs.readFileSync(configPath, 'utf-8'));

  // Resolve GPX file: use trail.json gpxFile if it exists on disk, otherwise search directory
  let gpxFile = raw.gpxFile;
  if (!gpxFile || !fs.existsSync(path.join(trailDir, gpxFile))) {
    const found = findGpxFile(trailDir);
    if (!found) {
      throw new Error(`No GPX file found in ${trailDir}`);
    }
    gpxFile = found;
  }

  return { id: raw.id, gpxFile, country: raw.country };
}

async function processTrail(trailDir: string, args: CliArgs): Promise<void> {
  const config = loadTrailConfig(trailDir);
  const trailId = config.id;
  const dirName = path.basename(trailDir);

  console.log(`\nProcessing trail: ${trailId}`);
  console.log('─'.repeat(40));

  // Get tile config: use explicit override if available, otherwise auto-detect from centroid
  let tileConfig = TRAIL_TILE_CONFIGS[trailId];
  if (!tileConfig) {
    // Read GPX to compute the centroid for projection auto-detection
    const gpxPath_ = path.join(trailDir, config.gpxFile);
    const pts = readGpxTrackPoints(gpxPath_);
    if (pts.length === 0) {
      throw new Error(`No track points found in GPX for trail: ${trailId}`);
    }
    const lonCenter = pts.reduce((sum, p) => sum + p.lon, 0) / pts.length;
    const latCenter = pts.reduce((sum, p) => sum + p.lat, 0) / pts.length;
    const epsg = projectedEpsgFor(lonCenter, latCenter);
    tileConfig = { epsg };
    console.log(
      `  Projection auto-detected: EPSG:${epsg} from centroid ${lonCenter.toFixed(2)}, ${latCenter.toFixed(2)}`
    );
  }

  // Set up working directories
  // Work dir uses filesystem dir name (internal, not uploaded)
  const workDir = path.join(TILES_WORK_DIR, dirName);
  // Output dir uses the canonical trail ID so R2 keys match what the app requests
  const outputDir = path.join(TILES_OUTPUT_DIR, trailId);
  ensureDir(workDir);
  ensureDir(outputDir);

  // Read GPX track
  const gpxPath = path.join(trailDir, config.gpxFile);
  if (!fs.existsSync(gpxPath)) {
    throw new Error(`GPX file not found: ${gpxPath}`);
  }
  const trackPoints = readGpxTrackPoints(gpxPath);
  console.log(`  Track points: ${trackPoints.length}`);

  const bounds = computeBounds(trackPoints);
  console.log(
    `  Bounds: ${bounds.west.toFixed(2)}°E, ${bounds.south.toFixed(2)}°S to ${bounds.east.toFixed(2)}°E, ${bounds.north.toFixed(2)}°S`
  );

  // File paths
  const corridorPath = path.join(workDir, 'corridor.geojson');
  const demPath = path.join(workDir, 'dem_corridor.tif');
  const contoursRawPath = path.join(workDir, 'contours_raw.fgb');
  const contoursClassifiedPath = path.join(workDir, 'contours.fgb');
  const contoursMbtilesPath = path.join(workDir, 'contours.mbtiles');
  const basePmtilesPath = path.join(workDir, 'base.pmtiles');
  const baseMbtilesPath = path.join(workDir, 'base.mbtiles');

  // Output paths (final)
  const outputBaseMbtiles = path.join(outputDir, 'base.mbtiles');
  const outputContoursMbtiles = path.join(outputDir, 'contours.mbtiles');
  const outputCanopyMbtiles = path.join(outputDir, 'canopy.mbtiles');

  // Step 1: Generate corridor polygon
  generateCorridor(gpxPath, corridorPath, tileConfig.epsg, args.verbose);

  // Step 2: Clip DEM (needed for contours). Copernicus GLO-30 everywhere,
  // Australia included: the same source as the world contour archive the app
  // draws online, so a pack shows the same lines as the online map (#228).
  if (!args.skipContours) {
    const demFiles = glo30TilesForBounds(bounds);
    console.log(`  DEM: ${demFiles.length} Copernicus GLO-30 tile(s)`);
    clipDem(corridorPath, demPath, args.verbose, demFiles);
  }

  // Step 3-4: Generate contour tiles
  if (!args.skipContours) {
    generateContours(demPath, contoursRawPath, args.verbose);
    classifyAndTileContours(contoursRawPath, contoursClassifiedPath, contoursMbtilesPath, args.verbose);
    // Validate BEFORE publishing: a bad artifact must not overwrite the
    // known-good file already in the output dir.
    validateMbtilesArtifact(contoursMbtilesPath, CONTOUR_ZOOM_EXPECTATION);
    fs.copyFileSync(contoursMbtilesPath, outputContoursMbtiles);
  }

  // Step 5: Extract base map tiles
  if (!args.skipBase) {
    const protomapsSource =
      args.protomapsUrl || args.protomapsFile || path.join(PROJECT_ROOT, 'data/protomaps/planet.pmtiles');

    if (!args.protomapsUrl && !fs.existsSync(protomapsSource)) {
      console.error(`  ✗ Protomaps source not found: ${protomapsSource}`);
      console.error('    Use --protomaps-url <URL> for remote extraction, or');
      console.error('    use --protomaps-file <path> for a local PMTiles file, or');
      console.error('    download the Protomaps planet file to data/protomaps/planet.pmtiles');
      throw new Error('Protomaps source not found');
    }

    extractBaseTiles(corridorPath, basePmtilesPath, baseMbtilesPath, protomapsSource, args.verbose);
    validateMbtilesArtifact(baseMbtilesPath, BASE_ZOOM_EXPECTATION);
    fs.copyFileSync(baseMbtilesPath, outputBaseMbtiles);
  }

  // Step 6: Canopy tiles, cut from the canopy archive over the same corridor.
  // Optional: a pack without them is complete (the map falls back to OSM
  // forest), and phones that predate canopy download only the files they know
  // (mobile/src/services/tile-paths.ts TILE_FILES), so a missing or failed
  // cut leaves the rest of the pack as it was.
  if (!args.skipCanopy) {
    // Drop last build's file first, so a failed cut cannot ship it as current.
    fs.rmSync(outputCanopyMbtiles, { force: true });
    if (!fs.existsSync(args.canopyFile)) {
      console.log(`  Canopy archive not found (${args.canopyFile}): pack built without canopy.mbtiles`);
    } else {
      console.log('  Cutting canopy tiles...');
      try {
        await cutCanopyMbtiles(args.canopyFile, corridorPath, outputCanopyMbtiles, args.verbose);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.warn(`  ⚠ No canopy.mbtiles for ${trailId}: ${message}`);
        console.warn('    (was the archive built with this trail? npm run build:canopy)');
      }
    }
  }

  // Write manifest (re-validates, covering files not rebuilt this run)
  const manifestFiles = [
    { name: 'base.mbtiles', path: outputBaseMbtiles, expectedZoom: BASE_ZOOM_EXPECTATION },
    { name: 'contours.mbtiles', path: outputContoursMbtiles, expectedZoom: CONTOUR_ZOOM_EXPECTATION },
  ];
  if (fs.existsSync(outputCanopyMbtiles)) {
    manifestFiles.push({ name: 'canopy.mbtiles', path: outputCanopyMbtiles, expectedZoom: CANOPY_ZOOM_EXPECTATION });
  }

  const manifest = writeManifest(trailId, outputDir, bounds, manifestFiles);

  // Clean up work directory
  cleanWorkDir(workDir);

  console.log(`\n  ✓ Complete: ${trailId}`);
  console.log(`    Total size: ${formatBytes(manifest.totalSize)}`);
  console.log(`    Files: ${manifest.files.length}`);
  manifest.files.forEach(f => console.log(`      ${f.name}: ${formatBytes(f.size)}`));
}

async function main(): Promise<void> {
  console.log('Topographic Tile Pipeline');
  console.log('========================\n');

  const args = parseArgs();

  // Check dependencies
  console.log('Checking dependencies...');
  checkDependencies({ skipContours: args.skipContours, skipBase: args.skipBase });
  console.log('  ✓ All dependencies found\n');

  // Ensure output directories exist
  ensureDir(TILES_WORK_DIR);
  ensureDir(TILES_OUTPUT_DIR);

  // Find trail directories
  if (!fs.existsSync(TRAILS_DATA_DIR)) {
    console.error(`Trail data directory not found: ${TRAILS_DATA_DIR}`);
    process.exit(1);
  }

  let trailDirs: string[];

  if (args.trail) {
    // Process single trail
    // Try exact directory name first, then check trail IDs
    let trailDir = path.join(TRAILS_DATA_DIR, args.trail);
    if (!fs.existsSync(trailDir)) {
      // Search by trail ID in trail.json files
      const allDirs = fs
        .readdirSync(TRAILS_DATA_DIR)
        .map(name => path.join(TRAILS_DATA_DIR, name))
        .filter(p => fs.statSync(p).isDirectory());

      const found = allDirs.find(dir => {
        const configPath = path.join(dir, 'trail.json');
        if (!fs.existsSync(configPath)) return false;
        const config = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
        return config.id === args.trail;
      });

      if (!found) {
        console.error(`Trail not found: ${args.trail}`);
        console.error('Available trails:');
        allDirs.forEach(dir => {
          const configPath = path.join(dir, 'trail.json');
          if (fs.existsSync(configPath)) {
            const config = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
            console.error(`  ${config.id} (${path.basename(dir)}/)`);
          }
        });
        process.exit(1);
      }
      trailDir = found;
    }
    trailDirs = [trailDir];
  } else {
    // Process all trails
    trailDirs = fs
      .readdirSync(TRAILS_DATA_DIR)
      .map(name => path.join(TRAILS_DATA_DIR, name))
      .filter(p => fs.statSync(p).isDirectory());
  }

  console.log(`Processing ${trailDirs.length} trail(s)\n`);

  // Process each trail
  const results: { trailId: string; success: boolean; error?: string }[] = [];

  for (const trailDir of trailDirs) {
    try {
      await processTrail(trailDir, args);
      results.push({ trailId: path.basename(trailDir), success: true });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`  ✗ Error: ${message}`);
      results.push({ trailId: path.basename(trailDir), success: false, error: message });
    }
  }

  // Summary
  console.log('\n' + '═'.repeat(40));
  console.log('Summary');
  console.log('═'.repeat(40));

  const succeeded = results.filter(r => r.success);
  const failed = results.filter(r => !r.success);

  if (succeeded.length > 0) {
    console.log(`\n✓ Succeeded (${succeeded.length}):`);
    succeeded.forEach(r => console.log(`  ${r.trailId}`));
  }

  if (failed.length > 0) {
    console.log(`\n✗ Failed (${failed.length}):`);
    failed.forEach(r => console.log(`  ${r.trailId}: ${r.error}`));
  }

  console.log(`\nOutput: ${TILES_OUTPUT_DIR}`);

  // These contours are GLO-30 alone; the published New Zealand packs and the online map carry LiDAR.
  const needLidar = args.skipContours
    ? []
    : trailDirs
        .filter((_, i) => results[i].success)
        .map(loadTrailConfig)
        .filter(config => config.country === 'NZ')
        .map(config => config.id);
  if (needLidar.length > 0) {
    console.warn('\n⚠ Not ready to upload: these New Zealand packs have no LiDAR contours yet. Run');
    console.warn(`    npx tsx scripts/overlay-nz-lidar.ts --lidar <nz-lidar.mbtiles> ${needLidar.join(' ')}`);
    console.warn('    (see contours/docs/nz-lidar-contours.md)');
  }

  if (failed.length > 0) {
    process.exit(1);
  }
}

main().catch(error => {
  console.error('Fatal error:', error);
  process.exit(1);
});
