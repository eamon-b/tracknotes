/**
 * World Contour PMTiles Build (sharded, chunked)
 *
 * Generates contour vector tiles for the whole world from the Copernicus GLO-30
 * DEM (`data/dem-glo30/`), one 2°×2° cell at a time, the way the retired
 * Australia build (build-contours-australia.ts, removed in #228) did — same
 * buffered cubicspline warp, same 10 m gdal_contour, same 4 zoom tiers, same
 * `is_index` classification, so the served schema (layer `contour`,
 * `elevation` + `is_index`, z9–15) is identical.
 *
 * Differences from the Australia build:
 *   - Signed global grid (`scripts/lib/world-grid.ts`): cell ids name the SW
 *     corner, e.g. `S26E132`, `N46E006`. Never mix work dirs with the legacy
 *     Australia ids (`E132_S24`, where the S number is the *north* edge).
 *   - The world is built one **shard** (continent-scale cell set) at a time:
 *     one tippecanoe run per shard → `world_{shard}.mbtiles`, then a single
 *     `--join` pass unions the shards into `world.mbtiles` / `world.pmtiles`.
 *     One world-sized tippecanoe merge would repeat the Australia merge pain
 *     (RAM-bound, ~24 h) at ~20× scale.
 *   - Each shard gets its OWN work dir (`data/tiles/contours-world/{shard}/`)
 *     so a shard merge only ever sweeps up its own cells' tier files.
 *   - `--fetch-dem` / `--purge-dem` keep peak DEM disk at shard scale
 *     (100–200 GB) instead of the ~1.1 TB world DEM. Purging is one-way: a
 *     later `--force` rebuild of a purged cell needs `--fetch-dem` again.
 *
 * Cells are resumable: a completed cell writes a `.done` marker and is skipped
 * on re-run (use --force to rebuild).
 *
 * Cell selection precedence: --cell > --bbox > --shard. `--shard` alongside
 * `--cell`/`--bbox` then only names the work dir and the merge output, so a
 * test bbox can be staged into (and merged with) a real shard.
 *
 * Prerequisites: gdal (3.6+), tippecanoe; for --join also tile-join + pmtiles.
 *
 * Usage:
 *   npx tsx contours/scripts/build-contours-world.ts --shard oceania --parallel 16 --purge-dem
 *   npx tsx contours/scripts/build-contours-world.ts --shard oceania --fetch-dem
 *   npx tsx contours/scripts/build-contours-world.ts --shard oceania --merge-only
 *   npx tsx contours/scripts/build-contours-world.ts --shard oceania --cells-only  (stage tiers, no merge)
 *   npx tsx contours/scripts/build-contours-world.ts --shard oceania --merge-only --batches-only  (tile batches, no join)
 *   npx tsx contours/scripts/build-contours-world.ts --shard oceania --merge-only --batches-only --batch 2,3  (just those batches)
 *   npx tsx contours/scripts/build-contours-world.ts --shard oceania --join-batches  (tile-join kept batches)
 *   npx tsx contours/scripts/build-contours-world.ts --cell S26E132 --shard oceania  (child mode, no merge)
 *   npx tsx contours/scripts/build-contours-world.ts --bbox 132 -26 134 -24 --shard oceania
 *   npx tsx contours/scripts/build-contours-world.ts --join     (tile-join shards → world.pmtiles)
 *   npx tsx contours/scripts/build-contours-world.ts --shard oceania --clean-work
 *
 * Remote/detached driver: contours/scripts/remote/run-shard.sh (see
 * contours/docs/world-contours-remote-build.md for the full runbook).
 */

import * as fs from 'fs';
import * as path from 'path';
import { execFile, execFileSync } from 'child_process';
import { fileURLToPath } from 'url';
import {
  PROJECT_ROOT,
  CONTOUR_INTERVAL,
  INDEX_CONTOUR_INTERVAL,
  CONTOUR_WARP_TR_DEG,
  CONTOUR_TIERS,
  CONTOUR_LAYER,
  CONTOUR_ZOOM_EXPECTATION,
  contourTierLayerArg,
  contourTierRenameArgs,
  contourTippecanoeArgs,
  contourSettingsHash,
  installedTippecanoeVersion,
  type ContourTippecanoeOptions,
  renameContourTiers,
  run,
  ensureDir,
  cleanWorkDir,
  formatBytes,
  fileSizeBytes,
  checkDependencies,
  validateMbtilesArtifact,
  type ContourTier,
} from '../../scripts/tile-pipeline.js';
import { DEFAULT_DEM_DIR, demTilePath, tileListCachePath } from '../../scripts/fetch-dem-copernicus.js';
import {
  bufferedDem1DegTiles,
  CELL_BUFFER_DEG,
  cellsForShard,
  dem1DegTiles,
  demTileName,
  enumerateWorldCells,
  parseTileListNames,
  shardForCell,
  worldCellFromId,
  worldShardNames,
  type WorldCell,
} from '../../scripts/lib/world-grid.js';

// --- Constants ---

/** Per-shard cell work dirs live under here: `{base}/{shard}/`. */
const DEFAULT_WORK_BASE = path.join(PROJECT_ROOT, 'data/tiles/contours-world');
const DEFAULT_OUTPUT_DIR = path.join(PROJECT_ROOT, 'public/data/tiles');

/** Work dir / output name used when no shard is named (--bbox / --cell only). */
const CUSTOM_SELECTION_NAME = 'custom';

// Warp resolution (2x the 1 arc-second source density). Shared with the
// per-trail pipeline so offline packs land on identical elevations.
const WARP_TR_DEG = CONTOUR_WARP_TR_DEG;

const CLASSIFIED_LAYER = CONTOUR_LAYER;

/** Tier filename pattern, e.g. `S26E132_z12.fgb`. */
const TIER_FILE_PATTERN = /^([NS]\d{2}[EW]\d{3})_(z\d+)\.fgb$/;
const BATCH_FILE_PATTERN = /^batch-\d{2}\.mbtiles$/;
/** Written by --batches-only once every batch of the shard is built; --join-batches requires it. */
const BATCHES_MANIFEST = 'batches.json';

const FETCH_SCRIPT = path.join(PROJECT_ROOT, 'scripts/fetch-dem-copernicus.ts');

/**
 * Cells per `--fetch-dem` invocation. Cell ids are tiny, but a whole-world
 * `--cells` list would still sit near Linux's 128 KiB per-argument limit; a
 * shard is passed by name instead and only ad-hoc selections chunk through here.
 */
const FETCH_CELL_CHUNK = 1000;

// --- CLI argument parsing ---

interface Bbox {
  west: number;
  south: number;
  east: number;
  north: number;
}

export interface CliArgs {
  shard: string | null;
  bbox: Bbox | null;
  cell: string | null;
  parallel: number;
  force: boolean;
  mergeOnly: boolean;
  cellsOnly: boolean;
  /** Stop after the batch mbtiles are written; keep them for --join-batches (or another machine). */
  batchesOnly: boolean;
  /** Print the shard's batch count (`batch-count: N`) and stop: what a scheduler fans out over. */
  countBatches: boolean;
  /**
   * With --batches-only: tile only these batch indexes (0-based), so separate
   * processes can tile one shard's batches in parallel. null = every batch.
   */
  batches: number[] | null;
  /** Skip cells and tiling: tile-join the batch mbtiles already in the work dir. */
  joinBatches: boolean;
  skipSmooth: boolean;
  verbose: boolean;
  fetchDem: boolean;
  purgeDem: boolean;
  cleanWork: boolean;
  join: boolean;
  /**
   * --join on a small disk: delete the shard files once world.mbtiles is
   * joined (before the world convert), keep world.mbtiles across a failed
   * convert, and delete it once world.pmtiles validates.
   */
  leanDisk: boolean;
  demDir: string;
  /** Explicit override of the *effective* cell work dir (default `{base}/{name}`). */
  workDir: string | null;
  outputDir: string;
}

/**
 * Parse argv (without node/script). Throws rather than exiting so the parsing
 * logic stays testable; `main` turns the throw into a usage error.
 */
