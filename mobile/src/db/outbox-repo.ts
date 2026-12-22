/**
 * Outbox repository — the durable FIFO queue of pending writes (comment
 * creates, deletes, photo uploads, moderation reports, and day-plan documents)
 * that the sync layer drains against the API. `kind='photo'` rows carry
 * `{ commentId, localUri, contentType }` and are gated by the drain until their
 * comment row is server-confirmed; `kind='report'` rows carry
 * `{ commentId, reason, detail }` and have no local comment row of their own;
 * `kind='plan'` rows carry the whole `PlanDocument` and `kind='plan-delete'`
 * rows carry `{ id }` (see `sync/comment-sync`).
 *
 * `waypoint_id` is the row's ENTITY KEY, not always a waypoint: a comment write
 * names the waypoint it is filed against, a plan write names the plan id. It is
 * what {@link replacePending} matches on, so one column serves both.
 *
 * The outbox holds only un-acknowledged work: a row is removed the moment its
 * write is confirmed. `attempts` / `last_error` drive the retry backoff and the
 * "failed" affordance in the UI; `status` is presentational (pending → sending
 * → failed) and is reset to `pending` when a drain is interrupted (offline /
 * 401) so a subsequent run picks it back up; a 5xx leaves it `pending` too, but
 * charged an attempt (`markRetry`), so the backoff spaces out the retries.
 */

import type { SqlDatabase } from './sql-database';

/**
 * What a queued row is.
 *
 * `plan` is a FULL REPLACE of one plan document, so only the newest row for a
 * plan is worth sending — see {@link replacePending}, which the plan enqueue
 * path calls first. `plan-delete` tombstones it server-side.
 *
 * `waypoint` is the same kind of full replace for a shared hiker waypoint (the
 * row's `id` is a fresh uuid, `waypoint_id` the waypoint), `waypoint-delete`
 * its tombstone and `waypoint-report` a report against someone else's.
 */
export type OutboxKind =
  | 'comment'
  | 'delete'
  | 'photo'
  | 'report'
  | 'plan'
  | 'plan-delete'
  | 'waypoint'
  | 'waypoint-delete'
  | 'waypoint-report';
export type OutboxStatus = 'pending' | 'sending' | 'failed';

export interface OutboxItem {
  id: string;
  kind: OutboxKind;
  trailId: string | null;
  waypointId: string | null;
  payloadJson: string;
  createdAt: string;
  attempts: number;
  lastError: string | null;
  status: OutboxStatus;
}

export interface EnqueueInput {
  id: string;
  kind: OutboxKind;
  trailId?: string | null;
  /** The entity this write is about: a waypoint id, or a plan id for plan rows. */
  waypointId?: string | null;
  /** Serialized request body. */
  payload: unknown;
  /**
   * When the write was queued, as an ISO-8601 UTC instant
   * (`new Date(ms).toISOString()`). Required: it is the base of the retry
   * backoff and the FIFO order, and the column default used to be SQLite's
   * zone-less `datetime('now')`, which `Date.parse` reads as local time (see
   * schema migration 6).
   */
  createdAt: string;
}

interface OutboxRow {
  id: string;
  kind: OutboxKind;
  trail_id: string | null;
  waypoint_id: string | null;
  payload_json: string;
  created_at: string;
  attempts: number;
  last_error: string | null;
  status: OutboxStatus;
}

function toItem(row: OutboxRow): OutboxItem {
  return {
    id: row.id,
    kind: row.kind,
    trailId: row.trail_id,
    waypointId: row.waypoint_id,
    payloadJson: row.payload_json,
    createdAt: row.created_at,
    attempts: row.attempts,
    lastError: row.last_error,
    status: row.status,
  };
}

/** Enqueue a write. Replaces any prior row for the same id. */
export async function enqueue(db: SqlDatabase, input: EnqueueInput): Promise<void> {
  const payloadJson = JSON.stringify(input.payload ?? null);
  await db.runAsync(
    `INSERT INTO outbox (id, kind, trail_id, waypoint_id, payload_json, created_at, attempts, status)
     VALUES (?, ?, ?, ?, ?, ?, 0, 'pending')
     ON CONFLICT(id) DO UPDATE SET
       kind = excluded.kind,
       trail_id = excluded.trail_id,
       waypoint_id = excluded.waypoint_id,
       payload_json = excluded.payload_json,
       created_at = excluded.created_at,
       attempts = 0,
       last_error = NULL,
       status = 'pending'`,
    [
      input.id,
      input.kind,
      input.trailId ?? null,
      input.waypointId ?? null,
      payloadJson,
      input.createdAt,
    ],
  );
}

