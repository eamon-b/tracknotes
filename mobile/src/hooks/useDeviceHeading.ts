/**
 * The direction the phone is facing, for the map's location arrow.
 *
 * Runs the compass only while `enabled` (the map has a fix to draw), so the
 * magnetometer is off whenever there is no puck to point. Readings arrive many
 * times a second; a new heading is published only once it has turned by
 * `HEADING_STEP_DEG`, so the map's location source is not rewritten for sensor
 * jitter. Null while the compass is off, unavailable or uncalibrated — the map
 * then draws the plain dot.
 */

import { useEffect, useState } from 'react';
import { facingFromReading, isMagneticReading, watchCompass } from '../services/location-service';

/** Smallest turn (degrees) that moves the arrow. */
export const HEADING_STEP_DEG = 3;

/** Smallest angle between two headings, in degrees (0–180). */
export function headingDelta(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

/** The compass as the map's tools read it. */
export interface CompassState {
  /** Degrees clockwise from north, or null (off, absent or uncalibrated). */
  heading: number | null;
  /**
   * The sensor is reporting but says it is uncalibrated (Expo's accuracy 0):
   * worth a "figure-8" hint. False while it is off, absent, or calibrated, so
   * a phone with no compass is never nagged.
   */
  uncalibrated: boolean;
  /**
   * `heading` is from magnetic north, not true north: the OS had no true
   * heading (see `isMagneticReading`). False while there is no heading.
   */
  magnetic: boolean;
}

const COMPASS_OFF: CompassState = { heading: null, uncalibrated: false, magnetic: false };

/**
 * The compass while `enabled`: the heading (published in `HEADING_STEP_DEG`
 * steps) and whether the sensor reports itself uncalibrated.
 */
export function useCompass(enabled: boolean): CompassState {
  const [state, setState] = useState<CompassState>(COMPASS_OFF);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    let handle: { remove: () => void } | null = null;
    watchCompass((reading) => {
      if (cancelled) return;
      const next = facingFromReading(reading);
      const uncalibrated = reading.accuracy <= 0;
      const nextMagnetic = next !== null && isMagneticReading(reading);
      setState((prev) => {
        let heading = next;
        // Switching between magnetic and true north is always a new answer;
        // within one, only a turn of a step or more is.
        if (next !== null && prev.heading !== null && nextMagnetic === prev.magnetic) {
          heading = headingDelta(prev.heading, next) >= HEADING_STEP_DEG ? next : prev.heading;
        }
        const magnetic = heading !== null && nextMagnetic;
        // Same answer: keep the object, so nothing downstream re-renders.
        if (
          heading === prev.heading &&
          uncalibrated === prev.uncalibrated &&
          magnetic === prev.magnetic
        ) {
          return prev;
        }
        return { heading, uncalibrated, magnetic };
      });
    }).then(
      (sub) => {
        if (cancelled) sub.remove();
        else handle = sub;
      },
      // No compass (or the OS refused it): stay on the dot.
      () => undefined,
    );
    return () => {
      cancelled = true;
      handle?.remove();
      setState(COMPASS_OFF);
    };
  }, [enabled]);

  // The cleanup clears the state too, but only after the render that turned
  // the compass off; never hand back a stale heading in that render.
  return enabled ? state : COMPASS_OFF;
}

/** The heading alone (see `useCompass`). */
export function useDeviceHeading(enabled: boolean): number | null {
  return useCompass(enabled).heading;
}
