/**
 * Put the New Zealand LiDAR contours (contours/docs/nz-lidar-contours.md) into
 * the offline packs, so a pack draws the lines the online map does.
 *
 * For each pack: takes the published manifest and its contours.mbtiles (or a
 * pack already in public/data/tiles/, as build-tiles.ts leaves it), swaps every
 * z12-15 tile the LiDAR archive covers for the archive's, and writes the
 * result with a manifest that differs only in that file. Running it on a pack
 * that already has the LiDAR tiles changes nothing on the map.
 *
 * Coverage follows the contour Worker's rule (contours/worker/src/overlay.ts):
 * a z12 tile in the archive covers all the ground under it, so a deeper tile
 * the archive lacks there is removed from the pack too.
 *
 * Run it after build-tiles.ts for any New Zealand trail, which builds from
 * GLO-30 alone. It publishes nothing: `npm run upload:tiles -- <trail...>` does,
 * and skips the files a manifest keeps.
 *
 * Usage:
 *   npx tsx scripts/overlay-nz-lidar.ts --lidar nz-lidar.mbtiles kepler heaphy
 *   (the archive as MBTiles: `tile-join -pk -o nz-lidar.mbtiles nz-lidar.pmtiles`)
 */

import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import type { TileManifest } from '../src/lib/types.js';
import {
  CONTOUR_ZOOM_EXPECTATION,
  PROJECT_ROOT,
  contentAddressedKey,
  ensureDir,
  fileDigests,
  formatBytes,
  validateMbtilesArtifact,
} from './tile-pipeline.js';

const TILE_HOST = process.env.TILE_PUBLIC_URL ?? 'https://data.tracknotes.info';
const CONTOURS = 'contours.mbtiles';
/** The zoom whose tiles mark what the LiDAR archive covers. */
export const COVER_ZOOM = 12;

const sqlString = (text: string): string => `'${text.replace(/'/g, "''")}'`;

/**
 * SQL that lays `lidarPath` over an open pack. Both files use tippecanoe's
 * schema (`map` and `images` behind a `tiles` view). TMS rows shift like XYZ
 * ones: the cover tile is `row >> (z - 12)`.
 *
 * Only ground the pack already has at z12 is replaced, so a pack never grows
 * past its corridor.
 */
export function overlaySql(lidarPath: string): string {
  const covered = `EXISTS (SELECT 1 FROM temp.cover c WHERE c.x = (tile_column >> (zoom_level - ${COVER_ZOOM})) AND c.y = (tile_row >> (zoom_level - ${COVER_ZOOM})))`;
  return [
    `ATTACH ${sqlString(lidarPath)} AS lidar;`,
    'BEGIN;',
    `CREATE TEMP TABLE cover AS SELECT tile_column x, tile_row y FROM lidar.map WHERE zoom_level = ${COVER_ZOOM}
       INTERSECT SELECT tile_column, tile_row FROM main.map WHERE zoom_level = ${COVER_ZOOM};`,
    'CREATE UNIQUE INDEX temp.cover_xy ON cover (x, y);',
    `DELETE FROM main.map WHERE zoom_level >= ${COVER_ZOOM} AND ${covered};`,
    `INSERT INTO main.map SELECT zoom_level, tile_column, tile_row, 'lidar-' || tile_id FROM lidar.map WHERE zoom_level >= ${COVER_ZOOM} AND ${covered};`,
    // Without it each lookup below scans the map: hours on the Te Araroa pack.
    'CREATE INDEX main.map_tile_id ON map (zoom_level, tile_id);',
    `INSERT OR IGNORE INTO main.images SELECT i.zoom_level, i.tile_data, 'lidar-' || i.tile_id FROM lidar.images i
       WHERE EXISTS (SELECT 1 FROM main.map m WHERE m.zoom_level = i.zoom_level AND m.tile_id = 'lidar-' || i.tile_id);`,
    'DELETE FROM main.images WHERE NOT EXISTS (SELECT 1 FROM main.map m WHERE m.zoom_level = images.zoom_level AND m.tile_id = images.tile_id);',
    'DROP INDEX main.map_tile_id;',
    'COMMIT;',
    "SELECT 'covered=' || count(*) FROM temp.cover;",
    'DETACH lidar;',
    'VACUUM;',
  ].join('\n');
}