export function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = {
    shard: null,
    bbox: null,
    cell: null,
    parallel: 1,
    force: false,
    mergeOnly: false,
    cellsOnly: false,
    batchesOnly: false,
    countBatches: false,
    batches: null,
    joinBatches: false,
    skipSmooth: false,
    verbose: false,
    fetchDem: false,
    purgeDem: false,
    cleanWork: false,
    join: false,
    leanDisk: false,
    demDir: DEFAULT_DEM_DIR,
    workDir: null,
    outputDir: DEFAULT_OUTPUT_DIR,
  };

  const requireValue = (flag: string, value: string | undefined): string => {
    if (value === undefined || value.startsWith('--')) {
      throw new Error(`${flag} requires a value`);
    }
    return value;
  };

  for (let i = 0; i < argv.length; i++) {
    switch (argv[i]) {
      case '--shard':
        args.shard = requireValue('--shard', argv[++i]);
        break;
      case '--bbox': {
        const parts = argv.slice(i + 1, i + 5);
        if (parts.length !== 4) throw new Error('--bbox requires W S E N');
        const [west, south, east, north] = parts.map(Number);
        if ([west, south, east, north].some(v => !Number.isFinite(v))) {
          throw new Error(`--bbox values must be numbers: ${parts.join(' ')}`);
        }
        args.bbox = { west, south, east, north };
        i += 4;
        break;
      }
      case '--cell':
        args.cell = requireValue('--cell', argv[++i]);
        break;
      case '--parallel': {
        const value = parseInt(requireValue('--parallel', argv[++i]), 10);
        if (!Number.isFinite(value) || value < 1) {
          throw new Error('--parallel must be a positive integer');
        }
        args.parallel = value;
        break;
      }
      case '--force':
        args.force = true;
        break;
      case '--merge-only':
        args.mergeOnly = true;
        break;
      case '--cells-only':
        args.cellsOnly = true;
        break;
      case '--batches-only':
        args.batchesOnly = true;
        break;
      case '--count-batches':
        args.countBatches = true;
        break;
      case '--batch': {
        const value = requireValue('--batch', argv[++i]);
        const indexes = value.split(',').map(v => v.trim());
        if (indexes.some(v => !/^\d+$/.test(v))) {
          throw new Error(`--batch takes comma-separated batch indexes (0-based), got '${value}'`);
        }
        args.batches = [...new Set(indexes.map(Number))].sort((a, b) => a - b);
        break;
      }
      case '--join-batches':
        args.joinBatches = true;
        break;
      case '--skip-smooth':
        args.skipSmooth = true;
        break;
      case '--verbose':
        args.verbose = true;
        break;
      case '--fetch-dem':
        args.fetchDem = true;
        break;
      case '--purge-dem':
        args.purgeDem = true;
        break;
      case '--clean-work':
        args.cleanWork = true;
        break;
      case '--join':
        args.join = true;
        break;
      case '--lean-disk':
        args.leanDisk = true;
        break;
      case '--dem-dir':
        args.demDir = path.resolve(requireValue('--dem-dir', argv[++i]));
        break;
      case '--work-dir':
        args.workDir = path.resolve(requireValue('--work-dir', argv[++i]));
        break;
      case '--output-dir':
        args.outputDir = path.resolve(requireValue('--output-dir', argv[++i]));
        break;
      default:
        throw new Error(`Unknown argument: ${argv[i]}`);
    }
  }

  if (args.shard !== null && !worldShardNames().includes(args.shard)) {
    throw new Error(`Unknown shard "${args.shard}". Known shards: ${worldShardNames().join(', ')}`);
  }

  if (!args.join && !args.shard && !args.bbox && !args.cell) {
    throw new Error('One of --shard, --bbox or --cell is required (or --join)');
  }

  // The two halves of a shard build. Asking for both at once is always a typo,
  // and silently honouring one of them would stage tiers the caller thinks were
  // already merged (or vice versa).
  if (args.cellsOnly && args.mergeOnly) {
    throw new Error('--cells-only and --merge-only are opposites; pass at most one');
  }
  // The merge itself splits the same way: batches, then the join of those
  // batches. Each half is a separate invocation so a join that crawls (or has
  // to run on faster storage) never costs the hours of tiling behind it.
  if (args.batchesOnly && args.joinBatches) {
    throw new Error('--batches-only and --join-batches are opposites; pass at most one');
  }
  // A subset of batches is never a whole shard: only --batches-only can stop
  // there, and --join-batches then joins the full set.
  if (args.batches && !args.batchesOnly) {
    throw new Error('--batch needs --batches-only (join the full set with --join-batches)');
  }
  if (args.cellsOnly && (args.batchesOnly || args.joinBatches)) {
    throw new Error('--cells-only never merges, so --batches-only/--join-batches make no sense with it');
  }
  if (args.leanDisk && !args.join) {
    throw new Error('--lean-disk only applies to --join');
  }
  // Counting reads the staged tiers and nothing else; any other merge flag
  // would mean the caller expected work to be done.
  if (args.countBatches && (args.cellsOnly || args.batchesOnly || args.joinBatches)) {
    throw new Error(
      '--count-batches only reads the staged tiers; pass it without --cells-only/--batches-only/--join-batches'
    );
  }
  // Joining needs no cells, and the tiers are usually gone (--clean-work) by then.
  if (args.joinBatches || args.countBatches) args.mergeOnly = true;

  return args;
}

/** Name for the work dir / merge output: the shard, else `custom`. */
export function selectionName(args: { shard: string | null }): string {
  return args.shard ?? CUSTOM_SELECTION_NAME;
}

/**
 * The effective cell work dir. Per-shard by default so a shard's tippecanoe
 * merge only ever sweeps up its own cells; `--work-dir` overrides it outright
 * (that is also how the parent hands the exact directory to `--cell` children).
 */
export function effectiveWorkDir(args: CliArgs): string {
  return args.workDir ?? path.join(DEFAULT_WORK_BASE, selectionName(args));
}

/** Merged shard artifact name, e.g. `world_oceania.mbtiles`. */
export function shardMbtilesName(args: { shard: string | null }): string {
  return `world_${selectionName(args)}.mbtiles`;
}

/**
 * Cells selected by the flags, in id order. Precedence --cell > --bbox >
 * --shard: the narrower selection wins, and `--shard` then only names the work
 * dir and merge output.
 */
export function selectCells(args: CliArgs): WorldCell[] {
  if (args.cell) {
    const cell = worldCellFromId(args.cell);
    if (!cell) {
      throw new Error(`Invalid cell ID: ${args.cell} (expected an even-degree world cell like S26E132)`);
    }
    return [cell];
  }
  if (args.bbox) return enumerateWorldCells(args.bbox);
  if (args.shard) return cellsForShard(args.shard);
  return [];
}

// --- Per-cell paths ---

function cellTierPath(workDir: string, cellId: string, tier: ContourTier): string {
  return path.join(workDir, `${cellId}_${tier.suffix}.fgb`);
}

function cellDoneMarker(workDir: string, cellId: string): string {
  return path.join(workDir, `${cellId}.done`);
}

/** Written after a batch's tippecanoe exits 0; a killed run leaves a headerless mbtiles and no marker. */
export function batchDoneMarker(batchPath: string): string {
  return `${batchPath}.done`;
}

/** A batch's file name in the work dir, e.g. `batch-03.mbtiles` (index 0-based). */
export function batchFileName(index: number): string {
  return `batch-${String(index).padStart(2, '0')}.mbtiles`;
}

/**
 * The cells half of a batch's `.done` label: what went in, e.g.
 * `2 cells, 1.5 MB (S26E132…S26E134)`. Also the line logged for the batch.
 */
export function batchCellsLabel(cells: string[], bytes: number): string {
  return `${cells.length} cells, ${formatBytes(bytes)} (${cells[0]}…${cells[cells.length - 1]})`;
}

/** The full `.done` label: the cells, then the tippecanoe release and settings (see batchSettingsLabel). */
export function batchDoneLabel(cellsLabel: string, settings: string): string {
  return `${cellsLabel}, ${settings}`;
}

/**
 * Whether a batch left by an earlier run can be reused: its mbtiles and marker
 * both exist and the marker names exactly the cells and settings this run
 * would tile it with. `markerText` is null when there is no marker.
 */
export function canReuseBatch(batchExists: boolean, markerText: string | null, label: string): boolean {
  return batchExists && markerText === label;
}

/** What a complete --batches-only run tiled: --join-batches joins exactly these and nothing else. */
export interface BatchesManifest {
  count: number;
  /** labels[i] is batch i's `.done` label. */
  labels: string[];
  /** batchSettingsLabel() of the run that tiled them. */
  settings: string;
}

/**
 * Why the kept batches cannot be joined, or [] when they can. The batch files
 * present must be exactly `batch-00`…`batch-(count-1)`, none missing and none
 * extra (a stray batch from another run would be joined silently), each with
 * the `.done` label the manifest recorded, all tiled with this run's settings.
 * `markers` maps a batch file name to its marker text (null when absent).
 */
export function joinBatchesProblems(
  manifest: BatchesManifest,
  presentFiles: string[],
  markers: Map<string, string | null>,
  settings: string
): string[] {
  const problems: string[] = [];
  if (
    !Number.isInteger(manifest.count) ||
    manifest.count < 1 ||
    !Array.isArray(manifest.labels) ||
    manifest.labels.length !== manifest.count
  ) {
    return [`${BATCHES_MANIFEST} is malformed (count ${manifest.count}, ${manifest.labels?.length ?? 0} labels)`];
  }
  if (manifest.settings !== settings) {
    problems.push(
      `the batches were tiled with ${manifest.settings}, not this run's ${settings}; ` +
        're-run --merge-only --batches-only from the tiers'
    );
  }
  const expected = Array.from({ length: manifest.count }, (_, i) => batchFileName(i));
  const present = new Set(presentFiles);
  const missing = expected.filter(f => !present.has(f));
  const extra = presentFiles.filter(f => !expected.includes(f));
  if (missing.length > 0) problems.push(`missing ${missing.join(', ')} of ${manifest.count} batches`);
  if (extra.length > 0) problems.push(`unexpected ${extra.join(', ')} (the manifest lists ${manifest.count} batches)`);
  expected.forEach((f, i) => {
    if (!present.has(f)) return;
    const marker = markers.get(f) ?? null;
    if (marker === null) problems.push(`${f} has no .done marker (tippecanoe was killed mid-write?)`);
    else if (marker !== manifest.labels[i]) problems.push(`${f}'s .done marker does not match ${BATCHES_MANIFEST}`);
  });
  return problems;
}

