/**
 * `data/trails/<dir>/camp-water.json` — what each hut's and campsite's own
 * record says about water, read and classified by a person, and applied by the
 * build with no network. Only `water` and `unreliable` put a `recordedWater`
 * (`@lib/recorded-water`) on the waypoint.
 *
 * ```json
 * {
 *   "trailId": "heaphy",
 *   "places": {
 *     "w_9fb76c04": {
 *       "name": "Brown Campsite",
 *       "status": "water",
 *       "supply": "tap",
 *       "treatment": "boil",
 *       "recordedIn": "DOC facility list",
 *       "evidence": ["untreated tap water", "(DOC advises boiling the water)"],
 *       "descriptionHash": "0123456789ab"
 *     }
 *   }
 * }
 * ```
 *
 * - `water`: the record gives water at the place itself, or names the water its
 *   campers use.
 * - `unreliable`: it does, and calls it seasonal, variable, limited or not
 *   guaranteed. `note` keeps its words.
 *   `away` is the distance it gives to water a walk from the camp.
 * - `none`: it says there is no water, none marked, or none fit to drink.
 * - `unclear`: it says nothing, or only mentions a creek, a tank somewhere else
 *   or a building that is closed. No water is claimed.
 *
 * `evidence` and `note` are verbatim from the description, and
 * `descriptionHash` is of the description that was read, so an edit to it (or a
 * new Te Araroa release) drops the claim until somebody reads it again:
 * `npm run review:camp-water`.
 */

import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { readRecordedWater, type RecordedWater } from '../../src/lib/recorded-water.js';

export const CAMP_WATER_FILENAME = 'camp-water.json';
export const CAMP_WATER_STATUSES = ['water', 'unreliable', 'none', 'unclear'] as const;
export type CampWaterStatus = (typeof CAMP_WATER_STATUSES)[number];

export interface CampWaterEntry {
  /** An editing aid; the build goes by the id. */
  name: string;
  status: CampWaterStatus;
  supply?: string;
  treatment?: string;
  /** How far off the water is, in the description's words ("about 600 m"). */
  away?: string;
  note?: string;
  recordedIn?: 'DOC facility list' | 'description';
  evidence?: string[];
  descriptionHash: string;
}

/** The waypoint fields read and written here. */
export interface CampWaterWaypoint {
  id?: string;
  name: string;
  type: string;
  description?: string;
  recordedWater?: RecordedWater;
}

/** The places that need a classification. Turn-offs (`hut-access`) never do. */
export function isCampWaterPlace(type: string): boolean {
  return type === 'hut' || type === 'campsite';
}

/**
 * The hash of a description as it was read. Te Araroa's start with the place's
 * km, which moves with any change to the route and says nothing about water.
 */
export function campDescriptionHash(description: string | undefined): string {
  const text = (description ?? '').replace(/^km [\d.]+ \| ?/, '').trim();
  return createHash('sha256').update(text).digest('hex').slice(0, 12);
}

/** What the build puts on the waypoint for an entry, or null for none. Throws on a bad entry. */
export function entryRecordedWater(entry: CampWaterEntry, where: string): RecordedWater | null {
  const claims = entry.status === 'water' || entry.status === 'unreliable';
  if (!claims) {
    if (entry.supply || entry.treatment || entry.away)
      throw new Error(`${where}: "${entry.status}" cannot have a supply, treatment or distance`);
    return null;
  }
  const water = readRecordedWater({ ...entry, unreliable: entry.status === 'unreliable' });
  if (!water) throw new Error(`${where}: unknown supply "${entry.supply}"`);
  if (water.treatment !== entry.treatment) throw new Error(`${where}: unknown treatment "${entry.treatment}"`);
  if (water.away !== entry.away) throw new Error(`${where}: "away" is empty or too long`);
  if (water.note !== entry.note) throw new Error(`${where}: note is empty or too long`);
  if (water.unreliable && !water.note)
    throw new Error(`${where}: an unreliable source needs the record's words as "note"`);
  return water;
}

/** The trail's classifications by waypoint id; empty with no file. Throws on a malformed file. */
export function readCampWaterFile(trailDir: string, trailId: string): Map<string, CampWaterEntry> {
  const filePath = path.join(trailDir, CAMP_WATER_FILENAME);
  if (!fs.existsSync(filePath)) return new Map();
  let raw: { trailId?: unknown; places?: unknown };
  try {
    raw = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
  } catch (error) {
    throw new Error(`${filePath}: ${error instanceof Error ? error.message : 'invalid JSON'}`, { cause: error });
  }
  if (raw.trailId !== trailId) throw new Error(`${filePath}: "trailId" should be "${trailId}"`);
  if (typeof raw.places !== 'object' || raw.places === null) throw new Error(`${filePath}: missing "places"`);
  const entries = new Map(Object.entries(raw.places as Record<string, CampWaterEntry>));
  for (const [id, entry] of entries) {
    const where = `${filePath}: ${id}`;
    if (!CAMP_WATER_STATUSES.includes(entry.status)) throw new Error(`${where}: unknown status "${entry.status}"`);
    if (typeof entry.descriptionHash !== 'string') throw new Error(`${where}: missing "descriptionHash"`);
    if (entry.status !== 'unclear' && !entry.evidence?.length) throw new Error(`${where}: missing "evidence"`);
    entryRecordedWater(entry, where);
  }
  return entries;
}

/** Why an entry cannot be used for this waypoint as it reads now, or null. */
export function campWaterProblem(wp: CampWaterWaypoint, entry: CampWaterEntry | undefined): string | null {
  const who = `"${wp.name}" (${wp.id})`;
  if (!entry) return `${who} has not been classified`;
  if (campDescriptionHash(wp.description) !== entry.descriptionHash) {
    return `the description of ${who} changed since its water was classified`;
  }
  const quotes = [...(entry.evidence ?? []), ...(entry.note ? [entry.note] : []), ...(entry.away ? [entry.away] : [])];
  const missing = quotes.find(quote => !(wp.description ?? '').includes(quote));
  return missing === undefined ? null : `${who} quotes words its description does not have: "${missing}"`;
}

/**
 * Set `recordedWater` on the huts and campsites whose classification still
 * stands. Everything else is left without, and named in `problems`.
 */
export function applyCampWater(
  waypoints: CampWaterWaypoint[],
  entries: ReadonlyMap<string, CampWaterEntry>
): { applied: number; problems: string[] } {
  let applied = 0;
  const problems: string[] = [];
  const unmatched = new Set(entries.keys());
  for (const wp of waypoints) {
    if (!isCampWaterPlace(wp.type)) continue;
    const entry = wp.id === undefined ? undefined : entries.get(wp.id);
    if (wp.id !== undefined) unmatched.delete(wp.id);
    const problem = campWaterProblem(wp, entry);
    if (problem) {
      problems.push(problem);
      continue;
    }
    const water = entryRecordedWater(entry!, wp.id!);
    if (!water) continue;
    wp.recordedWater = water;
    applied++;
  }
  for (const id of unmatched) problems.push(`${id} ("${entries.get(id)!.name}") matches no hut or campsite`);
  return { applied, problems };
}
