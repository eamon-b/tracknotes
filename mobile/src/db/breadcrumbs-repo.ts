/**
 * Breadcrumb tracks: where the hiker walked, recorded on this phone and kept
 * here (schema v9). Never synced; nothing in `sync/` reads these tables.
 *
 * Points are appended in small batches while a recording runs, each batch in
 * one transaction with the header's running totals, so a crash mid-batch
 * leaves the header and its points agreeing. Inside `withTransaction` every
 * statement goes through `tx` (see `transaction.ts`).
 */

import { haversineDistance } from '@lib/distance';
import type { SqlDatabase } from './sql-database';
import { withTransaction } from './transaction';

export type BreadcrumbTrigger = 'manual' | 'off-trail' | 'off-track-section';

export interface BreadcrumbTrack {
  id: string;
  trailId: string | null;
  trailName: string | null;
  name: string;
  trigger: BreadcrumbTrigger;
  /** ISO-8601. */
  startedAt: string;
  /** ISO-8601; null while recording (or until the next launch closes it). */
  endedAt: string | null;
  pointCount: number;
  distanceM: number;
}

export interface BreadcrumbPoint {
  lat: number;
  lon: number;
  ele: number | null;
  accuracy: number | null;
  /** Epoch milliseconds. */
  timeMs: number;
}

interface TrackRow {
  id: string;
  trail_id: string | null;
  trail_name: string | null;
  name: string;
  trigger: BreadcrumbTrigger;
  started_at: string;
  ended_at: string | null;
  point_count: number;
  distance_m: number;
}

interface PointRow {
  seq: number;
  lat: number;
  lon: number;
  ele: number | null;
  accuracy: number | null;
  time_ms: number;
}

function rowToTrack(r: TrackRow): BreadcrumbTrack {
  return {
    id: r.id,
    trailId: r.trail_id,
    trailName: r.trail_name,
    name: r.name,
    trigger: r.trigger,
    startedAt: r.started_at,
    endedAt: r.ended_at,
    pointCount: r.point_count,
    distanceM: r.distance_m,
  };
}

/** Time-ordered id (no crypto dependency), as `routes-repo` mints them. */
export function generateBreadcrumbId(): string {
  return `b_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

export interface NewBreadcrumbTrack {
  id?: string;
  trailId: string | null;
  trailName: string | null;
  name: string;
  trigger: BreadcrumbTrigger;
  startedAt: string;
}

export async function createTrack(
  db: SqlDatabase,
  input: NewBreadcrumbTrack,
): Promise<BreadcrumbTrack> {
  const id = input.id ?? generateBreadcrumbId();
  await db.runAsync(
    `INSERT INTO breadcrumb_tracks (id, trail_id, trail_name, name, trigger, started_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [id, input.trailId, input.trailName, input.name, input.trigger, input.startedAt],
  );
  return {
    id,
    trailId: input.trailId,
    trailName: input.trailName,
    name: input.name,
    trigger: input.trigger,
    startedAt: input.startedAt,
    endedAt: null,
    pointCount: 0,
    distanceM: 0,
  };
}

/**
 * Append points after the track's last one, and add them to its totals. The
 * distance added includes the step from the last stored point to the first
 * new one. A track deleted meanwhile takes nothing.
 */
export async function appendPoints(
  db: SqlDatabase,
  trackId: string,
  points: readonly BreadcrumbPoint[],
): Promise<void> {
  if (points.length === 0) return;
  await withTransaction(db, async (tx) => {
    const header = await tx.getFirstAsync<{ point_count: number }>(
      'SELECT point_count FROM breadcrumb_tracks WHERE id = ?',
      [trackId],
    );
    if (!header) return;
    const last = await tx.getFirstAsync<PointRow>(
      'SELECT seq, lat, lon, ele, accuracy, time_ms FROM breadcrumb_points WHERE track_id = ? ORDER BY seq DESC LIMIT 1',
      [trackId],
    );
    let seq = last ? last.seq + 1 : 0;
    let prev: { lat: number; lon: number } | null = last;
    let added = 0;
    for (const p of points) {
      await tx.runAsync(
        'INSERT INTO breadcrumb_points (track_id, seq, lat, lon, ele, accuracy, time_ms) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [trackId, seq, p.lat, p.lon, p.ele, p.accuracy, Math.round(p.timeMs)],
      );
      if (prev) added += haversineDistance(prev.lat, prev.lon, p.lat, p.lon);
      prev = p;
      seq++;
    }
    await tx.runAsync(
      'UPDATE breadcrumb_tracks SET point_count = point_count + ?, distance_m = distance_m + ? WHERE id = ?',
      [points.length, added, trackId],
    );
  });
}

/** Mark a track finished. */
export async function finishTrack(
  db: SqlDatabase,
  trackId: string,
  endedAt: string,
): Promise<void> {
  await db.runAsync('UPDATE breadcrumb_tracks SET ended_at = ? WHERE id = ? AND ended_at IS NULL', [
    endedAt,
    trackId,
  ]);
}

/**
 * Close every track left open (the app was closed while it recorded): each
 * ends at its last point, or its start when it has none. Returns how many.
 */
export async function closeOpenTracks(db: SqlDatabase): Promise<number> {
  const open = await db.getAllAsync<{ id: string; started_at: string }>(
    'SELECT id, started_at FROM breadcrumb_tracks WHERE ended_at IS NULL',
  );
  for (const t of open) {
    const last = await db.getFirstAsync<{ time_ms: number }>(
      'SELECT time_ms FROM breadcrumb_points WHERE track_id = ? ORDER BY seq DESC LIMIT 1',
      [t.id],
    );
    const endedAt = last ? new Date(last.time_ms).toISOString() : t.started_at;
    await finishTrack(db, t.id, endedAt);
  }
  return open.length;
}

/** Every track, newest first. */
export async function listTracks(db: SqlDatabase): Promise<BreadcrumbTrack[]> {
  const rows = await db.getAllAsync<TrackRow>(
    'SELECT * FROM breadcrumb_tracks ORDER BY started_at DESC, rowid DESC',
  );
  return rows.map(rowToTrack);
}

export async function getTrack(db: SqlDatabase, id: string): Promise<BreadcrumbTrack | null> {
  const row = await db.getFirstAsync<TrackRow>('SELECT * FROM breadcrumb_tracks WHERE id = ?', [
    id,
  ]);
  return row ? rowToTrack(row) : null;
}

/** A track's points in recorded order. */
export async function getTrackPoints(db: SqlDatabase, id: string): Promise<BreadcrumbPoint[]> {
  const rows = await db.getAllAsync<PointRow>(
    'SELECT seq, lat, lon, ele, accuracy, time_ms FROM breadcrumb_points WHERE track_id = ? ORDER BY seq',
    [id],
  );
  return rows.map((r) => ({
    lat: r.lat,
    lon: r.lon,
    ele: r.ele,
    accuracy: r.accuracy,
    timeMs: r.time_ms,
  }));
}

export async function renameTrack(db: SqlDatabase, id: string, name: string): Promise<void> {
  await db.runAsync('UPDATE breadcrumb_tracks SET name = ? WHERE id = ?', [name, id]);
}

/** Delete a track and its points (the FK cascade is off in production). */
export async function deleteTrack(db: SqlDatabase, id: string): Promise<void> {
  await withTransaction(db, async (tx) => {
    await tx.runAsync('DELETE FROM breadcrumb_points WHERE track_id = ?', [id]);
    await tx.runAsync('DELETE FROM breadcrumb_tracks WHERE id = ?', [id]);
  });
}