/**
 * Temp output for a batch being tiled: renamed to the batch's real name only
 * once tippecanoe has exited 0, so the real name never holds a half-written
 * file. Per process, so two --batch runs tiling the same batch never share one.
 * Never matches BATCH_FILE_PATTERN.
 */
export function batchTempPath(batchPath: string, pid: number): string {
  return batchPath.replace(/\.mbtiles$/, `.${pid}.partial.mbtiles`);
}

/**
 * The --batch indexes that name no batch of a shard with `batchCount` batches.
 * Empty when every index is in range (or no subset was asked for).
 */
export function outOfRangeBatches(onlyBatches: number[] | null, batchCount: number): number[] {
  return onlyBatches ? onlyBatches.filter(i => i >= batchCount) : [];
}

/**
 * The tippecanoe options every world merge tiles with. One object, passed to
 * both tippecanoeMerge() and the batch marker's settings hash, so the hash
 * cannot describe settings other than the ones the batch was tiled with.
 */
const WORLD_CONTOUR_OPTIONS: ContourTippecanoeOptions = {};

let settingsLabel: string | undefined;

/**
 * The tail of a batch `.done` label naming the tippecanoe release and
 * settings it was tiled with. A batch is reused only when its whole label
 * matches, so one built with other settings (the untiered archives before
 * 2026-10, or any later change to the quality bundle) or by another release
 * (TIPPECANOE_ANY_VERSION=1, another box) is re-tiled rather than shipped.
 */
export function batchSettingsLabel(): string {
  settingsLabel ??=
    `tippecanoe ${installedTippecanoeVersion() ?? 'unknown'} ` +
    `settings ${contourSettingsHash(WORLD_CONTOUR_OPTIONS)}`;
  return settingsLabel;
}

function mosaicVrtPath(workDir: string): string {
  return path.join(workDir, 'dem_mosaic.vrt');
}

// --- DEM helpers ---

/** The cell's four 1° DEM tiles that are actually on disk. */
export function localDemTilesForCell(demDir: string, cell: WorldCell): string[] {
  return dem1DegTiles(cell)
    .filter(tile => fs.existsSync(demTilePath(demDir, tile)))
    .map(demTileName);
}

/**
 * Every 1° DEM tile the cell's *buffered* warp window reads. Defined next to
 * the grid so the fetcher downloads exactly what the build opens and
 * `--purge-dem` refcounts exactly what the build still needs.
 */
export const bufferedDemTilesForCell = bufferedDem1DegTiles;

/**
 * How many of this run's still-pending cells need each 1° DEM tile. Computed up
 * front so `--purge-dem` can delete a tile the moment the last cell that reads
 * it is done, without ever deleting one a queued cell still needs.
 */
