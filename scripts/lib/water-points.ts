/**
 * `data/trails/<dir>/water-points.json` — what each `water`, `water-tank` and
 * `teahouse` waypoint's own text says about how far its water can be relied
 * on, read and classified by a person, and applied by the build as the
 * waypoint's `waterRecord` (`@lib/recorded-water`). The companion of
 * `camp-water.json`, which says whether a hut or camp has water at all.
 *
 * ```json
 * {
 *   "trailId": "aawt",
 *   "places": {
 *     "w_c2dad473": {
 *       "name": "Cascade Creek 2",
 *       "status": "doubtful",
 *       "note": "seasonal like all of them",
 *       "noteFrom": "w_36687f96",
 *       "descriptionHash": "0123456789ab"
 *     }
 *   }
 * }
 * ```
 *
 * - `doubtful`: the record calls it seasonal, variable, limited, or liable to
 *   run low or dry. `note` has its words, verbatim.
 * - `unmarked`: the record raises no such doubt, which is not a promise. A
 *   `note` is optional.
 * - `not-drinkable`: the record says so; `note` has its words. The planner does
 *   not count it as water.
 *
 * `noteFrom` is the waypoint the words were said of, when it is another one: a
 * point on the same water, or one whose words take in this place too ("tanks in
 * this dry ridge country are sometimes empty"). `descriptionHash` is of the description
 * that was read: when that changes, the build drops the reading and falls back
 * to the wordings in `@lib/recorded-water` until somebody reads it again
 * (`npm run review:camp-water`).
 */

import * as fs from 'fs';
import * as path from 'path';
import { readWaterPointRecord, type WaterPointRecord } from '../../src/lib/recorded-water.js';
import { placeIdOf } from '../../src/lib/waypoint-passes.js';
import { isWaterWaypoint } from '../../src/lib/waypoint-taxonomy.js';
import { campDescriptionHash } from './camp-water.js';

export const WATER_POINTS_FILENAME = 'water-points.json';

export interface WaterPointEntry {
  /** An editing aid; the build goes by the id. */
  name: string;
  status: string;
  note?: string;
  noteFrom?: string;
  descriptionHash: string;
}

/** The waypoint fields read and written here. */
export interface WaterPointWaypoint {
  id?: string;
  name: string;
  type: string;
  description?: string;
  waterRecord?: WaterPointRecord;
}

/** The trail's readings by waypoint id; empty with no file. Throws on a malformed file. */
export function readWaterPointsFile(trailDir: string, trailId: string): Map<string, WaterPointEntry> {
  const filePath = path.join(trailDir, WATER_POINTS_FILENAME);
  if (!fs.existsSync(filePath)) return new Map();
  let raw: { trailId?: unknown; places?: unknown };
  try {
    raw = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
  } catch (error) {
    throw new Error(`${filePath}: ${error instanceof Error ? error.message : 'invalid JSON'}`, { cause: error });
  }
  if (raw.trailId !== trailId) throw new Error(`${filePath}: "trailId" should be "${trailId}"`);
  if (typeof raw.places !== 'object' || raw.places === null) throw new Error(`${filePath}: missing "places"`);
  const entries = new Map(Object.entries(raw.places as Record<string, WaterPointEntry>));
  for (const [id, entry] of entries) {
    const where = `${filePath}: ${id}`;
    const record = readWaterPointRecord(entry);
    if (!record) throw new Error(`${where}: unknown status "${entry.status}"`);
    if (record.note !== entry.note) throw new Error(`${where}: note is empty or too long`);
    if (record.status !== 'unmarked' && !record.note) throw new Error(`${where}: needs the record's words as "note"`);
    if (entry.noteFrom !== undefined && !record.note) throw new Error(`${where}: "noteFrom" without a "note"`);
    if (typeof entry.descriptionHash !== 'string') throw new Error(`${where}: missing "descriptionHash"`);
  }
  return entries;
}

/** What the build puts on the waypoint for an entry. */
export function entryWaterRecord(
  entry: WaterPointEntry,
  byId: ReadonlyMap<string, WaterPointWaypoint>
): WaterPointRecord {
  const from = entry.noteFrom === undefined ? undefined : byId.get(entry.noteFrom)?.name;
  return readWaterPointRecord({ ...entry, from })!;
}

/** Why an entry cannot be used for this waypoint as it reads now, or null. */
export function waterPointProblem(
  wp: WaterPointWaypoint,
  entry: WaterPointEntry | undefined,
  byId: ReadonlyMap<string, WaterPointWaypoint>
): string | null {
  const who = `"${wp.name}" (${wp.id})`;
  if (!entry) return `${who} has not been classified`;
  if (campDescriptionHash(wp.description) !== entry.descriptionHash) {
    return `the description of ${who} changed since its water was classified`;
  }
  const said = entry.noteFrom === undefined ? wp : byId.get(entry.noteFrom);
  if (!said) return `${who} quotes ${entry.noteFrom}, which is not on the trail`;
  return (said.description ?? '').includes(entry.note ?? '')
    ? null
    : `${who} quotes words ${said === wp ? 'its description does' : `"${said.name}" does`} not have: "${entry.note}"`;
}

/** Set `waterRecord` on the water waypoints whose reading still stands; the rest are named in `problems`. */
export function applyWaterPoints(
  waypoints: WaterPointWaypoint[],
  entries: ReadonlyMap<string, WaterPointEntry>
): { applied: number; problems: string[] } {
  // A later pass of a place, or its row on an alternate, shares the place's entry.
  const byId = new Map(waypoints.flatMap(wp => (wp.id === undefined ? [] : [[placeIdOf(wp.id), wp] as const])));
  const unmatched = new Set(entries.keys());
  const problems: string[] = [];
  let applied = 0;
  for (const wp of waypoints) {
    if (!isWaterWaypoint(wp.type)) continue;
    const placeId = wp.id === undefined ? undefined : placeIdOf(wp.id);
    const entry = placeId === undefined ? undefined : entries.get(placeId);
    if (placeId !== undefined) unmatched.delete(placeId);
    const problem = waterPointProblem(wp, entry, byId);
    if (problem) {
      problems.push(problem);
      continue;
    }
    wp.waterRecord = entryWaterRecord(entry!, byId);
    applied++;
  }
  for (const id of unmatched) problems.push(`${id} ("${entries.get(id)!.name}") matches no water waypoint`);
  return { applied, problems };
}
