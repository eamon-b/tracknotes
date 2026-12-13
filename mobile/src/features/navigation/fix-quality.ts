/**
 * Whether the GPS fix the map is showing can be trusted as "here, now": how old
 * it is and how uncertain, set against the hiker's own limits (`nav-prefs-store`).
 *
 * The watch only reports after the phone has moved (see `location-service`'s
 * profiles), so the age is taken from the freshest fix the phone has: the
 * watch's, or the OS's own last known fix when that is newer
 * (`useMapNavigation`), and a hiker at rest is not flagged. The warning says
 * what is true ("fix 6 min old") and leaves the judgement to the hiker; the
 * map dims the puck so a glance does not read it as live.
 */

import type { DistanceUnit } from '@lib/format-distance';
import { formatShortDistance } from '../guide/waypoint-filters';

export interface FixQuality {
  /** Older than the hiker's stale limit. */
  stale: boolean;
  /** Less certain than the hiker's vague limit. */
  vague: boolean;
  /** "Fix 6 min old · ±80 m", or null when neither applies. */
  text: string | null;
}

export const GOOD_FIX: FixQuality = { stale: false, vague: false, text: null };

/** How old a fix is, in words: "Fix 40 s old", "Fix 6 min old", "Fix 2 h old". */
export function fixAgeText(ageMs: number): string {
  const s = Math.max(0, Math.round(ageMs / 1000));
  if (s < 60) return `Fix ${s} s old`;
  const min = Math.floor(s / 60);
  if (min < 60) return `Fix ${min} min old`;
  return `Fix ${Math.floor(min / 60)} h old`;
}

export function fixQuality(
  fix: { timestamp: number | null; accuracy: number | null },
  nowMs: number,
  limits: { staleFixMinutes: number; vagueFixMeters: number },
  units: DistanceUnit,
): FixQuality {
  if (fix.timestamp == null) return GOOD_FIX;
  const ageMs = nowMs - fix.timestamp;
  const stale = ageMs > limits.staleFixMinutes * 60_000;
  const vague = fix.accuracy != null && fix.accuracy > limits.vagueFixMeters;
  if (!stale && !vague) return GOOD_FIX;
  const parts: string[] = [];
  if (stale) parts.push(fixAgeText(ageMs));
  if (vague && fix.accuracy != null) parts.push(`±${formatShortDistance(fix.accuracy, units)}`);
  return { stale, vague, text: parts.join(' · ') };
}