export function demRefCounts(cells: WorldCell[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const cell of cells) {
    for (const tile of bufferedDemTilesForCell(cell)) {
      const name = demTileName(tile);
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  }
  return counts;
}

/**
 * Drop a completed cell's claim on its DEM tiles and delete the ones nothing
 * pending still needs. Returns the bytes freed.
 *
 * The mosaic VRT keeps listing the deleted files, which is fine: GDAL opens VRT
 * sources lazily and no remaining cell reads a window that overlaps them.
 */
export function purgeCellDem(cell: WorldCell, counts: Map<string, number>, demDir: string, verbose: boolean): number {
  let freed = 0;
  for (const tile of bufferedDemTilesForCell(cell)) {
    const name = demTileName(tile);
    const remaining = (counts.get(name) ?? 0) - 1;
    counts.set(name, Math.max(0, remaining));
    if (remaining > 0) continue;
    const filePath = demTilePath(demDir, tile);
    if (!fs.existsSync(filePath)) continue;
    freed += fs.statSync(filePath).size;
    fs.unlinkSync(filePath);
    if (verbose) console.log(`    purged DEM ${name}.tif`);
  }
  return freed;
}

/** Copernicus land mask from the cached tile list, when it has been fetched. */
function cachedLandTiles(demDir: string): Set<string> | null {
  const listPath = tileListCachePath(demDir);
  if (!fs.existsSync(listPath) || fs.statSync(listPath).size === 0) return null;
  return parseTileListNames(fs.readFileSync(listPath, 'utf-8'));
}

/**
 * Download the GLO-30 tiles this run's cells need, by spawning the fetcher.
 * A whole shard is passed by name (its cell list would be enormous); anything
 * else goes as chunked `--cells` lists.
 */
function fetchDemForCells(cells: WorldCell[], args: CliArgs): void {
  const commonArgs = ['--dem-dir', args.demDir, '--parallel', String(Math.max(2, args.parallel))];
  const invocations: string[][] = [];

  if (!args.cell && !args.bbox && args.shard) {
    invocations.push(['--shard', args.shard, ...commonArgs]);
  } else {
    for (let i = 0; i < cells.length; i += FETCH_CELL_CHUNK) {
      const chunk = cells.slice(i, i + FETCH_CELL_CHUNK).map(c => c.id);
      invocations.push(['--cells', chunk.join(','), ...commonArgs]);
    }
  }

  for (const invocation of invocations) {
    execFileSync('npx', ['tsx', FETCH_SCRIPT, ...invocation], {
      cwd: PROJECT_ROOT,
      stdio: ['ignore', 'inherit', 'inherit'],
    });
  }
}

// --- Pipeline steps ---

/**
 * gdalbuildvrt flags that keep the mosaic on the DEM's own pixel grid.
 *
 * GLO-30 pixels are 1 arc-second wide to 50° and wider beyond it. Left to its
 * default (`average`), gdalbuildvrt picks a width between the two for a shard
 * that holds both, and copies pixels into it by nearest neighbour: heights then
 * slide up to half a pixel east or west and jump back, over and over along each
 * parallel. `highest` keeps 1 arc-second pixels and `bilinear` places the wider
 * ones properly. Use `demMosaicArgs`, which also lines the grid up.
 */
const DEM_MOSAIC_ARGS = ['-resolution', 'highest', '-r', 'bilinear', '-vrtnodata', '-9999'] as const;

const ARC_SECOND = 1 / 3600;

/** Whole pixels added to the west, to hold half of GLO-30's widest (10 arc-second) pixel. */
const MOSAIC_WEST_PAD_PX = 10;

/**
 * The gdalbuildvrt flags for these DEM files, with the extent pinned to the
 * 1 arc-second tiles' grid.
 *
 * A GLO-30 tile starts half its own pixel west of its degree line, and
 * gdalbuildvrt starts its grid at the westernmost tile. Where that is a wide
 * tile past 50°, every 1 arc-second tile would sit a fraction of a pixel off
 * the grid and `bilinear` would blur it, so the west edge is given here instead.
 * Files not named like GLO-30 tiles (`N46E006.tif`) get no extent: their grid
 * is not known.
 */
export function demMosaicArgs(files: readonly string[]): string[] {
  const corners = files.map(f => /^([NS])(\d{2})([EW])(\d{3})\.tif$/i.exec(path.basename(f)));
  if (files.length === 0 || corners.some(c => c === null)) return [...DEM_MOSAIC_ARGS];

  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  for (const c of corners) {
    const lat = Number(c![2]) * (c![1].toUpperCase() === 'S' ? -1 : 1);
    const lon = Number(c![4]) * (c![3].toUpperCase() === 'W' ? -1 : 1);
    west = Math.min(west, lon);
    south = Math.min(south, lat);
    east = Math.max(east, lon + 1);
    north = Math.max(north, lat + 1);
  }
  const extent = [
    west - (MOSAIC_WEST_PAD_PX + 0.5) * ARC_SECOND,
    south + 0.5 * ARC_SECOND,
    east - 0.5 * ARC_SECOND,
    north + 0.5 * ARC_SECOND,
  ];
  return [...DEM_MOSAIC_ARGS, '-te', ...extent.map(v => v.toFixed(12))];
}

/**
 * Build a VRT mosaic of ALL DEM tiles in the GLO-30 dir.
 *
 * The parent rebuilds this every run: a VRT left over from an earlier run would
 * not list tiles fetched since, and cells over those tiles would silently warp
 * nothing but nodata.
 */
function buildDemMosaic(demDir: string, vrtPath: string, verbose: boolean): void {
  if (!fs.existsSync(demDir)) {
    throw new Error(`DEM directory not found: ${demDir} (run scripts/fetch-dem-copernicus.ts)`);
  }

  const demFiles = fs.readdirSync(demDir).filter(f => f.toLowerCase().endsWith('.tif'));
  if (demFiles.length === 0) {
    throw new Error(`No DEM files found in ${demDir} (run scripts/fetch-dem-copernicus.ts)`);
  }

  console.log(`  Found ${demFiles.length} DEM tiles`);

  // gdalbuildvrt reads the file list from an argument file to avoid
  // command-line length limits — world-wide this is ~26,000 tiles.
  const listPath = vrtPath.replace(/\.vrt$/, '_files.txt');
  fs.writeFileSync(listPath, demFiles.map(f => path.join(demDir, f)).join('\n'));
  run(`gdalbuildvrt ${demMosaicArgs(demFiles).join(' ')} -input_file_list "${listPath}" "${vrtPath}"`, { verbose });
  fs.unlinkSync(listPath);

  console.log(`  ✓ VRT mosaic: ${vrtPath}`);
}

/**
 * Process a single cell: warp+smooth a buffered window from the DEM mosaic,
 * generate contours, then classify + clip to the exact cell extent + split
 * into zoom-tier FlatGeobufs in a single ogr2ogr pass per tier.
 *
 * Identical to the Australia build's processCell, minus its positive-degrees-
 * south coordinate flip: world cells carry real signed latitudes.
 */
function processCell(cell: WorldCell, args: CliArgs, workDir: string): void {
  const cellId = cell.id;
  const demPath = path.join(workDir, `${cellId}_dem.tif`);
  const rawPath = path.join(workDir, `${cellId}_raw.fgb`);

  try {
    // 1: Clip + (optionally) smooth in one warp from the mosaic.
    //    Buffered extent so smoothing matches the neighbouring cell.
    const resampling = args.skipSmooth ? 'near' : 'cubicspline';
    run(
      [
        'gdalwarp',
        '-overwrite',
        `-te ${cell.west - CELL_BUFFER_DEG} ${cell.south - CELL_BUFFER_DEG} ${cell.east + CELL_BUFFER_DEG} ${cell.north + CELL_BUFFER_DEG}`,
        `-r ${resampling}`,
        `-tr ${WARP_TR_DEG} ${WARP_TR_DEG}`,
        // -tap aligns every cell's pixel grid to the same global -tr lattice.
        // Without it, adjacent cells (whose -te origins differ by 2°, not a
        // multiple of -tr) sample the DEM ~0.24px apart and smoothed elevations
        // diverge by several metres at the shared edge — contour lines would
        // dangle at every cell boundary instead of meeting.
        '-tap',
        '-dstnodata -9999',
        '-co COMPRESS=LZW',
        '-co TILED=YES',
        '-co BIGTIFF=YES',
        `"${mosaicVrtPath(workDir)}"`,
        `"${demPath}"`,
      ].join(' '),
      { verbose: args.verbose }
    );

    // 2: Generate contours. GLO-30 samples are float32 metres, so the interval
    //    and the integer tier arithmetic below mean the same thing they did
    //    for SRTM's integer samples.
    if (fs.existsSync(rawPath)) fs.unlinkSync(rawPath);
    run(
      [
        'gdal_contour',
        '-a elevation',
        `-i ${CONTOUR_INTERVAL}`,
        '-snodata -9999',
        '-f FlatGeobuf',
        `"${demPath}"`,
        `"${rawPath}"`,
      ].join(' '),
      { verbose: args.verbose }
    );

    // 3: Per tier: classify (is_index), filter, and clip back to the exact
    //    cell extent so adjacent cells don't duplicate features.
    for (const tier of CONTOUR_TIERS) {
      const tierPath = cellTierPath(workDir, cellId, tier);
      if (fs.existsSync(tierPath)) fs.unlinkSync(tierPath);
      run(
        [
          'ogr2ogr',
          '-f FlatGeobuf',
          `"${tierPath}"`,
          `"${rawPath}"`,
          `-nln ${CLASSIFIED_LAYER}`,
          // Clipping can split a contour into a MultiLineString; promote the
          // layer type so mixed geometries write cleanly.
          '-nlt PROMOTE_TO_MULTI',
          `-clipsrc ${cell.west} ${cell.south} ${cell.east} ${cell.north}`,
          '-dialect sqlite',
          '-sql',
          `"SELECT geometry, elevation, CAST(CASE WHEN (CAST(elevation AS INTEGER) % ${INDEX_CONTOUR_INTERVAL}) = 0 THEN 1 ELSE 0 END AS INTEGER) AS is_index FROM 'contour' WHERE ${tier.where}"`,
        ].join(' '),
        { verbose: args.verbose }
      );
    }

    fs.writeFileSync(cellDoneMarker(workDir, cellId), new Date().toISOString());
  } finally {
    // Intermediates are per-cell and large; always clean them.
    if (fs.existsSync(demPath)) fs.unlinkSync(demPath);
    if (fs.existsSync(rawPath)) fs.unlinkSync(rawPath);
  }
}

/**
 * Run cells, optionally in parallel by spawning this script with --cell <id>.
 * The work dir is passed explicitly so a child stages into the same per-shard
 * directory as its parent.
 */
async function processCells(
  cells: WorldCell[],
  args: CliArgs,
  workDir: string,
  onCellDone: (cell: WorldCell) => void
): Promise<{ cellId: string; success: boolean; error?: string }[]> {
  const results: { cellId: string; success: boolean; error?: string }[] = [];

  if (args.parallel <= 1) {
    for (let i = 0; i < cells.length; i++) {
      const cell = cells[i];
      console.log(`  [${i + 1}/${cells.length}] ${cell.id}...`);
      try {
        processCell(cell, args, workDir);
        results.push({ cellId: cell.id, success: true });
        onCellDone(cell);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error(`  ✗ ${cell.id}: ${message}`);
        results.push({ cellId: cell.id, success: false, error: message });
      }
    }
    return results;
  }

  const scriptPath = new URL(import.meta.url).pathname;
  const childArgs = ['--work-dir', workDir, '--dem-dir', args.demDir];
  if (args.skipSmooth) childArgs.push('--skip-smooth');
  if (args.verbose) childArgs.push('--verbose');
  if (args.force) childArgs.push('--force');

  const queue = [...cells];
  let completed = 0;

  const runNext = async (): Promise<void> => {
    for (;;) {
      const cell = queue.shift();
      if (!cell) return;
      await new Promise<void>(resolve => {
        execFile(
          'npx',
          ['tsx', scriptPath, '--cell', cell.id, ...childArgs],
          {
            cwd: PROJECT_ROOT,
            maxBuffer: 50 * 1024 * 1024,
          },
          (error, stdout, stderr) => {
            completed++;
            if (args.verbose) {
              if (stdout) process.stdout.write(stdout);
              if (stderr) process.stderr.write(stderr);
            }
            if (error) {
              console.error(`  ✗ [${completed}/${cells.length}] ${cell.id}: ${error.message.split('\n')[0]}`);
              results.push({ cellId: cell.id, success: false, error: error.message });
            } else {
              console.log(`  ✓ [${completed}/${cells.length}] ${cell.id}`);
              results.push({ cellId: cell.id, success: true });
              onCellDone(cell);
            }
            resolve();
          }
        );
      });
    }
  };

  await Promise.all(Array.from({ length: Math.min(args.parallel, cells.length) }, () => runNext()));

  return results;
}

/**
 * Input bytes per tippecanoe batch.
 *
 * tippecanoe serialises every input feature to a temp spill, splits it into
 * sorted bins, and then merges those bins in a SINGLE thread. The bin count
 * scales with input size, and the merge reads all bins concurrently — so on
 * rotational storage a large batch degenerates into thousands of interleaved
 * seek streams. Measured on the 2026-09 world build (80 cores, 251 GB RAM,
 * ~170 GB of page cache, PERC H730 spinning array):
 *
 *   europe         331 cells                       merged in  4h31m
 *   oceania        447 cells                       merged in ~2h
 *   asia-west      893 cells / 376 GB              23h, zero tiles written
 *   north-america  982 cells                       16h, zero tiles written
 *   asia-east     1102 cells                       17h, zero tiles written
 *
 * Batching by CELL COUNT is the wrong unit and was tried first: asia-west's
 * leading 400 cells (Ethiopia -> Caucasus -> Iran -> Karakoram) are the most
 * contour-dense on Earth at 640 MB/cell against a 421 MB/cell shard average,
 * so a "400 cell" batch was 256 GB of input. It opened 1160 spill bins and the
 * single merge thread consumed roughly one bin per three minutes: ~2 MB/s and
 * a 1:1 read:write ratio became ~38 MB/s and a 1:1 ratio. Better, still a
 * thrash, still measured in days.
 *
 * So batches are capped by bytes. 90 GB keeps the spill (empirically ~0.39x
 * input) near 35 GB and the bin count in the hundreds, which is the regime
 * where europe and oceania merged without thrashing. A single cell larger than
 * the cap still gets its own batch rather than being split, because a cell's
 * tiers must be tiled together or it loses zoom levels.
 *
 * Batches are joined with tile-join, exactly as joinShards() already unions the
 * shards themselves.
 */
const MERGE_BATCH_BYTES = 90 * 1024 * 1024 * 1024;

/**
 * Group cells into consecutive batches whose input bytes stay under `maxBytes`.
 *
 * Consecutive in sorted-cell-id order, so batches stay geographically compact
 * and only tiles straddling a seam get re-encoded.
 */
export function batchCellsByBytes(cellIds: string[], bytesByCell: Map<string, number>, maxBytes: number): string[][] {
  const batches: string[][] = [];
  let current: string[] = [];
  let currentBytes = 0;

  for (const id of cellIds) {
    const cellBytes = bytesByCell.get(id) ?? 0;
    // Close the batch before adding a cell that would push it over, unless the
    // batch is empty — an oversized single cell has to go somewhere.
    if (current.length > 0 && currentBytes + cellBytes > maxBytes) {
      batches.push(current);
      current = [];
      currentBytes = 0;
    }
    current.push(id);
    currentBytes += cellBytes;
  }
  if (current.length > 0) batches.push(current);

  return batches;
}

export type MergeMode = 'full' | 'batches-only' | 'join-batches' | 'count-batches';

/** Which half (or both) of a shard merge the flags ask for. */
export function mergeModeFor(args: { joinBatches: boolean; batchesOnly: boolean; countBatches?: boolean }): MergeMode {
  if (args.countBatches) return 'count-batches';
  return args.joinBatches ? 'join-batches' : args.batchesOnly ? 'batches-only' : 'full';
}

/**
 * Merge every completed cell's tier FlatGeobufs in this shard's work dir into
 * one .mbtiles with tippecanoe.
 *
 * Shards above MERGE_BATCH_BYTES are tiled in cache-resident batches and then
 * tile-joined. Cells are clipped disjoint and batches are contiguous runs of
 * the sorted cell ids, so only tiles straddling a batch seam get re-encoded —
 * the same seam cost joinShards() already pays between shards.
 *
 * Invoked via execFileSync with an argv array, NOT through run()/execSync:
 * hundreds of cells x 4 tiers of -L arguments as a single shell string would
 * sit at ~95% of Linux's per-argument limit (MAX_ARG_STRLEN, 128KiB) and fail
 * with E2BIG at the end of a multi-hour build. As separate argv entries the
 * limit is the full ARG_MAX (~2MB).
 */
function mergeToMbtiles(
  workDir: string,
  outputPath: string,
  verbose: boolean,
  mode: MergeMode = 'full',
  onlyBatches: number[] | null = null
): void {
  // The tiers are normally gone by join time (--clean-work), so this must not
  // scan them.
  if (mode === 'join-batches') {
    joinKeptBatches(workDir, outputPath, verbose);
    return;
  }

  // Grouped by cell, not flat: a batch must contain every tier of every cell it
  // covers, or that cell loses zoom levels.
  const layerArgsByCell = new Map<string, string[]>();
  // Batches are capped by input bytes, so the scan totals each cell as it goes.
  const bytesByCell = new Map<string, number>();
  let fileCount = 0;
  let skipped = 0;

  for (const file of fs.readdirSync(workDir).sort()) {
    const m = file.match(TIER_FILE_PATTERN);
    if (!m) continue;
    const tier = CONTOUR_TIERS.find(t => t.suffix === m[2]);
    if (!tier || !worldCellFromId(m[1])) {
      console.warn(`  ⚠ Skipping ${file} — not on the canonical cell grid`);
      skipped++;
      continue;
    }
    // A cell that died mid-tier-loop leaves partial files without a .done
    // marker; merging them would silently drop part of that cell's contours.
    if (!fs.existsSync(cellDoneMarker(workDir, m[1]))) {
      console.warn(`  ⚠ Skipping ${file} — cell has no .done marker (incomplete build; re-run without --merge-only)`);
      skipped++;
      continue;
    }
    const filePath = path.join(workDir, file);
    const cellArgs = layerArgsByCell.get(m[1]) ?? [];
    cellArgs.push('-L', contourTierLayerArg(filePath, tier));
    layerArgsByCell.set(m[1], cellArgs);
    bytesByCell.set(m[1], (bytesByCell.get(m[1]) ?? 0) + fileSizeBytes(filePath));
    fileCount++;
  }

  if (fileCount === 0) {
    throw new Error(`No cell tier files found in ${workDir} — nothing to merge`);
  }

  const cellIds = [...layerArgsByCell.keys()].sort();
  const totalBytes = [...bytesByCell.values()].reduce((a, b) => a + b, 0);
  const batches = batchCellsByBytes(cellIds, bytesByCell, MERGE_BATCH_BYTES);

  console.log(
    `  Merging ${fileCount} tier files (${formatBytes(totalBytes)}) from ${workDir}` +
      (skipped ? ` (${skipped} skipped)` : '') +
      (batches.length > 1 ? ` in ${batches.length} batches of ≤${formatBytes(MERGE_BATCH_BYTES)}` : '')
  );

  // The scheduler's question (contours/scripts/remote/drive-world.sh): how many
  // --batch processes can this shard's merge be split into? A one-batch shard
  // never is (its merge takes the single-run path below and ignores batch-00).
  if (mode === 'count-batches') {
    console.log(`batch-count: ${batches.length}`);
    return;
  }

  // tippecanoe spills tens of GB of temporary sort files to /tmp by default;
  // on tmpfs that exhausts the quota mid-merge. Keep temps next to the data.
  const tmpDir = path.join(workDir, 'tmp');
  ensureDir(tmpDir);

  // One batch is the whole shard: tile it in one run, then fold the tier
  // layers into `contour` with the same tile-join a batched shard gets.
  const missing = outOfRangeBatches(onlyBatches, batches.length);
  if (missing.length > 0) {
    throw new Error(
      `--batch ${missing.join(',')}: this shard has ${batches.length} batch(es), numbered 0-${batches.length - 1}`
    );
  }

  if (batches.length === 1 && mode === 'full') {
    const tieredPath = path.join(workDir, 'shard.tiered.mbtiles');
    if (fs.existsSync(tieredPath)) fs.unlinkSync(tieredPath);
    tippecanoeMerge(
      cellIds.flatMap(id => layerArgsByCell.get(id)!),
      tieredPath,
      tmpDir,
      verbose
    );
    console.log(`    folding tier layers → ${path.basename(outputPath)}`);
    renameContourTiers(tieredPath, outputPath, { verbose });
    fs.unlinkSync(tieredPath);
    console.log(`  ✓ Shard mbtiles: ${outputPath} (${formatBytes(fileSizeBytes(outputPath))})`);
    return;
  }

  const manifestPath = path.join(workDir, BATCHES_MANIFEST);
  // The batch set is about to change; a manifest is rewritten below only once
  // every batch is built again.
  if (fs.existsSync(manifestPath)) fs.unlinkSync(manifestPath);
  const labels: string[] = [];
  const batchPaths: string[] = [];
  try {
    batches.forEach((cells, i) => {
      const batchPath = path.join(workDir, batchFileName(i));
      const batchBytes = cells.reduce((a, id) => a + (bytesByCell.get(id) ?? 0), 0);
      const cellsLabel = batchCellsLabel(cells, batchBytes);
      const label = batchDoneLabel(cellsLabel, batchSettingsLabel());
      labels.push(label);
      if (onlyBatches && !onlyBatches.includes(i)) return;
      console.log(`    batch ${i + 1}/${batches.length}: ${cellsLabel}`);
      // A batch is hours of single-threaded tippecanoe. Its marker records what
      // went in — the cells and the tippecanoe settings — so a re-run after a
      // crash (or a --batches-only run followed by a full one) reuses it rather
      // than tiling the same cells again, and never reuses one tiled with
      // other settings.
      const marker = batchDoneMarker(batchPath);
      const markerText = fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8') : null;
      if (canReuseBatch(fs.existsSync(batchPath), markerText, label)) {
        console.log(`      ↺ ${path.basename(batchPath)} already built (${formatBytes(fileSizeBytes(batchPath))})`);
        batchPaths.push(batchPath);
        return;
      }
      // Never inherit a batch (or marker) whose label does not match this run.
      if (fs.existsSync(marker)) fs.unlinkSync(marker);
      if (fs.existsSync(batchPath)) fs.unlinkSync(batchPath);
      // Tiled under a per-process temp name and renamed into place only once
      // tippecanoe has exited 0, then marked: a killed or concurrent run never
      // leaves a half-written file under the batch's real name for a later run
      // (or --join-batches) to reuse. Its own spill dir for the same reason.
      const tempPath = batchTempPath(batchPath, process.pid);
      const batchTmpDir = path.join(tmpDir, `batch-${String(i).padStart(2, '0')}-${process.pid}`);
      ensureDir(batchTmpDir);
      try {
        tippecanoeMerge(
          cells.flatMap(id => layerArgsByCell.get(id)!),
          tempPath,
          batchTmpDir,
          verbose
        );
        fs.renameSync(tempPath, batchPath);
      } finally {
        if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
        fs.rmSync(batchTmpDir, { recursive: true, force: true });
      }
      fs.writeFileSync(marker, label);
      console.log(`      ✓ ${path.basename(batchPath)} (${formatBytes(fileSizeBytes(batchPath))})`);
      batchPaths.push(batchPath);
    });

    if (mode === 'batches-only') {
      console.log(`  ✓ ${batchPaths.length} batch mbtiles kept in ${workDir}`);
      writeManifestIfComplete(workDir, labels);
      return;
    }
    joinBatchFiles(batchPaths, outputPath, verbose);
  } finally {
    // Batches are pure intermediates and cost hundreds of GB; drop them even if
    // the join failed, since a retry re-tiles from the tiers regardless. With
    // --batches-only they *are* the product.
    if (mode !== 'batches-only') removeBatchFiles(batchPaths);
  }

  console.log(`  ✓ Shard mbtiles: ${outputPath} (${formatBytes(fileSizeBytes(outputPath))})`);
}

/**
 * `pmtiles convert` arguments for a shard or a batch. Both archives are
 * intermediates that tile-join re-reads tile by tile, so deduplication buys
 * nothing, and its hash map is the convert's largest RAM cost.
 */
export const SHARD_CONVERT_ARGS = ['convert', '--no-deduplication'] as const;

/** Where a batch's join-time .pmtiles copy goes (never matches BATCH_FILE_PATTERN). */
export function batchJoinPmtilesPath(batchPath: string): string {
  return batchPath.replace(/\.mbtiles$/, '.join.pmtiles');
}

/** Batch conversions run at once before a batch join (one core and a few GB of RAM each). */
export function batchConvertParallel(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.BATCH_CONVERT_PARALLEL ?? 4);
  return Number.isInteger(n) && n >= 1 ? n : 4;
}

