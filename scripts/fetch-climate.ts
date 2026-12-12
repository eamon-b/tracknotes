/**
 * Pre-fetch climate data for trail locations at build time.
 *
 * This script queries the Open-Meteo Historical Weather API to get
 * 30-year averages for temperature and precipitation along each trail.
 * Results are saved to data/trails/{trail}/climate.json files which
 * can be committed to the repository.
 *
 * Usage: tsx scripts/fetch-climate.ts [--force | --changed] [trail-id]
 *   - With no arguments: processes trails that don't have climate.json
 *   - With --force: re-fetches data even if climate.json already exists
 *   - With --changed: re-fetches only the locations that are new or whose
 *     lat/lon/elevation changed in trail.json, reusing the rest. Open-Meteo's
 *     quota is tight enough that a whole-trail --force can run out mid-trail.
 *   - With --check: fetches nothing, and exits 1 when a trail's climate.json
 *     is missing or does not answer its configured locations (what --changed
 *     would re-fetch or drop). CI runs it, since `build` only fills trails
 *     that have no file at all.
 *   - With trail-id: processes only that trail
 *   - OPEN_METEO_API_KEY in the environment: use Open-Meteo's customer
 *     endpoint with that key instead of the free tier's daily quota
 *
 * A trail is only written when every configured location was fetched (or
 * reused): a file with a location silently missing is worse than the old one.
 *
 * A 429 naming the daily or hourly limit stops the run at once with exit code 2
 * (only the per-minute limit is worth waiting out), so a scheduled run on the
 * free tier spends the day's quota and leaves the remaining trails for the next.
 */

import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { aggregateDailyToMonthly, type MonthlyClimate, type DailyClimateSeries } from '../src/lib/climate-aggregate.js';

export interface ClimateLocation {
  name: string;
  waypointName?: string;
  lat: number;
  lon: number;
  /**
   * Metres. Open-Meteo corrects temperatures to this height instead of the
   * height of its terrain model at lat/lon. Set it where the two differ: on a
   * slope above a river camp, a coastal point that lands on a sea cell, or a
   * range crossing the terrain model smooths down.
   */
  elevation?: number;
}

interface TrailConfig {
  id: string;
  name: string;
  climateLocations?: ClimateLocation[];
  [key: string]: unknown;
}

interface ProcessedTrail {
  config: TrailConfig;
  track: {
    points: { lat: number; lon: number; ele: number; dist: number }[];
    totalDistance: number;
    totalAscent: number;
    totalDescent: number;
  };
  waypoints: Array<{
    name: string;
    lat: number;
    lon: number;
    totalDistance?: number;
    elevation?: number;
    [key: string]: unknown;
  }>;
  climate: TrailClimate | null;
  pois?: unknown[];
}

export interface ClimateLocationData {
  name: string;
  lat: number;
  lon: number;
  elevation?: number;
  distanceAlongTrail?: number;
  monthly: MonthlyClimate[];
}

interface TrailClimate {
  generatedAt: string;
  dataYears: { start: number; end: number };
  locations: ClimateLocationData[];
}

interface OpenMeteoResponse {
  latitude: number;
  longitude: number;
  elevation: number;
  daily: DailyClimateSeries;
}

