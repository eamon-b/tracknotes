/**
 * Everything the map pane's navigation tools need, in one hook so `MapPane`
 * only wires it in: the compass, the map's orientation mode, the stale-fix
 * check, back-to-the-trail, go-to-a-place, the two-point measure and the
 * landmark bearing — and the one overlay collection they all draw into.
 *
 * State is the pane's own (`MapPane` is keyed by trail, so a new guide starts
 * clean). Nothing here moves the camera: `GuideMap` follows the position when
 * `mapMode` asks it to, and reports a manual pan back through `onUserPan`,
 * which drops the map out of follow — the map never fights the hiker's finger.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useIsFocused } from 'expo-router';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import {
  bearingAndDistance,
  elevationAtKm,
  pointAtKm,
  type BearingDistance,
  type LatLon,
} from '@lib/nav-geometry';
import { useCompass } from '../../hooks/useDeviceHeading';
import { latestOsFixTime } from '../../services/location-service';
import { useSettingsStore } from '../../state/settings-store';
import { useGuide } from '../guide/GuideContext';
import { useGuideFocus } from '../guide/GuideFocusContext';
import { useGuidePositionContext } from '../guide/GuidePositionContext';
import { fixQuality, type FixQuality } from './fix-quality';
import { useNavPrefsStore } from './nav-prefs-store';
import { buildNavOverlay, LANDMARK_LINE_M } from './nav-overlay';

/**
 * How the map follows the hiker: not at all (the hiker pans; north-up after
 * the button resets it), centred on the fix, or centred and turned so the way
 * the phone faces is up.
 */
export type MapMode = 'free' | 'follow' | 'heading-up';

/** The button's cycle: free → follow → heading-up → free (north-up again). */
export function nextMapMode(mode: MapMode): MapMode {
  return mode === 'free' ? 'follow' : mode === 'follow' ? 'heading-up' : 'free';
}

/** A place the hiker has chosen to head to in a straight line. */
export interface NavTarget extends LatLon {
  name: string;
  /** Its height in metres, when the data has one. */
  elevation: number | null;
}

/** A straight-line readout: how far, which way, and (for a place) how much higher. */
export interface NavLeg extends BearingDistance {
  /** Metres higher (+) or lower (−) than the hiker, or null when unknown. */
  climbM?: number | null;
}

/** What the readout card shows. */
export interface NavReadouts {
  /** Off trail: to the nearest point on the route, and back to where they left it. */
  toTrail: NavLeg | null;
  toLeft: NavLeg | null;
  goto: (NavLeg & { name: string }) | null;
  /** The measured line between two tapped points. */
  measure: BearingDistance | null;
}

/** Whether the screen is kept awake: only while the map is following. */
export function wantsKeepAwake(mode: MapMode): boolean {
  return mode !== 'free';
}

const KEEP_AWAKE_TAG = 'tracknotes-nav-follow';
/** How often the fix's age is re-read, so "fix 6 min old" moves on by itself. */
const FIX_AGE_TICK_MS = 15_000;