/** All queued items in FIFO order (oldest first). */
export async function listPending(db: SqlDatabase): Promise<OutboxItem[]> {
  const rows = await db.getAllAsync<OutboxRow>(
    'SELECT * FROM outbox ORDER BY created_at ASC, id ASC',
  );
  return rows.map(toItem);
}

/** Fetch a single queued item by id. */
export async function getById(db: SqlDatabase, id: string): Promise<OutboxItem | null> {
  const row = await db.getFirstAsync<OutboxRow>('SELECT * FROM outbox WHERE id = ?', [id]);
  return row ? toItem(row) : null;
}

/**
 * Mark an item as in-flight. Returns false when the row is gone — cancelled or
 * superseded after the drain listed it — so the drain does not send it.
 */
export async function markSending(db: SqlDatabase, id: string): Promise<boolean> {
  const { changes } = await db.runAsync("UPDATE outbox SET status = 'sending' WHERE id = ?", [id]);
  return changes > 0;
}

/**
 * The comment ids with a queued `delete`. A delete row's id is usually the
 * comment's own, but one queued while the comment's create was in flight has a
 * fresh id (the create's row still holds the comment id), so the target is
 * read from the payload too.
 */
export async function queuedCommentDeletes(db: SqlDatabase): Promise<Set<string>> {
  const rows = await db.getAllAsync<{ id: string; target: string | null }>(
    "SELECT id, json_extract(payload_json, '$.id') AS target FROM outbox WHERE kind = 'delete'",
  );
  const ids = new Set<string>();
  for (const row of rows) {
    ids.add(row.id);
    if (typeof row.target === 'string') ids.add(row.target);
  }
  return ids;
}

/** Revert an item to pending (drain interrupted; no attempt charged). */
export async function markPending(db: SqlDatabase, id: string): Promise<void> {
  await db.runAsync("UPDATE outbox SET status = 'pending' WHERE id = ?", [id]);
}

/** Record a failed attempt: bump `attempts`, store the error, mark failed. */
export async function markFailed(db: SqlDatabase, id: string, error: string): Promise<void> {
  await db.runAsync(
    "UPDATE outbox SET attempts = attempts + 1, last_error = ?, status = 'failed' WHERE id = ?",
    [error, id],
  );
}

/**
 * Record a TRANSIENT failed attempt (a 5xx): bump `attempts` so the backoff
 * spaces out the retries, keep the error for diagnostics, but leave the row
 * `pending` — it is not the hiker's to fix, so it must not read as `failed`
 * (which is what the "did not send" banners look for).
 */
export async function markRetry(db: SqlDatabase, id: string, error: string): Promise<void> {
  await db.runAsync(
    "UPDATE outbox SET attempts = attempts + 1, last_error = ?, status = 'pending' WHERE id = ?",
    [error, id],
  );
}

/** Remove an item once its write is confirmed. */
export async function remove(db: SqlDatabase, id: string): Promise<void> {
  await db.runAsync('DELETE FROM outbox WHERE id = ?', [id]);
}

/**
 * Drop every not-in-flight row of `kind` for one entity key, so a freshly
 * enqueued row supersedes them.
 *
 * This is what keeps a burst of plan edits from becoming a burst of PUTs: a
 * plan write replaces the whole document, so the only row worth sending is the
 * latest, and an older one would merely re-send a state the newer row already
 * contains (and burn a request against the server's daily plan-write budget).
 * Comments are never coalesced this way — each one is its own text.
 *
 * `sending` rows are deliberately spared. They are mid-flight against the API;
 * deleting the row would lose the drain's handle on the response, and the
 * newer row simply drains after it (FIFO by `created_at`).
 *
 * @returns how many rows were dropped.
 */
