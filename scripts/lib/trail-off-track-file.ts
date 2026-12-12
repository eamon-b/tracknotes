/**
 * `data/trails/<dir>/off-track.json` — the stretches of a trail that are not a
 * formed or marked track, written by hand and read by the build with no
 * network. `buildTrail` resolves them to main-route km
 * (`@lib/off-track` `resolveOffTrackSections`) and publishes them as the trail
 * JSON's `offTrackSections`.
 *
 * File shape:
 *
 * ```json
 * {
 *   "note": "Why these sections, and what was left out (optional).",
 *   "sections": [
 *     {
 *       "from": { "waypoint": "w_d5484bd1" },
 *       "to": { "waypoint": "w_a7b20c9d" },
 *       "kind": "glacier",
 *       "note": "What the ground is like.",
 *       "source": "Where that comes from."
 *     }
 *   ]
 * }
 * ```
 *
 * An end is `{ "waypoint": "<id>", "offsetKm"?: n }` (a main-route waypoint's
 * stable id; a later pass is `<id>_2`), `{ "lat", "lon" }` (snapped to the main
 * route, within 250 m), or `{ "km" }`. Prefer the first two: they survive a
 * GPX edit that moves every km. No file, no sections.
 */

import * as fs from 'fs';
import * as path from 'path';
import { parseOffTrackFile, type OffTrackSectionSpec } from '../../src/lib/off-track.js';

export const OFF_TRACK_FILENAME = 'off-track.json';

export function trailOffTrackPath(trailDir: string): string {
  return path.join(trailDir, OFF_TRACK_FILENAME);
}

/** The trail's authored sections, or an empty list when it has no file. Throws on a malformed file. */
export function readTrailOffTrackFile(trailDir: string): OffTrackSectionSpec[] {
  const filePath = trailOffTrackPath(trailDir);
  if (!fs.existsSync(filePath)) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
  } catch (error) {
    throw new Error(`${filePath}: ${error instanceof Error ? error.message : 'invalid JSON'}`, { cause: error });
  }
  return parseOffTrackFile(raw, filePath);
}
