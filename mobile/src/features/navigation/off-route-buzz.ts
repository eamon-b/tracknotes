/**
 * A single haptic buzz when the hiker strays further from the route than the
 * distance they set (`nav-prefs-store`), while the app is in the foreground.
 *
 * It buzzes on the way out, once: it re-arms only after the fix is back within
 * `REARM_FRACTION` of the distance, so a fix wobbling around the line does not
 * buzz on every update. Foreground only — the app has no background location —
 * and nothing here starts GPS: it reads the guide's position as it comes.
 *
 * Kept in a module of its own on purpose: a background off-route notification
 * during breadcrumb recording is being built separately, and the two are to be
 * reconciled (one rule for "off route", two ways of saying it) when they meet.
 */

import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import * as Haptics from 'expo-haptics';
import { useGuidePositionContext } from '../guide/GuidePositionContext';
import { useNavPrefsStore } from './nav-prefs-store';

/** Back within this fraction of the buzz distance re-arms the buzz. */
export const REARM_FRACTION = 0.8;

/**
 * One step of the buzz's state machine: whether to buzz now, and whether it is
 * armed for the next fix. Pure, so the rule is tested without a phone.
 */
export function offRouteStep(
  armed: boolean,
  offTrailMeters: number | null,
  thresholdM: number,
): { buzz: boolean; armed: boolean } {
  if (offTrailMeters == null) return { buzz: false, armed };
  if (armed && offTrailMeters > thresholdM) return { buzz: true, armed: false };
  if (!armed && offTrailMeters <= thresholdM * REARM_FRACTION) return { buzz: false, armed: true };
  return { buzz: false, armed };
}

/** Mounted once per guide (`GuideView`): watches the shared position and buzzes. */
export function OffRouteBuzz(): null {
  const { offTrailMeters } = useGuidePositionContext();
  const on = useNavPrefsStore((s) => s.offRouteBuzzOn);
  const thresholdM = useNavPrefsStore((s) => s.offRouteBuzzMeters);
  // Armed from the start, so a guide opened already far off the route buzzes
  // once: the hiker may not have noticed.
  const armed = useRef(true);

  useEffect(() => {
    if (!on) {
      armed.current = true;
      return;
    }
    const step = offRouteStep(armed.current, offTrailMeters, thresholdM);
    armed.current = step.armed;
    if (step.buzz && AppState.currentState === 'active') {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
    }
  }, [on, offTrailMeters, thresholdM]);

  return null;
}