export async function replacePending(
  db: SqlDatabase,
  kind: OutboxKind,
  key: string,
): Promise<number> {
  const before = await db.getFirstAsync<{ n: number }>(
    "SELECT COUNT(*) AS n FROM outbox WHERE kind = ? AND waypoint_id = ? AND status != 'sending'",
    [kind, key],
  );
  await db.runAsync(
    "DELETE FROM outbox WHERE kind = ? AND waypoint_id = ? AND status != 'sending'",
    [kind, key],
  );
  return before?.n ?? 0;
}

/**
 * Whether any row of `kind` for one entity key is still queued — pending,
 * in flight, or failed: in every case a write this device made has not been
 * acknowledged yet.
 */
export async function hasQueued(db: SqlDatabase, kind: OutboxKind, key: string): Promise<boolean> {
  const row = await db.getFirstAsync<{ n: number }>(
    'SELECT COUNT(*) AS n FROM outbox WHERE kind = ? AND waypoint_id = ?',
    [kind, key],
  );
  return (row?.n ?? 0) > 0;
}

/**
 * Whether a row of `kind` for one entity key is still on its way — pending or
 * in flight. Unlike {@link hasQueued} a `failed` row does not count: it will
 * not be sent again unless the hiker retries it.
 */
export async function hasPending(db: SqlDatabase, kind: OutboxKind, key: string): Promise<boolean> {
  const row = await db.getFirstAsync<{ n: number }>(
    "SELECT COUNT(*) AS n FROM outbox WHERE kind = ? AND waypoint_id = ? AND status IN ('pending', 'sending')",
    [kind, key],
  );
  return (row?.n ?? 0) > 0;
}

/**
 * The local files behind the rows {@link removePhotosFor} is about to drop, so
 * the caller can delete them once its transaction has committed.
 */
export async function queuedPhotoUris(db: SqlDatabase, commentId: string): Promise<string[]> {
  const rows = await db.getAllAsync<{ uri: string | null }>(
    `SELECT json_extract(payload_json, '$.localUri') AS uri FROM outbox
     WHERE kind = 'photo' AND json_extract(payload_json, '$.commentId') = ? AND status != 'sending'`,
    [commentId],
  );
  return rows.map((row) => row.uri).filter((uri): uri is string => typeof uri === 'string');
}

/**
 * Drop the not-in-flight photo uploads queued for one comment.
 *
 * A photo row is keyed by its own id, with the comment it attaches to in the
 * payload, so removing the comment's own outbox row leaves its photos behind:
 * gated forever on a comment that will never confirm (a cancelled local one),
 * or failing against one the server no longer has (a deleted one). `sending`
 * rows are spared for the same reason {@link replacePending} spares them.
 *
 * @returns how many rows were dropped.
 */
export async function removePhotosFor(db: SqlDatabase, commentId: string): Promise<number> {
  const where =
    "kind = 'photo' AND json_extract(payload_json, '$.commentId') = ? AND status != 'sending'";
  const before = await db.getFirstAsync<{ n: number }>(
    `SELECT COUNT(*) AS n FROM outbox WHERE ${where}`,
    [commentId],
  );
  await db.runAsync(`DELETE FROM outbox WHERE ${where}`, [commentId]);
  return before?.n ?? 0;
}

/**
 * The error on the most recent FAILED row of `kind` for one entity key, or
 * null when nothing of that kind is failing.
 *
 * A 4xx leaves the row `failed` with the server's message on it and drains no
 * further, which is otherwise invisible: the local document still looks saved,
 * because it is. This is how a screen can say that the copy on the server is
 * not the one on the phone.
 */
export async function lastFailure(
  db: SqlDatabase,
  kind: OutboxKind,
  key: string,
): Promise<string | null> {
  const row = await db.getFirstAsync<{ last_error: string | null }>(
    `SELECT last_error FROM outbox
     WHERE kind = ? AND waypoint_id = ? AND status = 'failed'
     ORDER BY created_at DESC, id DESC LIMIT 1`,
    [kind, key],
  );
  return row ? (row.last_error ?? null) : null;
}

/** Total queued items (for badges / diagnostics). */
export async function count(db: SqlDatabase): Promise<number> {
  const row = await db.getFirstAsync<{ n: number }>('SELECT COUNT(*) AS n FROM outbox');
  return row?.n ?? 0;
}