export function useMapNavigation() {
  const { trail } = useGuide();
  const units = useSettingsStore((s) => s.units);
  const { position, accuracy, status, currentKm, fixTimestamp, lastOnTrail } =
    useGuidePositionContext();

  // --- Tools' own state ----------------------------------------------------
  const [mapMode, setMapMode] = useState<MapMode>('free');
  const [target, setTarget] = useState<NavTarget | null>(null);
  const [measuring, setMeasuring] = useState(false);
  const [measurePoints, setMeasurePoints] = useState<LatLon[]>([]);
  /** The landmark tool: open, its locked bearing, and whether it is drawn. */
  const [landmarkOpen, setLandmarkOpen] = useState(false);
  const [locked, setLocked] = useState<{ deg: number; magnetic: boolean } | null>(null);
  const lockedBearing = locked?.deg ?? null;
  const [drawBearing, setDrawBearing] = useState(false);
  const [calibrationDismissed, setCalibrationDismissed] = useState(false);

  // The compass runs while there is a puck to turn or a bearing to take, and
  // only while the map is on screen: the pane stays mounted (hidden) under the
  // other panes and under pushed screens, where it would drain the battery
  // and re-render for nothing.
  const isFocused = useIsFocused();
  const mapShown = useGuideFocus().pane === 'map' && isFocused;
  const compass = useCompass(mapShown && (position !== null || landmarkOpen));

  // --- Keep the screen on while following ---------------------------------
  const keepAwake = wantsKeepAwake(mapMode);
  useEffect(() => {
    if (!keepAwake) return;
    activateKeepAwakeAsync(KEEP_AWAKE_TAG).catch(() => {});
    return () => {
      void deactivateKeepAwake(KEEP_AWAKE_TAG);
    };
  }, [keepAwake]);

  // Following needs a fix; without one there is nothing to follow (and GPS
  // turned back on later starts free, not following).
  if (!position && mapMode !== 'free') setMapMode('free');

  const cycleMapMode = useCallback(() => setMapMode((m) => nextMapMode(m)), []);
  const onUserPan = useCallback(() => setMapMode((m) => (m === 'free' ? m : 'free')), []);

  // --- Fix quality (ticks so the age moves on between fixes) ---------------
  const staleFixMinutes = useNavPrefsStore((s) => s.staleFixMinutes);
  const vagueFixMeters = useNavPrefsStore((s) => s.vagueFixMeters);
  const [tick, setTick] = useState(() => Date.now());
  /**
   * The OS's own latest fix, when newer than the last one the watch reported:
   * a hiker standing still gets no callbacks (the watch waits for 10 m of
   * movement) but is still being fixed, so the puck is not stale.
   */
  const [osFixAt, setOsFixAt] = useState<number | null>(null);
  const staleMs = staleFixMinutes * 60_000;
  useEffect(() => {
    if (fixTimestamp == null) return;
    let cancelled = false;
    const id = setInterval(() => {
      const t = Date.now();
      setTick(t);
      // Ask the OS once the reported fix is half-way to stale, so a hiker at
      // rest is never flagged even for one tick.
      if (t - fixTimestamp <= staleMs / 2) return;
      latestOsFixTime().then(
        (at) => {
          if (!cancelled && at != null && at > fixTimestamp) {
            setOsFixAt((prev) => (prev != null && prev >= at ? prev : at));
          }
        },
        () => undefined,
      );
    }, FIX_AGE_TICK_MS);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [fixTimestamp, staleMs]);
  // The freshest fix the phone has: the watch's, or the OS's newer one.
  const freshestFix = fixTimestamp == null ? null : Math.max(fixTimestamp, osFixAt ?? fixTimestamp);
  // A fix's own time is a fresh reading of the clock, so a new fix is never
  // aged by a tick from before it arrived.
  const now = Math.max(tick, freshestFix ?? 0);
  const quality: FixQuality = useMemo(
    () =>
      fixQuality(
        { timestamp: freshestFix, accuracy },
        now,
        { staleFixMinutes, vagueFixMeters },
        units,
      ),
    [freshestFix, accuracy, now, staleFixMinutes, vagueFixMeters, units],
  );

  // --- Back to the trail ---------------------------------------------------
  const points = trail.track.points;
  const offTrail = status === 'off-trail';
  const nearestOnTrail = useMemo(
    () => (offTrail && currentKm != null ? pointAtKm(points, currentKm) : null),
    [offTrail, currentKm, points],
  );
  const leftAt = offTrail ? lastOnTrail : null;

  // --- Readouts ------------------------------------------------------------
  const readouts: NavReadouts = useMemo(() => {
    const leg = (to: LatLon | null): NavLeg | null =>
      position && to ? bearingAndDistance(position, to) : null;
    let goto: NavReadouts['goto'] = null;
    if (position && target) {
      // Height from the trail's data at the hiker's km — the same source the
      // place's own height comes from (see `elevationAtKm`).
      const here = currentKm != null ? elevationAtKm(points, currentKm) : null;
      goto = {
        ...bearingAndDistance(position, target),
        name: target.name,
        climbM: here != null && target.elevation != null ? target.elevation - here : null,
      };
    }
    return {
      toTrail: leg(nearestOnTrail),
      toLeft: leg(leftAt),
      goto,
      measure:
        measurePoints.length >= 2 ? bearingAndDistance(measurePoints[0], measurePoints[1]) : null,
    };
  }, [position, target, currentKm, points, nearestOnTrail, leftAt, measurePoints]);

  // --- Measure -------------------------------------------------------------
  const startMeasuring = useCallback(() => {
    setMeasurePoints([]);
    setMeasuring(true);
    setMapMode('free');
  }, []);
  const stopMeasuring = useCallback(() => {
    setMeasuring(false);
    setMeasurePoints([]);
  }, []);
  /** A tap while measuring: the first two set the ends, a third starts again. */
  const onMeasureTap = useCallback((lat: number, lon: number) => {
    setMeasurePoints((prev) => (prev.length >= 2 ? [{ lat, lon }] : [...prev, { lat, lon }]));
  }, []);

  // --- Landmark bearing ----------------------------------------------------
  const openLandmark = useCallback(() => {
    setLocked(null);
    setDrawBearing(false);
    setLandmarkOpen(true);
  }, []);
  const closeLandmark = useCallback(() => {
    setLandmarkOpen(false);
    setLocked(null);
    setDrawBearing(false);
  }, []);
  const lockBearing = useCallback(() => {
    if (compass.heading != null) setLocked({ deg: compass.heading, magnetic: compass.magnetic });
  }, [compass.heading, compass.magnetic]);
  const unlockBearing = useCallback(() => setLocked(null), []);
  // A magnetic bearing is not drawn: the map is true north, and the two can
  // be 20° or more apart.
  const lockedMagnetic = locked?.magnetic ?? false;

  // --- Overlay -------------------------------------------------------------
  const overlay = useMemo(
    () =>
      buildNavOverlay({
        position,
        nearestOnTrail,
        lastOnTrail: leftAt,
        target,
        measure: measuring ? measurePoints : [],
        landmark:
          landmarkOpen && drawBearing && lockedBearing != null && !lockedMagnetic
            ? { bearingDeg: lockedBearing, lengthM: LANDMARK_LINE_M }
            : null,
      }),
    [
      position,
      nearestOnTrail,
      leftAt,
      target,
      measuring,
      measurePoints,
      landmarkOpen,
      drawBearing,
      lockedBearing,
      lockedMagnetic,
    ],
  );

  // GPS on but the compass says it is uncalibrated: offer the figure-8 hint.
  const showCalibrationHint = compass.uncalibrated && !calibrationDismissed;
  const dismissCalibrationHint = useCallback(() => setCalibrationDismissed(true), []);

  return {
    units,
    heading: compass.heading,
    /** `heading` is from magnetic north (the OS has no true heading yet). */
    headingMagnetic: compass.magnetic,
    mapMode,
    cycleMapMode,
    onUserPan,
    fixQuality: quality,
    readouts,
    overlay,
    target,
    setTarget,
    measuring,
    measurePointCount: measurePoints.length,
    startMeasuring,
    stopMeasuring,
    onMeasureTap,
    landmark: {
      open: landmarkOpen,
      lockedBearing,
      /** The locked bearing is from magnetic north, not true. */
      lockedMagnetic,
      drawn: drawBearing,
      canDraw: position !== null && !lockedMagnetic,
      openTool: openLandmark,
      close: closeLandmark,
      lock: lockBearing,
      unlock: unlockBearing,
      setDrawn: setDrawBearing,
    },
    showCalibrationHint,
    dismissCalibrationHint,
  };
}

export type MapNavigation = ReturnType<typeof useMapNavigation>;
