/**
 * The breadcrumb recorder's rules, as pure functions over fixes: no React, no
 * native modules, no clock but the fixes' own timestamps. The controller
 * (`breadcrumb-recorder.ts`) feeds every fix through these and acts on what
 * they return, so each rule is tested here on its own.
 *
 * A recording starts in one of three ways, and only these three:
 *  - `manual`: the hiker taps "Record from here";
 *  - `off-trail`: auto-record is on and a fix lands beyond
 *    `OFF_TRAIL_THRESHOLD_M` from the trail (the guide's own off-trail rule);
 *  - `off-track-section`: auto-record in marked sections is on and a fix
 *    snaps inside a section the trail data marks as off-track.
 *
 * It stops when the hiker taps Stop, or at the auto-stop they chose
 * (`AutoStop`): crossing a trail km, or after being back on the trail for a
 * number of minutes they set. An automatic recording always stops the second
 * way, measured from the moment the hiker is back on the trail (and out of
 * every marked section, for the section trigger).
 */

import { haversineDistance } from '@lib/distance';
import { OFF_TRAIL_THRESHOLD_M } from '@lib/position-on-trail';

/** One GPS fix as the recorder keeps it. */
export interface BreadcrumbFix {
  lat: number;
  lon: number;
  /** Altitude in metres, when the fix had one. */
  ele: number | null;
  /** Horizontal accuracy in metres, when known. */
  accuracy: number | null;
  /** Epoch milliseconds. */
  timestamp: number;
}

/** A fix with where it sits on the guide's trail (NOBO-absolute km). */
export interface SnappedBreadcrumbFix extends BreadcrumbFix {
  /** Main-route km of the nearest point on the trail; null with no track. */
  km: number | null;
  /** Metres from the trail; null with no track. */
  offTrailM: number | null;
}

export type RecordingTrigger = 'manual' | 'off-trail' | 'off-track-section';

/** When a recording stops by itself (the hiker can always stop it sooner). */
export type AutoStop =
  | { kind: 'manual' }
  /** On reaching this main-route km (NOBO-absolute), from either side. */
  | { kind: 'at-km'; km: number }
  /** After this many minutes back on the trail (and out of any marked section). */
  | { kind: 'back-on-trail'; minutes: number };

/**
 * A stretch the trail data marks as off-track (a pathless traverse, a river
 * route). Optional `offTrackSections` on the trail JSON; absent on every trail
 * so far, which leaves that trigger inert.
 */
export interface OffTrackSection {
  startKm: number;
  endKm: number;
  kind: string;
  note?: string;
}

/**
 * The trail's marked off-track sections, read defensively from the loose trail
 * object: anything malformed is skipped rather than trusted. Each comes back
 * with `startKm <= endKm`.
 */
export function readOffTrackSections(trail: unknown): OffTrackSection[] {
  if (!trail || typeof trail !== 'object') return [];
  const raw = (trail as { offTrackSections?: unknown }).offTrackSections;
  if (!Array.isArray(raw)) return [];
  const out: OffTrackSection[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const s = item as Record<string, unknown>;
    const a = s.startKm;
    const b = s.endKm;
    if (typeof a !== 'number' || typeof b !== 'number') continue;
    if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
    out.push({
      startKm: Math.min(a, b),
      endKm: Math.max(a, b),
      kind: typeof s.kind === 'string' ? s.kind : 'off-track',
      ...(typeof s.note === 'string' ? { note: s.note } : {}),
    });
  }
  return out;
}

/** The marked section `km` falls in, or null. */
export function sectionAt(
  km: number | null,
  sections: readonly OffTrackSection[],
): OffTrackSection | null {
  if (km == null) return null;
  return sections.find((s) => km >= s.startKm && km <= s.endKm) ?? null;
}

/** Whether a snapped fix is off the trail by the guide's own rule. */
export function fixIsOffTrail(fix: SnappedBreadcrumbFix): boolean {
  return fix.offTrailM != null && fix.offTrailM > OFF_TRAIL_THRESHOLD_M;
}

