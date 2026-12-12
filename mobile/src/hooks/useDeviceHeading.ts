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
import { facingFromReading, watchCompass } from '../services/location-service';

/** Smallest turn (degrees) that moves the arrow. */
export const HEADING_STEP_DEG = 3;

/** Smallest angle between two headings, in degrees (0–180). */
export function headingDelta(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

export function useDeviceHeading(enabled: boolean): number | null {
  const [heading, setHeading] = useState<number | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    let handle: { remove: () => void } | null = null;
    watchCompass((reading) => {
      if (cancelled) return;
      const next = facingFromReading(reading);
      setHeading((prev) => {
        if (next === null || prev === null) return next;
        return headingDelta(prev, next) >= HEADING_STEP_DEG ? next : prev;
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
      setHeading(null);
    };
  }, [enabled]);

  // The cleanup clears the state too, but only after the render that turned
  // the compass off; never hand back a stale heading in that render.
  return enabled ? heading : null;
}