// Handle both Windows and Unix paths from import.meta.url
const SCRIPTS_DIR = path.dirname(
  process.platform === 'win32'
    ? new URL(import.meta.url).pathname.slice(1).replace(/\//g, '\\')
    : new URL(import.meta.url).pathname
);
const PROJECT_ROOT = path.resolve(SCRIPTS_DIR, '..');
const DATA_DIR = path.join(PROJECT_ROOT, 'data/trails');
const GENERATED_DIR = path.join(PROJECT_ROOT, 'public/data/generated');
const CLIMATE_FILENAME = 'climate.json';

/**
 * The free endpoint, or the customer endpoint when `OPEN_METEO_API_KEY` is set:
 * one 30-year daily series weighs about 230 of the free tier's 10,000 calls a
 * day, so the free tier fills roughly 40 locations a day.
 */
const OPEN_METEO_API_KEY = process.env.OPEN_METEO_API_KEY?.trim() || undefined;
const OPEN_METEO_ENDPOINT = OPEN_METEO_API_KEY
  ? 'https://customer-archive-api.open-meteo.com/v1/archive'
  : 'https://archive-api.open-meteo.com/v1/archive';
const DELAY_BETWEEN_QUERIES_MS = 1000; // Rate limiting
const RATE_LIMIT_RETRY_DELAY_MS = 61000; // Wait 61 seconds on 429 errors
const MAX_RETRIES = 3;
const DATA_START_YEAR = 1994;
const DATA_END_YEAR = 2023;

class RateLimitError extends Error {
  /** The daily or hourly quota, not the per-minute one: waiting a minute will not help. */
  readonly quotaSpent: boolean;
  constructor(message: string) {
    super(message);
    this.name = 'RateLimitError';
    this.quotaSpent = isQuotaSpent(message);
  }
}

/** Open-Meteo names the limit a 429 hit: "Daily API request limit exceeded", "Hourly …", "Minutely …". */
export function isQuotaSpent(body: string): boolean {
  return /\b(daily|hourly)\b/i.test(body);
}

/** Set once a daily or hourly limit is hit: the run stops there and exits 2. */
let quotaSpent = false;

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Fetch historical climate data from Open-Meteo for a single location.
 * Throws RateLimitError on 429 responses so callers can handle retry logic.
 */
async function fetchHistoricalClimate(lat: number, lon: number, elevation?: number): Promise<OpenMeteoResponse> {
  const params = new URLSearchParams({
    latitude: lat.toString(),
    longitude: lon.toString(),
    start_date: `${DATA_START_YEAR}-01-01`,
    end_date: `${DATA_END_YEAR}-12-31`,
    daily: 'temperature_2m_max,temperature_2m_min,precipitation_sum',
    timezone: 'auto',
  });
  if (elevation !== undefined) {
    params.set('elevation', elevation.toString());
  }
  if (OPEN_METEO_API_KEY) params.set('apikey', OPEN_METEO_API_KEY);

  const url = `${OPEN_METEO_ENDPOINT}?${params}`;
  const response = await fetch(url);

  if (!response.ok) {
    const errorText = await response.text();
    if (response.status === 429) {
      throw new RateLimitError(`Rate limit exceeded: ${errorText.slice(0, 200)}`);
    }
    throw new Error(`Open-Meteo API error: ${response.status} - ${errorText.slice(0, 200)}`);
  }

  return response.json();
}

/**
 * Fetch climate data with automatic retry on rate limit errors.
 */
async function fetchWithRetry(lat: number, lon: number, elevation?: number): Promise<OpenMeteoResponse> {
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      return await fetchHistoricalClimate(lat, lon, elevation);
    } catch (error) {
      if (!(error instanceof RateLimitError)) {
        throw error; // Non-rate-limit errors should propagate immediately
      }
      if (error.quotaSpent || attempt === MAX_RETRIES) {
        throw error; // Final attempt failed, propagate the rate limit error
      }
      console.log(` rate limited, waiting 60s (attempt ${attempt}/${MAX_RETRIES})...`);
      await sleep(RATE_LIMIT_RETRY_DELAY_MS);
      process.stdout.write(`  Retrying...`);
    }
  }

  // TypeScript satisfaction - unreachable due to throw in loop
  throw new Error('Max retries exceeded');
}

/**
 * Find distance along trail for a waypoint by name.
 */
function findWaypointDistance(
  waypointName: string,
  waypoints: ProcessedTrail['waypoints']
): { distance: number; elevation: number } | null {
  const wp = waypoints.find(w => w.name.toLowerCase() === waypointName.toLowerCase());

  if (wp && wp.totalDistance != null) {
    return {
      distance: wp.totalDistance,
      elevation: wp.elevation || 0,
    };
  }

  return null;
}

/**
 * Process a single trail directory - fetch climate data for all configured locations.
 * Saves climate data to data/trails/{trail}/climate.json
 */
type FetchMode = 'missing' | 'force' | 'changed';

/** Whether stored data still answers this configured location. */
export function isUnchanged(loc: ClimateLocation, stored: ClimateLocationData): boolean {
  return (
    stored.name === loc.name &&
    stored.lat === loc.lat &&
    stored.lon === loc.lon &&
    (loc.elevation === undefined || stored.elevation === loc.elevation)
  );
}

/**
 * The elevation to store for a fetched location.
 *
 * - Configured (`climateLocations[].elevation`): that value, always. It is a
 *   deliberate correction the temperatures were computed for, and
 *   `isUnchanged` compares the stored value against it — overwriting it with
 *   the waypoint's height made `--changed` see every corrected location as
 *   changed and re-fetch it on every run, against a tight API quota.
 * - Otherwise the height the API used, unless the matched waypoint's height
 *   is more than 200 m away from it (the terrain model smoothing a peak or a
 *   gorge), in which case the waypoint's is the better label.
 */
export function storedElevation(
  configured: number | undefined,
  apiElevation: number,
  waypointElevation: number | undefined
): number {
  if (configured !== undefined) return configured;
  if (waypointElevation && Math.abs(waypointElevation - apiElevation) > 200) {
    return waypointElevation;
  }
  return apiElevation;
}

/**
 * What `--changed` would fix in a trail's stored climate: configured locations
 * no stored entry answers (new, moved, renamed, or re-elevated), and stored
 * entries no configured location uses any more. Empty when it is current.
 */