// ---------------------------------------------------------------------------
// Ring buffer: the last few fixes, so an automatic recording can begin where
// the hiker left the trail rather than at the fix that noticed it.
// ---------------------------------------------------------------------------

/** How many fixes the ring buffer holds. */
export const RING_BUFFER_CAPACITY = 30;
/** Fixes older than this (before the newest) are dropped from the buffer. */
export const RING_BUFFER_MAX_AGE_MS = 15 * 60 * 1000;

export class FixRingBuffer {
  private items: SnappedBreadcrumbFix[] = [];

  constructor(
    private readonly capacity = RING_BUFFER_CAPACITY,
    private readonly maxAgeMs = RING_BUFFER_MAX_AGE_MS,
  ) {}

  push(fix: SnappedBreadcrumbFix): void {
    this.items.push(fix);
    if (this.items.length > this.capacity) {
      this.items.splice(0, this.items.length - this.capacity);
    }
    const cutoff = fix.timestamp - this.maxAgeMs;
    while (this.items.length > 0 && this.items[0].timestamp < cutoff) this.items.shift();
  }

  toArray(): SnappedBreadcrumbFix[] {
    return [...this.items];
  }

  clear(): void {
    this.items = [];
  }

  get size(): number {
    return this.items.length;
  }

  /**
   * The fixes from the last one that `isInside` rejects (the last on-trail
   * fix: where the hiker left) to the newest, inclusive. With no such fix in
   * the buffer, everything it holds.
   */
  sinceLeaving(isInside: (fix: SnappedBreadcrumbFix) => boolean): SnappedBreadcrumbFix[] {
    for (let i = this.items.length - 1; i >= 0; i--) {
      if (!isInside(this.items[i])) return this.items.slice(i);
    }
    return this.toArray();
  }
}

// ---------------------------------------------------------------------------
// Thinning: what gets written. A storage detail, not a judgement the hiker
// makes, so it is a constant here.
// ---------------------------------------------------------------------------

/** A fix is kept only this far (metres) from the last kept one. */
export const MIN_POINT_SPACING_M = 10;
/** Fixes vaguer than this (metres) are not written. */
export const MAX_POINT_ACCURACY_M = 100;

/** Whether `fix` should be written after `lastKept` (null: nothing written yet). */
export function shouldKeepPoint(fix: BreadcrumbFix, lastKept: BreadcrumbFix | null): boolean {
  if (fix.accuracy != null && fix.accuracy > MAX_POINT_ACCURACY_M) return false;
  if (!lastKept) return true;
  return haversineDistance(lastKept.lat, lastKept.lon, fix.lat, fix.lon) >= MIN_POINT_SPACING_M;
}

/** Thin a run of fixes after `lastKept`; returns the kept ones in order. */
export function thinFixes<T extends BreadcrumbFix>(
  fixes: readonly T[],
  lastKept: BreadcrumbFix | null,
): T[] {
  const kept: T[] = [];
  let last = lastKept;
  for (const f of fixes) {
    if (shouldKeepPoint(f, last)) {
      kept.push(f);
      last = f;
    }
  }
  return kept;
}

// ---------------------------------------------------------------------------
// Triggers
// ---------------------------------------------------------------------------

/** Which automatic triggers the hiker turned on. */
export interface AutoTriggers {
  offTrail: boolean;
  offTrackSections: boolean;
}

/**
 * The automatic trigger this fix fires, or null. Off-trail wins when both
 * apply (it is the stronger statement: the hiker is off the line).
 */
export function autoTriggerFor(
  fix: SnappedBreadcrumbFix,
  triggers: AutoTriggers,
  sections: readonly OffTrackSection[],
): Exclude<RecordingTrigger, 'manual'> | null {
  if (triggers.offTrail && fixIsOffTrail(fix)) return 'off-trail';
  if (triggers.offTrackSections && sectionAt(fix.km, sections)) return 'off-track-section';
  return null;
}

/**
 * The fixes an automatic recording begins with: from the last buffered fix
 * that did not meet the trigger (the point the hiker left the trail or entered
 * the section) to the fix that fired it.
 */