/**
 * `xargs` arguments that run `pmtiles convert` over NUL-separated
 * (input, output) pairs on stdin, `parallel` at a time; xargs exits non-zero
 * if any one fails.
 */
export function batchConvertXargsArgs(tmpDir: string, parallel: number): string[] {
  return ['-0', '-n', '2', '-P', String(parallel), 'pmtiles', ...SHARD_CONVERT_ARGS, '--tmpdir', tmpDir];
}

/**
 * Join a shard's batches into its mbtiles, folding the tier layers into the
 * served `contour` layer.
 *
 * tile-join runs `PRAGMA integrity_check` on every mbtiles input, one after
 * another on one core, before it reads a tile (tippecanoe 2.79.0,
 * tile-join.cpp): for asia-east's ~240 GB of batches that is over an hour on
 * the critical path of the biggest shard. A .pmtiles input is memory-mapped
 * without a check, so the batches are first converted all at once (one core
 * each, no deduplication: they are intermediates) and the copies joined, as
 * the world join does with the shards. The copies (~0.9x the batches) are
 * deleted whatever happens; the batches themselves are the caller's.
 */
function joinBatchFiles(batchPaths: string[], outputPath: string, verbose: boolean): void {
  if (fs.existsSync(outputPath)) fs.unlinkSync(outputPath);
  const copies = batchPaths.map(batchJoinPmtilesPath);
  const removeCopies = (): void => {
    for (const copy of copies) if (fs.existsSync(copy)) fs.unlinkSync(copy);
  };
  removeCopies();
  const tmpDir = path.join(path.dirname(batchPaths[0]), 'tmp');
  ensureDir(tmpDir);
  try {
    const parallel = batchConvertParallel();
    console.log(`    converting ${batchPaths.length} batches to .pmtiles for the join (${parallel} at a time)`);
    try {
      execFileSync('xargs', batchConvertXargsArgs(tmpDir, parallel), {
        cwd: PROJECT_ROOT,
        input: batchPaths.flatMap((b, i) => [b, copies[i]]).join('\0'),
        stdio: ['pipe', 'ignore', 'pipe'],
        maxBuffer: 64 * 1024 * 1024,
      });
    } catch (error) {
      const stderr = String((error as { stderr?: Buffer }).stderr ?? '').trim();
      throw new Error(`pmtiles convert of the batches failed: ${stderr.split('\n').slice(-3).join(' | ')}`, {
        cause: error,
      });
    }
    console.log(`    joining ${batchPaths.length} batches → ${path.basename(outputPath)}`);
    renameContourTiers(copies, outputPath, { verbose });
  } finally {
    removeCopies();
  }
}

