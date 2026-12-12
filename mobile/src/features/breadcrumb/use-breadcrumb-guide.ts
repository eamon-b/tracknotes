/**
 * Links an open guide to the breadcrumb recorder and the off-route alerts.
 * Called once, by the guide's `GuidePositionProvider`, beside the one GPS
 * session every pane shares.
 *
 *  - The recorder is told which guide is open, its NOBO track and marked
 *    off-track sections, and whether the hiker has location on (which is what
 *    lets an automatic trigger arm). Closing the guide tells it none is.
 *  - Each foreground fix's distance from the trail goes to the off-route
 *    alert, which fires only by its own rules (`off-route-alert.ts`).
 */

import { useEffect, useMemo } from 'react';
import { AppState } from 'react-native';
import { routeBreakStarts } from '@lib/route-breaks';
import type { GuidePosition } from '../../hooks/useGuidePosition';
import { autoRecordFor, useBreadcrumbSettingsStore } from '../../state/breadcrumb-settings-store';
import { useGuide } from '../guide/GuideContext';
import { readOffTrackSections } from './breadcrumb-logic';
import {
  refreshBreadcrumbArming,
  setBreadcrumbGuide,
  useBreadcrumbStore,
} from './breadcrumb-recorder';
import { onOffRouteFix } from './off-route-alert';

export function useBreadcrumbGuide(position: GuidePosition): void {
  const { baseTrail, trailId } = useGuide();
  const points = baseTrail.track.points;
  const breaks = baseTrail.track.breaks;
  const breakStarts = useMemo(() => routeBreakStarts(breaks, 'points'), [breaks]);
  const sections = useMemo(() => readOffTrackSections(baseTrail), [baseTrail]);
  const trailName = baseTrail.config.name;
  const gpsOn = position.isTracking;

  useEffect(() => {
    setBreadcrumbGuide({ trailId, trailName, points, breakStarts, sections, gpsOn }).catch(
      () => undefined,
    );
  }, [trailId, trailName, points, breakStarts, sections, gpsOn]);

  useEffect(
    () => () => {
      setBreadcrumbGuide(null).catch(() => undefined);
    },
    [],
  );

  // A trigger switched on or off for this trail re-arms (or disarms) now.
  const autoOffTrail = useBreadcrumbSettingsStore((s) => autoRecordFor(s, trailId).offTrail);
  const autoSections = useBreadcrumbSettingsStore(
    (s) => autoRecordFor(s, trailId).offTrackSections,
  );
  useEffect(() => {
    refreshBreadcrumbArming().catch(() => undefined);
  }, [autoOffTrail, autoSections]);

  const thresholdM = useBreadcrumbSettingsStore((s) => s.offRouteAlertM);
  const recordingActive = useBreadcrumbStore((s) => s.recording != null);
  const { offTrailMeters } = position;
  useEffect(() => {
    if (offTrailMeters == null) return;
    onOffRouteFix({
      offTrailM: offTrailMeters,
      thresholdM,
      appActive: AppState.currentState === 'active',
      recordingActive,
    });
  }, [offTrailMeters, thresholdM, recordingActive]);
}