export function leadInFixes(
  buffer: FixRingBuffer,
  trigger: Exclude<RecordingTrigger, 'manual'>,
  sections: readonly OffTrackSection[],
): SnappedBreadcrumbFix[] {
  const inside =
    trigger === 'off-trail'
      ? fixIsOffTrail
      : (f: SnappedBreadcrumbFix) => sectionAt(f.km, sections) != null;
  return buffer.sinceLeaving(inside);
}

// ---------------------------------------------------------------------------
// Auto-stop
// ---------------------------------------------------------------------------

/** What the auto-stop rule remembers between fixes. */
export interface AutoStopState {
  /** The last fix's km, for spotting a km being crossed. */
  lastKm: number | null;
  /** When the hiker came back onto the trail (epoch ms), or null while off it. */
  backSince: number | null;
  /** Whether the recording has been off the trail (or in a section) at all. */
  hasBeenOff: boolean;
}

export function initialAutoStopState(): AutoStopState {
  return { lastKm: null, backSince: null, hasBeenOff: false };
}

/**
 * "Back on the trail" for the back-on-trail auto-stop: on the trail by the
 * guide's rule and, when the section trigger is involved, outside every
 * marked section too.
 */
function isBack(
  fix: SnappedBreadcrumbFix,
  sections: readonly OffTrackSection[],
  countSections: boolean,
): boolean {
  if (fix.offTrailM == null || fixIsOffTrail(fix)) return false;
  if (countSections && sectionAt(fix.km, sections)) return false;
  return true;
}

/**
 * Feed one fix to the auto-stop rule. Returns the new state and whether the
 * recording should stop on this fix.
 *
 * - `at-km`: stops when an on-trail fix reaches the km, or two fixes straddle
 *   it (either direction of travel).
 * - `back-on-trail`: stops once the hiker has been off the trail (or in a
 *   section, for the section trigger) and then back on it, continuously, for
 *   the minutes they set. A recording started on the trail keeps going until
 *   the hiker has left it and come back.
 */
export function stepAutoStop(
  autoStop: AutoStop,
  trigger: RecordingTrigger,
  state: AutoStopState,
  fix: SnappedBreadcrumbFix,
  sections: readonly OffTrackSection[],
): { state: AutoStopState; stop: boolean } {
  const countSections = trigger === 'off-track-section';
  const back = isBack(fix, sections, countSections);
  const next: AutoStopState = {
    lastKm: fix.km ?? state.lastKm,
    hasBeenOff: state.hasBeenOff || (!back && fix.offTrailM != null),
    backSince: back ? (state.backSince ?? fix.timestamp) : null,
  };

  switch (autoStop.kind) {
    case 'manual':
      return { state: next, stop: false };
    case 'at-km': {
      if (fix.km == null || fixIsOffTrail(fix)) return { state: next, stop: false };
      const target = autoStop.km;
      const prev = state.lastKm;
      const crossed =
        prev != null &&
        ((prev < target && fix.km >= target) || (prev > target && fix.km <= target));
      return { state: next, stop: crossed || fix.km === target };
    }
    case 'back-on-trail': {
      if (!next.hasBeenOff || next.backSince == null) return { state: next, stop: false };
      const elapsed = fix.timestamp - next.backSince;
      return { state: next, stop: elapsed >= autoStop.minutes * 60_000 };
    }
  }
}

/** Length of a polyline of fixes, in metres. */
export function pathLengthM(fixes: readonly { lat: number; lon: number }[]): number {
  let total = 0;
  for (let i = 1; i < fixes.length; i++) {
    total += haversineDistance(fixes[i - 1].lat, fixes[i - 1].lon, fixes[i].lat, fixes[i].lon);
  }
  return total;
}

/**
 * A NOBO-absolute km from one the hiker typed in their guide's direction
 * (`displayKm` on the trail as shown, `lengthKm` long).
 */
export function noboKmFromDisplay(displayKm: number, reversed: boolean, lengthKm: number): number {
  return reversed ? lengthKm - displayKm : displayKm;
}