function removeBatchFiles(batchPaths: string[]): void {
  for (const batchPath of batchPaths) {
    if (fs.existsSync(batchPath)) fs.unlinkSync(batchPath);
    const marker = batchDoneMarker(batchPath);
    if (fs.existsSync(marker)) fs.unlinkSync(marker);
  }
  const manifestPath = path.join(path.dirname(batchPaths[0] ?? ''), BATCHES_MANIFEST);
  if (batchPaths.length > 0 && fs.existsSync(manifestPath)) fs.unlinkSync(manifestPath);
}

/**
 * After a --batches-only run (or one --batch process of several): when every
 * batch of the shard is on disk with the marker this run would write, record
 * the set in batches.json for --join-batches. The last of several parallel
 * --batch processes to finish is the one that writes it.
 */
function writeManifestIfComplete(workDir: string, labels: string[]): void {
  const pending = labels
    .map((label, i) => ({ label, file: batchFileName(i) }))
    .filter(({ label, file }) => {
      const batchPath = path.join(workDir, file);
      const marker = batchDoneMarker(batchPath);
      const markerText = fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8') : null;
      return !canReuseBatch(fs.existsSync(batchPath), markerText, label);
    })
    .map(({ file }) => file);
  if (pending.length > 0) {
    console.log(
      `  ${pending.length} of ${labels.length} batches still to build (${pending.join(', ')}); no ${BATCHES_MANIFEST} yet`
    );
    return;
  }
  const manifest: BatchesManifest = { count: labels.length, labels, settings: batchSettingsLabel() };
  const manifestPath = path.join(workDir, BATCHES_MANIFEST);
  const tmp = `${manifestPath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(manifest, null, 2) + '\n');
  fs.renameSync(tmp, manifestPath);
  console.log(`  ✓ all ${labels.length} batches built; wrote ${BATCHES_MANIFEST} (join them with --join-batches)`);
}

/**
 * --join-batches: tile-join the batches a --batches-only run left in the work
 * dir. The join is the random-I/O half of a merge (every tile is a b-tree probe
 * into the batch), so it is the half worth retrying or moving to faster storage
 * on its own; the batches are only removed once it has succeeded.
 */
function joinKeptBatches(workDir: string, outputPath: string, verbose: boolean): void {
  const manifestPath = path.join(workDir, BATCHES_MANIFEST);
  if (!fs.existsSync(manifestPath)) {
    throw new Error(
      `--join-batches: no ${BATCHES_MANIFEST} in ${workDir} — the batch set is incomplete or was never tiled ` +
        '(run --merge-only --batches-only until it reports every batch built)'
    );
  }
  let manifest: BatchesManifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as BatchesManifest;
  } catch (error) {
    throw new Error(`--join-batches: ${manifestPath} is not valid JSON (${(error as Error).message})`, {
      cause: error,
    });
  }
  const presentFiles = fs
    .readdirSync(workDir)
    .filter(f => BATCH_FILE_PATTERN.test(f))
    .sort();
  const markers = new Map(
    presentFiles.map(f => {
      const marker = batchDoneMarker(path.join(workDir, f));
      return [f, fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8') : null] as const;
    })
  );
  const problems = joinBatchesProblems(manifest, presentFiles, markers, batchSettingsLabel());
  if (problems.length > 0) {
    throw new Error(`--join-batches refused (${workDir}):\n  - ${problems.join('\n  - ')}`);
  }
  const batchPaths = Array.from({ length: manifest.count }, (_, i) => path.join(workDir, batchFileName(i)));
  const totalBytes = batchPaths.reduce((a, p) => a + fileSizeBytes(p), 0);
  console.log(`  Joining ${batchPaths.length} kept batches (${formatBytes(totalBytes)}) from ${workDir}`);
  joinBatchFiles(batchPaths, outputPath, verbose);
  removeBatchFiles(batchPaths);
  console.log(`  ✓ Shard mbtiles: ${outputPath} (${formatBytes(fileSizeBytes(outputPath))})`);
}

/** --clean-work after --batches-only: the tiers are spent, the batches are the product. */
function cleanTierFiles(workDir: string): void {
  let removed = 0;
  for (const file of fs.readdirSync(workDir)) {
    if (TIER_FILE_PATTERN.test(file) || /^[NS]\d{2}[EW]\d{3}\.done$/.test(file) || file === 'dem_mosaic.vrt') {
      fs.unlinkSync(path.join(workDir, file));
      removed++;
    }
  }
  console.log(`  Removed ${removed} tier files from ${workDir} (batches kept)`);
}

/**
 * One tippecanoe invocation over a set of -L layer arguments. The output has
 * one layer per tier (`contour_z9`…), gated by zoom; the caller folds them
 * into `contour` with renameContourTiers() — see contourTierLayer().
 */
function tippecanoeMerge(layerArgs: string[], outputPath: string, tmpDir: string, verbose: boolean): void {
  execFileSync(
    'tippecanoe',
    ['-t', tmpDir, '-o', outputPath, ...contourTippecanoeArgs(WORLD_CONTOUR_OPTIONS, { verbose }), ...layerArgs],
    {
      cwd: PROJECT_ROOT,
      stdio: ['ignore', 'inherit', 'inherit'],
    }
  );
}

/** Shard files converted for the join (see joinShards) land here. */
const PMTILES_SHARDS_DIR = 'pmtiles-shards';

/** Where a shard mbtiles' conversion goes, e.g. `world_oceania.mbtiles` → `{dir}/world_oceania.pmtiles`. */
export function shardPmtilesPath(mbtilesPath: string, dir: string): string {
  return path.join(dir, path.basename(mbtilesPath).replace(/\.mbtiles$/, '.pmtiles'));
}

/**
 * A conversion left by an earlier --join is reused only when it is strictly
 * newer than its shard mbtiles; a shard rebuilt since (or touched at the same
 * instant) is converted again. `conversionMtimeMs` is null when there is none.
 */
export function canReuseConversion(conversionMtimeMs: number | null, shardMtimeMs: number): boolean {
  return conversionMtimeMs !== null && conversionMtimeMs > shardMtimeMs;
}

/**
 * The shards a join covers: every `world_<shard>.mbtiles` in the output dir
 * and every `world_<shard>.pmtiles` already converted into the shards dir
 * (a small-disk driver deletes each shard's mbtiles once it is converted).
 * Sorted, without duplicates; a test build's `world_custom` never counts.
 */
export function joinShardNames(outputDirFiles: string[], shardDirFiles: string[]): string[] {
  const names = new Set<string>();
  for (const name of worldShardNames()) {
    const mbtiles = shardMbtilesName({ shard: name });
    if (outputDirFiles.includes(mbtiles) || shardDirFiles.includes(mbtiles.replace(/\.mbtiles$/, '.pmtiles'))) {
      names.add(name);
    }
  }
  return [...names].sort();
}

/**
 * Convert every shard mbtiles to `.pmtiles`, all at once, reusing a
 * conversion newer than its source, or one whose source is already gone.
 * Each convert is about one core of mostly streaming I/O; the 2026-10 world's
 * ten shards took ~2h20 wall clock, bounded by asia-east (193 GB) alone.
 */
async function convertShardsToPmtiles(shardFiles: string[], dir: string): Promise<string[]> {
  ensureDir(dir);
  return Promise.all(
    shardFiles.map(async mbtiles => {
      const out = shardPmtilesPath(mbtiles, dir);
      const outMtimeMs = fs.existsSync(out) ? fs.statSync(out).mtimeMs : null;
      if (!fs.existsSync(mbtiles)) {
        if (outMtimeMs === null)
          throw new Error(`${path.basename(mbtiles)}: neither the shard nor its conversion exists`);
        console.log(`    using ${path.basename(out)} (shard mbtiles already removed)`);
        return out;
      }
      if (canReuseConversion(outMtimeMs, fs.statSync(mbtiles).mtimeMs)) {
        console.log(`    reusing ${path.basename(out)}`);
        return out;
      }
      // Written under a temp name so a killed convert never looks finished.
      const tmp = `${out}.tmp`;
      await new Promise<void>((resolve, reject) => {
        execFile(
          'pmtiles',
          [...SHARD_CONVERT_ARGS, mbtiles, tmp],
          { cwd: PROJECT_ROOT, maxBuffer: 50 * 1024 * 1024 },
          error =>
            error ? reject(new Error(`pmtiles convert ${path.basename(mbtiles)}: ${error.message}`)) : resolve()
        );
      });
      fs.renameSync(tmp, out);
      console.log(`    ✓ ${path.basename(out)} (${formatBytes(fileSizeBytes(out))})`);
      return out;
    })
  );
}

/**
 * Structure and zoom range of the finished archive. Stands in for
 * validateMbtilesArtifact on world.mbtiles, whose single-threaded
 * PRAGMA integrity_check would take hours at world size.
 */
function validateWorldPmtiles(pmtilesPath: string): void {
  execFileSync('pmtiles', ['verify', pmtilesPath], { cwd: PROJECT_ROOT, stdio: ['ignore', 'ignore', 'inherit'] });
  const show = execFileSync('pmtiles', ['show', pmtilesPath], { cwd: PROJECT_ROOT, encoding: 'utf8' });
  const zoom = (label: string): number => Number(new RegExp(`${label} zoom: (\\d+)`).exec(show)?.[1]);
  const { minZoom, maxZoom } = CONTOUR_ZOOM_EXPECTATION;
  if (zoom('min') !== minZoom || zoom('max') !== maxZoom) {
    throw new Error(
      `${path.basename(pmtilesPath)} spans z${zoom('min')}-${zoom('max')}, expected z${minZoom}-${maxZoom}`
    );
  }
}

/**
 * Whether a file in the output dir is a real shard's mbtiles (`world_<shard>.mbtiles`
 * for a shard in worldShardNames()). A `--bbox` or `--cell` test build writes
 * `world_custom.mbtiles` to the same dir, and it must never be joined into the world.
 */
export function isWorldShardFile(fileName: string): boolean {
  return worldShardNames().some(name => fileName === shardMbtilesName({ shard: name }));
}

/**
 * Union every shard in the output dir into `world.mbtiles` and convert it to
 * `world.pmtiles`.
 *
 * Cells are clipped disjoint, so tile-join only has to re-encode tiles that
 * straddle a shard border. `--no-tile-size-limit` is mandatory: without it
 * those re-encoded border tiles are silently dropped when they exceed 500 KB.
 *
 * The shards are joined as `.pmtiles`, not `.mbtiles`: tile-join runs
 * PRAGMA integrity_check on every mbtiles input, one after another on one
 * core (4.7 h of the 2026-09 join), but memory-maps pmtiles inputs unchecked
 * and joins them on ~11 cores. The output tiles are identical (checked on
 * iceland, 2026-10). A shard may already be only a `.pmtiles` (the home-box
 * driver converts each as it lands and drops its mbtiles).
 *
 * Default: the converted shards are deleted once world.pmtiles validates; the
 * shard mbtiles are kept. With `lean` (a 2 TB disk, runbook 6c) the shard
 * files go as soon as tile-join has succeeded, which is recorded next to
 * world.mbtiles so a failed or killed convert resumes from it instead of
 * needing shards that no longer exist; world.mbtiles goes once world.pmtiles
 * validates. Disk peak: the shards plus world.mbtiles, then world.mbtiles plus
 * world.pmtiles (and the convert's temp in $TMPDIR).
 */
async function joinShards(outputDir: string, verbose: boolean, lean: boolean): Promise<void> {
  const mbtilesPath = path.join(outputDir, 'world.mbtiles');
  const pmtilesPath = path.join(outputDir, 'world.pmtiles');
  const joinedMarker = `${mbtilesPath}.done`;
  const shardDir = path.join(outputDir, PMTILES_SHARDS_DIR);

  // A killed tile-join/convert leaves a plausible-looking file whose header was
  // never written; never let one survive into the next attempt. The one
  // exception is a world.mbtiles whose tile-join exited 0 and was marked.
  if (fs.existsSync(pmtilesPath)) fs.unlinkSync(pmtilesPath);
  const reuseJoined = lean && fs.existsSync(mbtilesPath) && fs.existsSync(joinedMarker);
  if (!reuseJoined) {
    if (fs.existsSync(joinedMarker)) fs.unlinkSync(joinedMarker);
    if (fs.existsSync(mbtilesPath)) fs.unlinkSync(mbtilesPath);
  }

  if (reuseJoined) {
    console.log(
      `  Reusing ${path.basename(mbtilesPath)} (tile-join finished earlier; ${formatBytes(fileSizeBytes(mbtilesPath))})`
    );
  } else {
    const names = joinShardNames(fs.readdirSync(outputDir), fs.existsSync(shardDir) ? fs.readdirSync(shardDir) : []);
    if (names.length === 0) {
      throw new Error(
        `No world_*.mbtiles files found in ${outputDir} — build at least one shard first ` +
          `(npx tsx contours/scripts/build-contours-world.ts --shard <name>)`
      );
    }
    const shardFiles = names.map(name => path.join(outputDir, shardMbtilesName({ shard: name })));

    console.log(`  Joining ${shardFiles.length} shard(s): ${names.join(', ')}`);
    console.log(`  Converting shards to pmtiles in ${shardDir}:`);
    const shardPmtiles = await convertShardsToPmtiles(shardFiles, shardDir);

    execFileSync(
      'tile-join',
      [
        '-o',
        mbtilesPath,
        '--no-tile-size-limit',
        '--force',
        ...(verbose ? [] : ['-q']),
        // Shards already serve `contour`; the renames are no-ops for them and
        // cover a shard mbtiles a killed run left with its tier layers.
        ...contourTierRenameArgs(),
        ...shardPmtiles,
      ],
      {
        cwd: PROJECT_ROOT,
        stdio: ['ignore', 'inherit', 'inherit'],
      }
    );
    console.log(`  ✓ Joined mbtiles: ${mbtilesPath} (${formatBytes(fileSizeBytes(mbtilesPath))})`);

    if (lean) {
      fs.writeFileSync(joinedMarker, `${names.join(',')}\n`);
      for (const file of [...shardPmtiles, ...shardFiles]) {
        if (fs.existsSync(file)) fs.unlinkSync(file);
      }
      console.log('  Removed the shard files (--lean-disk): a re-join needs the shards rebuilt');
    }
  }

  execFileSync('pmtiles', ['convert', mbtilesPath, pmtilesPath], {
    cwd: PROJECT_ROOT,
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  validateWorldPmtiles(pmtilesPath);

  console.log(`  ✓ PMTiles archive: ${pmtilesPath} (${formatBytes(fileSizeBytes(pmtilesPath))})`);
  fs.rmSync(shardDir, { recursive: true, force: true });
  if (lean) {
    fs.unlinkSync(mbtilesPath);
    fs.unlinkSync(joinedMarker);
  }
}

// --- Main ---

function usage(): void {
  console.error(
    '\nUsage: npx tsx contours/scripts/build-contours-world.ts ' +
      '(--shard NAME | --bbox W S E N | --cell ID | --join [--lean-disk])\n' +
      '  [--parallel N] [--force] [--merge-only] [--cells-only] [--batches-only [--batch I,J]] [--join-batches]\n' +
      '  [--skip-smooth] [--verbose]\n' +
      '  [--fetch-dem] [--purge-dem] [--dem-dir DIR] [--work-dir DIR] [--output-dir DIR] [--clean-work]'
  );
  console.error(`\nShards: ${worldShardNames().join(', ')}`);
}

async function main(): Promise<void> {
  let args: CliArgs;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    usage();
    process.exit(1);
  }

  const workDir = effectiveWorkDir(args);

  // Join mode: purely an output-dir operation, no cells, no DEM.
  if (args.join) {
    console.log('World Contour Join (tile-join + pmtiles convert)');
    console.log('================================================\n');
    checkDependencies({ skipContours: true });
    ensureDir(args.outputDir);
    const startTime = Date.now();
    try {
      await joinShards(args.outputDir, args.verbose, args.leanDisk);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`\nFatal error: ${message}`);
      process.exit(1);
    }
    console.log(`\n  Time: ${((Date.now() - startTime) / 1000 / 60).toFixed(1)} minutes`);
    return;
  }

  // Single-cell child mode: process one cell, no banner, no merge.
  if (args.cell) {
    const cell = worldCellFromId(args.cell);
    if (!cell) {
      console.error(`Invalid cell ID: ${args.cell} (expected an even-degree world cell like S26E132)`);
      process.exit(1);
    }
    ensureDir(workDir);
    // Step 0 of the shard path lives outside this branch, so without this a
    // `--cell X --fetch-dem` silently skipped the fetch and then died in
    // buildDemMosaic with "DEM directory not found".
    if (args.fetchDem) {
      fetchDemForCells([cell], args);
    }
    if (!fs.existsSync(mosaicVrtPath(workDir))) {
      buildDemMosaic(args.demDir, mosaicVrtPath(workDir), args.verbose);
    }
    if (!args.force && fs.existsSync(cellDoneMarker(workDir, cell.id))) {
      console.log(`Skipping ${cell.id} (already built — use --force to rebuild)`);
      return;
    }
    processCell(cell, args, workDir);
    return;
  }

  console.log('World Contour Build (sharded)');
  console.log('=============================\n');

  console.log('Checking dependencies...');
  // Days of box time: refuse any tippecanoe but the verified release.
  checkDependencies({ skipBase: true, requirePinnedTippecanoe: true });
  console.log('  ✓ All dependencies found\n');

  ensureDir(workDir);
  ensureDir(args.outputDir);

  const startTime = Date.now();
  const outputPath = path.join(args.outputDir, shardMbtilesName(args));

  console.log(`  Selection: ${args.cell ?? (args.bbox ? 'bbox' : `shard ${args.shard}`)}`);
  console.log(`  Work dir:  ${workDir}`);
  console.log(`  DEM dir:   ${args.demDir}`);
  console.log(`  Output:    ${outputPath}\n`);

  try {
    if (!args.mergeOnly) {
      const selected = selectCells(args);

      // --shard alongside --bbox only names the work dir/output; say so loudly
      // if the bbox reaches outside that shard, because those cells will be
      // merged into (and later joined as) that shard's tileset.
      if (args.shard && args.bbox) {
        const foreign = selected.filter(c => shardForCell(c) !== args.shard).length;
        if (foreign > 0) {
          console.warn(
            `  ⚠ ${foreign}/${selected.length} bbox cells belong to another shard — ` +
              `they will still be staged into ${workDir} and merged into ${path.basename(outputPath)}\n`
          );
        }
      }

      if (args.fetchDem) {
        console.log(`Step 0: Fetching Copernicus GLO-30 DEM for ${selected.length} cells...`);
        fetchDemForCells(selected, args);
        console.log('');
      }

      console.log('Step 1: Building DEM mosaic...');
      buildDemMosaic(args.demDir, mosaicVrtPath(workDir), args.verbose);

      // A cell is buildable only if at least one of its four 1° DEM tiles is on
      // disk. Absent-from-the-bucket tiles are ocean (nothing to build);
      // present-in-the-bucket-but-not-on-disk means the DEM fetch is incomplete.
      const landMask = cachedLandTiles(args.demDir);
      const buildable = selected.filter(c => localDemTilesForCell(args.demDir, c).length > 0);
      const missing = landMask
        ? selected.filter(
            c =>
              localDemTilesForCell(args.demDir, c).length === 0 &&
              dem1DegTiles(c).some(t => landMask.has(demTileName(t)))
          ).length
        : 0;

      console.log(`\n  Cells selected:   ${selected.length}`);
      console.log(`  With local DEM:   ${buildable.length}`);
      console.log(
        `  Ocean/no DEM:     ${selected.length - buildable.length}` +
          (landMask ? ` (of which ${missing} have land tiles not yet downloaded)` : '')
      );
      if (!landMask) {
        console.log(
          '  (no cached tile list — run the fetcher or --fetch-dem to tell ' +
            'ocean cells apart from un-downloaded ones)'
        );
      }
      if (missing > 0) {
        console.warn(`  ⚠ ${missing} land cells have no DEM on disk — re-run with --fetch-dem`);
      }

      const pendingCells = args.force
        ? buildable
        : buildable.filter(c => !fs.existsSync(cellDoneMarker(workDir, c.id)));

      console.log(
        `\nStep 2: Processing cells (${buildable.length} land cells, ` +
          `${buildable.length - pendingCells.length} already built, ` +
          `${pendingCells.length} to process, parallelism ${args.parallel})...`
      );

      // Refcount the DEM tiles this run still needs BEFORE any cell completes,
      // so a purge can only ever delete a tile no queued cell will read.
      const refCounts = args.purgeDem ? demRefCounts(pendingCells) : null;
      let purgedBytes = 0;
      const onCellDone = (cell: WorldCell): void => {
        if (!refCounts) return;
        purgedBytes += purgeCellDem(cell, refCounts, args.demDir, args.verbose);
      };

      const results = await processCells(pendingCells, args, workDir, onCellDone);
      if (refCounts && purgedBytes > 0) {
        console.log(`  Purged ${formatBytes(purgedBytes)} of DEM tiles no pending cell needs`);
      }

      const failed = results.filter(r => !r.success);
      if (failed.length > 0) {
        console.error(`\n${failed.length} cells failed:`);
        failed.forEach(r => console.error(`  ${r.cellId}: ${r.error?.split('\n')[0]}`));
        console.error('\nRe-run to retry failed cells (completed cells are skipped).');
        process.exit(1);
      }
    }

    // Pipelined driver: the cell phase saturates every core, the merge/validate
    // tail runs on one. Splitting them lets a shard's tail overlap the next
    // shard's cells instead of leaving the box mostly idle for hours. The tail
    // is then `--merge-only` against this same work dir.
    if (args.cellsOnly) {
      const staged = ((Date.now() - startTime) / 1000 / 60).toFixed(1);
      console.log('\n' + '═'.repeat(40));
      console.log('Cell Phase Complete (--cells-only, not merged)');
      console.log('═'.repeat(40));
      console.log(`  Work dir: ${workDir}`);
      console.log(`  Time:     ${staged} minutes`);
      console.log('\n  Merge it with:');
      console.log(`    npx tsx contours/scripts/build-contours-world.ts --shard ${selectionName(args)} --merge-only`);
      return;
    }

    const mergeMode = mergeModeFor(args);
    console.log(
      mergeMode === 'join-batches'
        ? '\nStep 3: Joining kept batches into the shard MBTiles...'
        : mergeMode === 'count-batches'
          ? '\nStep 3: Counting merge batches (nothing is tiled)...'
          : '\nStep 3: Merging shard into MBTiles with tippecanoe...'
    );
    mergeToMbtiles(workDir, outputPath, args.verbose, mergeMode, args.batches);

    if (mergeMode === 'count-batches') return;

    if (mergeMode === 'batches-only') {
      if (args.cleanWork) cleanTierFiles(workDir);
      const staged = ((Date.now() - startTime) / 1000 / 60).toFixed(1);
      console.log('\n' + '═'.repeat(40));
      console.log('Batch Phase Complete (--batches-only, not joined)');
      console.log('═'.repeat(40));
      console.log(`  Work dir: ${workDir}`);
      console.log(`  Time:     ${staged} minutes`);
      console.log('\n  Join them with:');
      console.log(`    npx tsx contours/scripts/build-contours-world.ts --shard ${selectionName(args)} --join-batches`);
      return;
    }
    validateMbtilesArtifact(outputPath, CONTOUR_ZOOM_EXPECTATION, { check: 'quick' });

    // Tier files are the expensive artifact (hours of GDAL work) and enable
    // cheap tippecanoe-only re-merges via --merge-only; keep them by default.
    if (args.cleanWork) {
      cleanWorkDir(workDir);
    } else {
      console.log(`\n  Work dir kept for --merge-only re-runs: ${workDir}`);
      console.log('  (pass --clean-work to delete it)');
    }

    const elapsed = ((Date.now() - startTime) / 1000 / 60).toFixed(1);
    console.log('\n' + '═'.repeat(40));
    console.log('Shard Build Complete');
    console.log('═'.repeat(40));
    console.log(`  Output: ${outputPath}`);
    console.log(`  Size:   ${formatBytes(fileSizeBytes(outputPath))}`);
    console.log(`  Time:   ${elapsed} minutes`);
    console.log('\n  Join the shards when they are all built:');
    console.log('    npx tsx contours/scripts/build-contours-world.ts --join');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`\nFatal error: ${message}`);
    process.exit(1);
  }
}

// Guarded so a test can import the pure helpers without starting a build.
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main().catch(error => {
    console.error('Fatal error:', error);
    process.exit(1);
  });
}
