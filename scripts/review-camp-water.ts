/**
 * Huts and campsites whose water needs reading again: a description that
 * changed since it was classified, or a place nobody has classified.
 *
 *   npm run review:camp-water                     list them, with what the description says now
 *   npm run review:camp-water -- --accept <id>…   keep the classification: the change was not about water
 *
 * Reads the built trails (`npm run build:trails` first). For a new or changed
 * verdict edit `data/trails/<dir>/camp-water.json` by hand (the shape and the
 * four statuses are in `scripts/lib/camp-water.ts`) and paste the hash printed
 * here; then build again.
 */

import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { firstPassIdOf } from '../src/lib/waypoint-passes.js';
import type { ProcessedTrail, TrailWaypoint } from '../src/lib/trail-types.js';
import {
  CAMP_WATER_FILENAME,
  campDescriptionHash,
  campWaterProblem,
  isCampWaterPlace,
  readCampWaterFile,
} from './lib/camp-water.js';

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
  const entries = readCampWaterFile(path.join(TRAILS, dir), id);
  const places = new Map<string, Pick<TrailWaypoint, 'id' | 'name' | 'type' | 'description'>>();
  for (const wp of [
    ...trail.waypoints,
    ...trail.offTrailWaypoints,
    ...[...trail.alternates, ...trail.sideTrips].flatMap(v => v.waypoints ?? []),
  ]) {
    if (wp.id && isCampWaterPlace(wp.type)) places.set(firstPassIdOf(wp.id) ?? wp.id, wp);
  }

  let changed = false;
  for (const [wpId, wp] of places) {
    const entry = entries.get(wpId);
    if (!campWaterProblem(wp, entry)) continue;
    const hash = campDescriptionHash(wp.description);
    if (entry && accepted.has(wpId) && !campWaterProblem(wp, { ...entry, descriptionHash: hash })) {
      entry.descriptionHash = hash;
      changed = true;
      console.log(`accepted ${id} ${wpId} ${wp.name}: still "${entry.status}"`);
      continue;
    }
    open++;
    console.log(`\n${id} ${wpId} ${wp.name}: ${campWaterProblem(wp, entry)}`);
    if (entry) console.log(`  was "${entry.status}": ${(entry.evidence ?? []).join(' … ') || '(nothing said)'}`);
    console.log(`  now: ${wp.description ?? '(no description)'}\n  hash: ${hash}`);
  }
  if (changed) {
    const json = { trailId: id, places: Object.fromEntries(entries) };
    fs.writeFileSync(path.join(TRAILS, dir, CAMP_WATER_FILENAME), `${JSON.stringify(json, null, 2)}\n`);
  }
}
console.log(open === 0 ? 'Every hut and campsite has a current classification.' : `\n${open} to read.`);
process.exitCode = open === 0 ? 0 : 1;