export function staleClimateLocations(
  configured: readonly ClimateLocation[],
  stored: readonly ClimateLocationData[]
): { missing: string[]; unused: string[] } {
  return {
    missing: configured.filter(loc => !stored.some(s => isUnchanged(loc, s))).map(loc => loc.name),
    unused: stored.filter(s => !configured.some(loc => isUnchanged(loc, s))).map(s => s.name),
  };
}

/** `--check` for one trail: problems found, as lines to print (none when current). */
function checkTrail(trailDir: string): string[] {
  const configPath = path.join(trailDir, 'trail.json');
  if (!fs.existsSync(configPath)) return [];
  const config: TrailConfig = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
  const configured = config.climateLocations ?? [];
  if (configured.length === 0) return [];
  const climatePath = path.join(trailDir, CLIMATE_FILENAME);
  if (!fs.existsSync(climatePath)) return [`${config.id}: no ${CLIMATE_FILENAME}`];
  const stored = (JSON.parse(fs.readFileSync(climatePath, 'utf-8')) as TrailClimate).locations ?? [];
  const { missing, unused } = staleClimateLocations(configured, stored);
  return [
    ...missing.map(name => `${config.id}: "${name}" is configured but has no matching data`),
    ...unused.map(name => `${config.id}: "${name}" has data but is no longer configured`),
  ];
}

async function processTrail(trailDir: string, mode: FetchMode): Promise<boolean> {
  const trailName = path.basename(trailDir);
  const configPath = path.join(trailDir, 'trail.json');
  const climatePath = path.join(trailDir, CLIMATE_FILENAME);

  console.log(`\nProcessing: ${trailName}`);

  // Check if trail.json exists
  if (!fs.existsSync(configPath)) {
    console.log('  No trail.json config found. Skipping.');
    return false;
  }

  // Check if climate.json already exists (unless --force is used)
  if (fs.existsSync(climatePath) && mode === 'missing') {
    console.log('  climate.json already exists. Skipping (use --force or --changed to re-fetch).');
    return false;
  }

  let stored: ClimateLocationData[] = [];
  if (mode === 'changed' && fs.existsSync(climatePath)) {
    stored = (JSON.parse(fs.readFileSync(climatePath, 'utf-8')) as TrailClimate).locations ?? [];
  }

  const config: TrailConfig = JSON.parse(fs.readFileSync(configPath, 'utf-8'));

  if (!config.climateLocations || config.climateLocations.length === 0) {
    console.log('  No climateLocations configured. Skipping.');
    return false;
  }

  console.log(`  Found ${config.climateLocations.length} climate location(s)`);

  // Try to load waypoint data from generated file for distance enrichment
  let waypoints: ProcessedTrail['waypoints'] = [];
  const generatedPath = path.join(GENERATED_DIR, `${config.id}.json`);
  if (fs.existsSync(generatedPath)) {
    try {
      const generated: ProcessedTrail = JSON.parse(fs.readFileSync(generatedPath, 'utf-8'));
      waypoints = generated.waypoints || [];
    } catch {
      // Ignore errors reading generated file
    }
  }

  const locations: ClimateLocationData[] = [];

  for (let i = 0; i < config.climateLocations.length; i++) {
    const loc = config.climateLocations[i];
    const reusable = stored.find(s => isUnchanged(loc, s));
    if (reusable) {
      console.log(`  Reusing ${loc.name}`);
      locations.push(reusable);
      continue;
    }
    process.stdout.write(`  Fetching ${loc.name}...`);

    try {
      const response = await fetchWithRetry(loc.lat, loc.lon, loc.elevation);
      const monthly = aggregateDailyToMonthly(response.daily);

      // Add distance along trail if waypoint reference exists
      const wpData =
        loc.waypointName && waypoints.length > 0 ? findWaypointDistance(loc.waypointName, waypoints) : null;

      const locationData: ClimateLocationData = {
        name: loc.name,
        lat: loc.lat,
        lon: loc.lon,
        elevation: storedElevation(loc.elevation, response.elevation, wpData?.elevation),
        monthly,
      };
      if (wpData) {
        locationData.distanceAlongTrail = wpData.distance;
      }

      locations.push(locationData);
      console.log(' done');
    } catch (error) {
      console.log(` FAILED: ${error instanceof Error ? error.message : 'Unknown error'}`);
      if (error instanceof RateLimitError && error.quotaSpent) {
        quotaSpent = true;
        break;
      }
    }

    // Rate limiting between API calls
    if (i < config.climateLocations.length - 1) {
      await sleep(DELAY_BETWEEN_QUERIES_MS);
    }
  }

  if (locations.length < config.climateLocations.length) {
    const missing = config.climateLocations.length - locations.length;
    console.log(`  ${missing} location(s) failed; ${climatePath} left unchanged.`);
    process.exitCode = 1;
    return false;
  }

  // Sort locations by distance along trail (if available)
  locations.sort((a, b) => (a.distanceAlongTrail || 0) - (b.distanceAlongTrail || 0));

  // Build climate data structure
  const climate: TrailClimate = {
    generatedAt: new Date().toISOString(),
    dataYears: { start: DATA_START_YEAR, end: DATA_END_YEAR },
    locations,
  };

  // Save climate data to separate file
  fs.writeFileSync(climatePath, JSON.stringify(climate, null, 2));
  console.log(`  Saved ${climatePath}`);

  // Update trail.json to reference climate file if not already set
  if (config.climateFile !== CLIMATE_FILENAME) {
    config.climateFile = CLIMATE_FILENAME;
    fs.writeFileSync(configPath, JSON.stringify(config, null, 2));
    console.log(`  Updated trail.json with climateFile reference`);
  }

  console.log(`  Locations: ${locations.length}`);

  return true;
}

