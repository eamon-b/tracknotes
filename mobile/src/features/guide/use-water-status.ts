/**
 * `useWaterStatus` — the aggregated water verdict for every water waypoint on a
 * trail, keyed by waypoint id.
 *
 * The list pane and the map pane each call this; the read is one small
 * trail-scoped query plus a pure ranking pass, so a per-pane subscription is
 * cheaper than threading the map through the guide shell.
 *
 * Refresh points: mount (per trail), any comment change for this trail (a
 * report filed or deleted here, an outbox drain or a delta pull, via
 * `onSyncChange`), and the app returning to the foreground. The last is what
 * keeps the ages true off the grid: nothing syncs there, and a guide left open
 * for days went on calling an old report "today".
 *
 * A database that is missing or not yet migrated yields an empty map rather than
 * an error: the chip is an enhancement, never a blocker for the datasheet.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { getDatabase } from '../../db/database';
import { listWaterReportsByTrail } from '../../db/water-status-repo';
import { onSyncChange } from '../../sync/sync-events';
import { buildWaterStatusMap, waterWindowStartIso, type WaterAggregate } from './water-aggregate';

const EMPTY: ReadonlyMap<string, WaterAggregate> = new Map();

/** Aggregated water status per waypoint id (empty until the first read lands). */
export function useWaterStatus(trailId: string): ReadonlyMap<string, WaterAggregate> {
  // The read carries the trail it was made for, so switching trails falls back
  // to EMPTY *during render* — the chips never flash the previous trail's
  // verdicts, and no effect has to clear them in a second render pass.
  const [loaded, setLoaded] = useState<{
    trailId: string;
    byWaypoint: ReadonlyMap<string, WaterAggregate>;
  }>({ trailId, byWaypoint: EMPTY });
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  // The read is separated from the state write so both callers below can do the
  // write in a promise callback — setState in an effect *body* cascades renders.
  const read = useCallback(async (): Promise<ReadonlyMap<string, WaterAggregate>> => {
    try {
      const db = await getDatabase();
      const now = Date.now();
      const rows = await listWaterReportsByTrail(db, trailId, waterWindowStartIso(now));
      return buildWaterStatusMap(rows, now);
    } catch (error) {
      // Never surface a chip-sized failure to the pane; log once and stay empty.
      console.warn('Water status unavailable', error);
      return EMPTY;
    }
  }, [trailId]);

  const load = useCallback(() => {
    void read().then((byWaypoint) => {
      if (aliveRef.current) setLoaded({ trailId, byWaypoint });
    });
  }, [read, trailId]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(
    () =>
      onSyncChange((change) => {
        if (change.trailId == null || change.trailId === trailId) load();
      }),
    [load, trailId],
  );

  useEffect(() => {
    const sub = AppState.addEventListener('change', (status) => {
      if (status === 'active') load();
    });
    return () => sub.remove();
  }, [load]);

  return loaded.trailId === trailId ? loaded.byWaypoint : EMPTY;
}