/** The manifest with its contours entry replaced, and nothing else but the version and total size changed. */
export function withContours(
  manifest: TileManifest,
  file: { size: number; sha256: string; md5: string },
  version: string
): TileManifest {
  if (!manifest.files.some(f => f.name === CONTOURS))
    throw new Error(`${manifest.trailId}: no ${CONTOURS} in manifest`);
  const files = manifest.files.map(f =>
    f.name === CONTOURS ? { name: CONTOURS, ...file, key: contentAddressedKey(CONTOURS, file.sha256) } : f
  );
  return { ...manifest, version, files, totalSize: files.reduce((sum, f) => sum + f.size, 0) };
}

async function overlayPack(trailId: string, lidarPath: string): Promise<void> {
  const dir = path.join(PROJECT_ROOT, 'public/data/tiles', trailId);
  const manifestPath = path.join(dir, 'manifest.json');
  const contoursPath = path.join(dir, CONTOURS);
  ensureDir(dir);

  if (!fs.existsSync(manifestPath)) {
    const response = await fetch(`${TILE_HOST}/${trailId}/manifest.json?m=${Date.now()}`);
    if (!response.ok) throw new Error(`${trailId}: no published manifest (HTTP ${response.status})`);
    fs.writeFileSync(manifestPath, await response.text());
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as TileManifest;
  const entry = manifest.files.find(f => f.name === CONTOURS);
  if (!entry) throw new Error(`${trailId}: no ${CONTOURS} in manifest`);

  if (!fs.existsSync(contoursPath)) {
    const url = `${TILE_HOST}/${trailId}/${entry.key ?? CONTOURS}`;
    execFileSync('curl', ['-sSf', '--retry', '5', '-o', contoursPath, url], { stdio: 'inherit' });
  }
  if (fileDigests(contoursPath).sha256 !== entry.sha256) {
    throw new Error(`${trailId}: ${CONTOURS} is not the file its manifest describes`);
  }

  const work = `${contoursPath}.work`;
  fs.copyFileSync(contoursPath, work);
  const out = execFileSync('sqlite3', ['-bail', work], { input: overlaySql(lidarPath), encoding: 'utf8' });
  const covered = Number(/covered=(\d+)/.exec(out)?.[1] ?? 0);
  if (covered === 0) {
    fs.rmSync(work);
    console.log(`${trailId}: no LiDAR ground, left as it is`);
    return;
  }
  validateMbtilesArtifact(work, CONTOUR_ZOOM_EXPECTATION);

  const size = fs.statSync(work).size;
  const updated = withContours(manifest, { size, ...fileDigests(work) }, new Date().toISOString().split('T')[0]);
  fs.renameSync(work, contoursPath);
  fs.writeFileSync(manifestPath, JSON.stringify(updated, null, 2));
  console.log(`${trailId}: ${covered} z12 tiles from LiDAR, ${formatBytes(entry.size)} → ${formatBytes(size)}`);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const at = args.indexOf('--lidar');
  const lidar = at >= 0 ? args.splice(at, 2)[1] : undefined;
  if (!lidar || !fs.existsSync(lidar) || args.length === 0 || args.some(a => !/^[A-Za-z0-9_]+$/.test(a))) {
    console.error('Usage: npx tsx scripts/overlay-nz-lidar.ts --lidar <nz-lidar.mbtiles> <trail-id>...');
    process.exit(1);
  }
  for (const trailId of args) await overlayPack(trailId, path.resolve(lidar));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(error);
    process.exit(1);
  });
}
