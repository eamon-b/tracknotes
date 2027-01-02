/**
 * Huts, campsites and water waypoints whose water needs reading again: a
 * description that changed since it was classified, or a place nobody has read.
 *
 *   npm run review:camp-water                     list them, with what the description says now
 *   npm run review:camp-water -- --accept <id>…   keep the classification: the change was not about water
 *
 * Reads the built trails (`npm run build:trails` first). For a new or changed
 * verdict edit `camp-water.json` (huts and camps) or `water-points.json` in
 * `data/trails/<dir>/` by hand (the shapes and statuses are in
 * `scripts/lib/camp-water.ts` and `water-points.ts`) and paste the hash printed
 * here; then build again.
 */

import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { firstPassIdOf } from '../src/lib/waypoint-passes.js';
import { isWaterWaypoint } from '../src/lib/waypoint-taxonomy.js';
import type { ProcessedTrail, TrailWaypoint } from '../src/lib/trail-types.js';
import {
  CAMP_WATER_FILENAME,
  campDescriptionHash,
  campWaterProblem,
  isCampWaterPlace,
  readCampWaterFile,
} from './lib/camp-water.js';
import { readWaterPointsFile, WATER_POINTS_FILENAME, waterPointProblem } from './lib/water-points.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TRAILS = path.join(ROOT, 'data/trails');

const args = process.argv.slice(2);
const accepted = new Set(args[0] === '--accept' ? args.slice(1) : []);
if (args.length > 0 && accepted.size === 0) {
  console.error('Usage: npm run review:camp-water [-- --accept <waypoint id>…]');
  process.exit(1);
}

let open = 0;
for (const dir of fs.readdirSync(TRAILS)) {
  const configPath = path.join(TRAILS, dir, 'trail.json');
  if (!fs.existsSync(configPath)) continue;
  const { id } = JSON.parse(fs.readFileSync(configPath, 'utf-8')) as { id: string };
  const trail = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'public/data/generated', `${id}.json`), 'utf-8')
  ) as ProcessedTrail;
  const waypoints = new Map<string, TrailWaypoint>();
  for (const wp of [
    ...trail.waypoints,
    ...trail.offTrailWaypoints,
    ...[...trail.alternates, ...trail.sideTrips].flatMap(v => v.waypoints ?? []),
  ]) {
    if (wp.id) waypoints.set(firstPassIdOf(wp.id) ?? wp.id, wp);
  }
  review(id, path.join(TRAILS, dir, CAMP_WATER_FILENAME), {
    entries: readCampWaterFile(path.join(TRAILS, dir), id),
    places: [...waypoints].filter(([, wp]) => isCampWaterPlace(wp.type)),
    problem: campWaterProblem,
  });
  review(id, path.join(TRAILS, dir, WATER_POINTS_FILENAME), {
    entries: readWaterPointsFile(path.join(TRAILS, dir), id),
    places: [...waypoints].filter(([, wp]) => isWaterWaypoint(wp.type)),
    problem: (wp, entry) => waterPointProblem(wp, entry, waypoints),
  });
}

/** List what one file has to have read again, and write back the hashes of what was accepted. */
function review<E extends { status: string; note?: string; descriptionHash: string }>(
  trailId: string,
  file: string,
  {
    entries,
    places,
    problem,
  }: {
    entries: Map<string, E>;
    places: [string, TrailWaypoint][];
    problem: (wp: TrailWaypoint, entry: E | undefined) => string | null;
  }
): void {
  let changed = false;
  for (const [wpId, wp] of places) {
    const entry = entries.get(wpId);
    const found = problem(wp, entry);
    if (!found) continue;
    const hash = campDescriptionHash(wp.description);
    if (entry && accepted.has(wpId) && !problem(wp, { ...entry, descriptionHash: hash })) {
      entry.descriptionHash = hash;
      changed = true;
      console.log(`accepted ${trailId} ${wpId} ${wp.name}: still "${entry.status}"`);
      continue;
    }
    open++;
    console.log(`\n${trailId} ${wpId} ${wp.name}: ${found}`);
    if (entry) console.log(`  was "${entry.status}": ${entry.note ?? '(nothing quoted)'}`);
    console.log(`  now: ${wp.description ?? '(no description)'}\n  hash: ${hash}  (${path.basename(file)})`);
  }
  if (changed) {
    fs.writeFileSync(file, `${JSON.stringify({ trailId, places: Object.fromEntries(entries) }, null, 2)}\n`);
  }
}
console.log(open === 0 ? 'Every hut, campsite and water waypoint has a current classification.' : `\n${open} to read.`);
process.exitCode = open === 0 ? 0 : 1;