async function main() {
  console.log('Climate Fetch Script');
  console.log('====================');
  console.log(`Data range: ${DATA_START_YEAR}-${DATA_END_YEAR}`);

  const args = process.argv.slice(2);
  const force = args.includes('--force');
  const changed = args.includes('--changed');
  const mode: FetchMode = changed ? 'changed' : force ? 'force' : 'missing';
  const check = args.includes('--check');
  const trailArgs = args.filter(arg => arg !== '--force' && arg !== '--changed' && arg !== '--check');
  const specificTrail = trailArgs[0];

  if (force) {
    console.log('Force mode: will re-fetch existing climate data');
  }

  if (!fs.existsSync(DATA_DIR)) {
    console.error(`\nError: Data directory not found: ${DATA_DIR}`);
    process.exit(1);
  }

  // Find trail directories to process
  let trailDirs: string[];

  if (specificTrail) {
    // Find trail directory by matching trail ID in trail.json
    const allDirs = fs
      .readdirSync(DATA_DIR)
      .map(name => path.join(DATA_DIR, name))
      .filter(p => fs.statSync(p).isDirectory());

    const matchingDir = allDirs.find(dir => {
      const configPath = path.join(dir, 'trail.json');
      if (!fs.existsSync(configPath)) return false;
      try {
        const config = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
        return config.id === specificTrail;
      } catch {
        return false;
      }
    });

    if (!matchingDir) {
      console.error(`\nError: Trail not found: ${specificTrail}`);
      console.error(`No trail.json with id="${specificTrail}" found in ${DATA_DIR}`);
      process.exit(1);
    }
    trailDirs = [matchingDir];
  } else {
    trailDirs = fs
      .readdirSync(DATA_DIR)
      .map(name => path.join(DATA_DIR, name))
      .filter(p => fs.statSync(p).isDirectory());
  }

  if (trailDirs.length === 0) {
    console.log('\nNo trail directories found to process.');
    return;
  }

  if (check) {
    const problems = trailDirs.flatMap(checkTrail);
    for (const line of problems) console.log(`  ${line}`);
    if (problems.length > 0) {
      console.log(`\nClimate data is stale: run \`npm run fetch:climate -- --changed\` and commit the result.`);
      process.exitCode = 1;
    } else {
      console.log(`\nClimate data answers every configured location (${trailDirs.length} trail directories).`);
    }
    return;
  }

  console.log(`\nFound ${trailDirs.length} trail(s) to process.`);

  let updatedCount = 0;

  for (let i = 0; i < trailDirs.length; i++) {
    const trailDir = trailDirs[i];
    try {
      const updated = await processTrail(trailDir, mode);
      if (updated) updatedCount++;
    } catch (error) {
      // Not the network: a failed fetch is handled per location in
      // processTrail (and already sets exitCode). What lands here is the
      // trail's own data — an unreadable trail.json or climate.json, or a
      // write that failed — which a build must not carry on past.
      console.error(`  Error: ${error instanceof Error ? error.message : 'Unknown error'}`);
      process.exitCode = 1;
    }

    if (quotaSpent) {
      console.log(`\nOpen-Meteo's daily or hourly limit is spent: stopping, with the rest left for the next run.`);
      process.exitCode = 2;
      break;
    }

    // Delay between trails to be nice to Open-Meteo
    if (i < trailDirs.length - 1) {
      await sleep(DELAY_BETWEEN_QUERIES_MS);
    }
  }

  console.log(`\n====================`);
  console.log(`Done. Updated ${updatedCount} trail(s) with climate data.`);
}

// Guarded so a test can import the helpers without fetching anything.
const invokedPath = process.argv[1];
if (typeof invokedPath === 'string' && path.resolve(invokedPath) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error('Fatal error:', error);
    process.exit(1);
  });
}
