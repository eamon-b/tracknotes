/**
 * Shared hiker waypoints: places a hiker added to a trail and shared with
 * everyone (the missing water source, a shop the guide does not list).
 *
 * The rules a waypoint must meet are `checkUserWaypointInput` in
 * `src/lib/user-waypoints.ts`, which the phone runs first, so the two refuse the
 * same things. Post-moderated like comments: anyone signed in may share, every
 * write is tombstoned rather than deleted so offline phones learn it is gone,
 * an owner or admin can delete, the first report starts the automated review
 * (`content-review.ts`, which hides a clearly bad one at once), and
 * `reportsToHide` distinct reporters hide one whatever it said (counting only
 * accounts a day old, and only reports since an admin restore). Every new or
 * edited share is screened by Llama Guard, which may also start a review.
 * An owner who deleted their own waypoint (made it private) may share it again
 * under the same id; one hidden by an admin or by reports stays gone until an
 * admin restores it.
 *
 *   PUT    /v1/waypoints/:id             create, or the owner's edit (idempotent)
 *   DELETE /v1/waypoints/:id             owner or admin soft delete
 *   POST   /v1/waypoints/:id/report      report (one per reporter)
 *   GET    /v1/trails/:trailId/waypoints public full / delta read
 *   GET    /v1/admin/waypoints           admin listing, reported first
 *   POST   /v1/admin/waypoints/:id/restore admin undo of an admin or report hide, or keep
 */

import { HttpError, json, noContent, readJson } from './http';
import type { Env } from './http';
import { getUser, requireAdmin, requireUser } from './auth';
import { appendSinceFilter, decodeCursor, encodeCursor } from './cursor';
import { RATE_BUCKETS, consumeRateLimit, refundRateLimit } from './rate-limit';
import { REPORTER_MIN_ACCOUNT_AGE_MS } from './community';
import { parseLimit, validateReportDetail, validateReportReason } from './validation';
import { resolveTrail } from './trails';
import { USER_WAYPOINT_LIMITS, checkUserWaypointInput, isUserWaypointId } from '../../../src/lib/user-waypoints';
import { parseAdminReports } from './comments';
import { parseContentReview, reviewFlaggedSql, reviewOnReport, screenOnPost } from './content-review';
import type {
  AdminSharedWaypointsResponse,
  SharedWaypoint,
  SharedWaypointEntry,
  SharedWaypointsResponse,
} from '../../../src/lib/comments-api-types';

/** Rows one read returns; a longer read continues from `nextCursor`. */
const SYNC_PAGE_LIMIT = 2000;
const ADMIN_DEFAULT_LIMIT = 100;
const ADMIN_MAX_LIMIT = 500;

interface SharedWaypointRow {
  id: string;
  trail_id: string;
  user_id: string;
  name: string;
  type: string;
  lat: number;
  lon: number;
  description: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  deleted_by: 'owner' | 'admin' | 'reports' | null;
  restored_at: string | null;
  /** The automated review (`content-review.ts`); an owner's edit resets it. */
  review_status: string | null;
  review_json: string | null;
  review_requested_at: string | null;
}

/** The text the post-time screen reads. */
function screenedText(row: Pick<SharedWaypointRow, 'name' | 'description'>): string {
  return row.description ? `${row.name}\n${row.description}` : row.name;
}

function toSharedWaypoint(row: SharedWaypointRow, displayName: string, viewerId: string | null): SharedWaypoint {
  return {
    id: row.id,
    trailId: row.trail_id,
    name: row.name,
    type: row.type,
    lat: row.lat,
    lon: row.lon,
    description: row.description,
    displayName,
    ...(viewerId !== null ? { mine: row.user_id === viewerId } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function assertWaypointId(id: string): void {
  if (!isUserWaypointId(id)) {
    throw new HttpError(400, 'invalid_id', 'Waypoint id must be hw_ followed by a uuid v4');
  }
}

/**
 * The `updated_at` for a write, taken immediately before the statement that
 * commits it. A stamp taken earlier (before the reads and rate-limit round
 * trips) can predate a concurrent reader's `syncedAt`, and the delta feed would
 * then never return the write.
 */
function writeStamp(): string {
  return new Date().toISOString();
}

function assertMayShare(user: { is_banned: number }): void {
  if (user.is_banned === 1) {
    throw new HttpError(403, 'banned', 'This account may not share waypoints');
  }
}

async function readRow(env: Env, id: string): Promise<SharedWaypointRow | null> {
  return env.DB.prepare(`SELECT * FROM shared_waypoints WHERE id = ?`).bind(id).first<SharedWaypointRow>();
}

// ---------------------------------------------------------------------------
// PUT /v1/waypoints/:id
// ---------------------------------------------------------------------------

export async function putSharedWaypoint(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  id: string
): Promise<Response> {
  assertWaypointId(id);
  const user = await requireUser(request, env, ctx);
  const body = await readJson(request);
  // A curated trail or a live community route (`trails.ts`): a hidden route
  // takes no new or edited shares; the owner can still unshare (DELETE).
  const { id: trailId } = await resolveTrail(env, body.trailId, 'public-write');
  const check = checkUserWaypointInput({
    name: body.name as string,
    type: body.type as string,
    lat: body.lat as number,
    lon: body.lon as number,
    description: body.description as string | null | undefined,
  });
  if (!check.ok) throw new HttpError(400, `invalid_${check.field}`, check.message);
  const value = check.value;
  const nowMs = Date.now();

  const existing = await readRow(env, id);
  if (existing) {
    if (existing.user_id !== user.id) {
      throw new HttpError(409, 'id_conflict', 'This waypoint id belongs to another user');
    }
    if (existing.trail_id !== trailId) {
      throw new HttpError(400, 'invalid_trail', 'A waypoint cannot move to another trail');
    }
    if (existing.deleted_at !== null) {
      // The owner took it down themselves (made it private): sharing it again
      // revives the same row, so the phone's copy keeps its id. Counted as a
      // new share. A waypoint an admin or reports hid stays gone.
      if (existing.deleted_by !== 'owner') {
        throw new HttpError(410, 'waypoint_deleted', 'This waypoint has been deleted');
      }
      assertMayShare(user);
      await consumeRateLimit(
        env,
        RATE_BUCKETS.sharedWaypointCreate,
        user.id,
        nowMs,
        `You can share up to ${RATE_BUCKETS.sharedWaypointCreate.limit} waypoints a day`,
        ctx
      );
      const revived = await env.DB.prepare(
        `UPDATE shared_waypoints
            SET name = ?, type = ?, lat = ?, lon = ?, description = ?,
                updated_at = ?, deleted_at = NULL, deleted_by = NULL,
                review_status = NULL, review_json = NULL, review_requested_at = NULL
          WHERE id = ? AND user_id = ? AND deleted_by = 'owner'
          RETURNING *`
      )
        .bind(value.name, value.type, value.lat, value.lon, value.description, writeStamp(), id, user.id)
        .first<SharedWaypointRow>();
      if (revived) {
        ctx.waitUntil(screenOnPost(env, 'waypoint', id, screenedText(revived)));
        return json(toSharedWaypoint(revived, user.display_name, user.id), 200);
      }
      // Changed under us: answer from what is there now.
      const now = await readRow(env, id);
      if (!now || now.deleted_at !== null) {
        throw new HttpError(410, 'waypoint_deleted', 'This waypoint has been deleted');
      }
      return json(toSharedWaypoint(now, user.display_name, user.id), 200);
    }
    const unchanged =
      existing.name === value.name &&
      existing.type === value.type &&
      existing.lat === value.lat &&
      existing.lon === value.lon &&
      existing.description === value.description;
    // A replayed create, or an edit that changes nothing: answered as stored,
    // stamp untouched, so no phone re-pulls it. Like a comment replay it skips
    // the ban and the rate limit — an outbox retry must always settle.
    if (unchanged) return json(toSharedWaypoint(existing, user.display_name, user.id), 200);

    assertMayShare(user);
    await consumeRateLimit(
      env,
      RATE_BUCKETS.sharedWaypointEdit,
      user.id,
      nowMs,
      `Waypoint edit limit of ${RATE_BUCKETS.sharedWaypointEdit.limit} per day reached`,
      ctx
    );
    const updated = await env.DB.prepare(
      `UPDATE shared_waypoints
          SET name = ?, type = ?, lat = ?, lon = ?, description = ?,
              updated_at = ?, review_status = NULL, review_json = NULL, review_requested_at = NULL
        WHERE id = ? AND user_id = ? AND deleted_at IS NULL
        RETURNING *`
    )
      .bind(value.name, value.type, value.lat, value.lon, value.description, writeStamp(), id, user.id)
      .first<SharedWaypointRow>();
    if (!updated) throw new HttpError(410, 'waypoint_deleted', 'This waypoint has been deleted');
    // An edit is a new post to judge: the old review was of the old text.
    ctx.waitUntil(screenOnPost(env, 'waypoint', id, screenedText(updated)));
    return json(toSharedWaypoint(updated, user.display_name, user.id), 200);
  }

  assertMayShare(user);
  await consumeRateLimit(
    env,
    RATE_BUCKETS.sharedWaypointCreate,
    user.id,
    nowMs,
    `You can share up to ${RATE_BUCKETS.sharedWaypointCreate.limit} waypoints a day`,
    ctx
  );

  const nowIso = writeStamp();
  const inserted = await env.DB.prepare(
    `INSERT INTO shared_waypoints
       (id, trail_id, user_id, name, type, lat, lon, description, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO NOTHING
     RETURNING *`
  )
    .bind(id, trailId, user.id, value.name, value.type, value.lat, value.lon, value.description, nowIso, nowIso)
    .first<SharedWaypointRow>();
  if (!inserted) {
    // Lost a race with a concurrent insert of the same id: re-read and replay.
    const row = await readRow(env, id);
    if (!row) throw new HttpError(500, 'insert_failed', 'Waypoint could not be stored');
    if (row.user_id !== user.id) {
      throw new HttpError(409, 'id_conflict', 'This waypoint id belongs to another user');
    }
    return json(toSharedWaypoint(row, user.display_name, user.id), 200);
  }
  ctx.waitUntil(screenOnPost(env, 'waypoint', id, screenedText(inserted)));
  return json(toSharedWaypoint(inserted, user.display_name, user.id), 201);
}

// ---------------------------------------------------------------------------
// DELETE /v1/waypoints/:id
// ---------------------------------------------------------------------------

export async function deleteSharedWaypoint(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  id: string
): Promise<Response> {
  assertWaypointId(id);
  const user = await requireUser(request, env, ctx);
  const row = await readRow(env, id);
  if (!row) throw new HttpError(404, 'not_found', 'Waypoint not found');

  const isOwner = row.user_id === user.id;
  if (!isOwner && user.is_admin !== 1) {
    throw new HttpError(403, 'forbidden', 'You may only delete your own waypoints');
  }
  const deletedBy = isOwner ? 'owner' : 'admin';
  if (row.deleted_at !== null) {
    // Idempotent: already tombstoned → 204 without touching anything. A hide
    // by reports is provisional (an admin may restore it), so the owner's or
    // an admin's delete makes it theirs: an admin restore then refuses a
    // waypoint its owner unshared, as it does after `deleteComment`.
    if (row.deleted_by !== 'reports') return noContent();
    await env.DB.prepare(
      `UPDATE shared_waypoints SET deleted_by = ?, updated_at = ?
        WHERE id = ? AND deleted_by = 'reports'`
    )
      .bind(deletedBy, writeStamp(), id)
      .run();
    return noContent();
  }

  const now = writeStamp();
  await env.DB.prepare(
    `UPDATE shared_waypoints SET deleted_at = ?, deleted_by = ?, updated_at = ?
      WHERE id = ? AND deleted_at IS NULL`
  )
    .bind(now, deletedBy, now, id)
    .run();
  return noContent();
}

// ---------------------------------------------------------------------------
// POST /v1/waypoints/:id/report
// ---------------------------------------------------------------------------

export async function reportSharedWaypoint(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  id: string
): Promise<Response> {
  assertWaypointId(id);
  // Reporting is a safety action: a banned account may still report.
  const user = await requireUser(request, env, ctx);
  const body = await readJson(request);
  const reason = validateReportReason(body.reason);
  const detail = validateReportDetail(body.detail);

  const row = await readRow(env, id);
  if (!row) throw new HttpError(404, 'not_found', 'Waypoint not found');
  if (row.deleted_at !== null) throw new HttpError(410, 'waypoint_deleted', 'Waypoint has been deleted');
  if (row.user_id === user.id) {
    throw new HttpError(400, 'own_waypoint', 'You cannot report your own waypoint');
  }

  const existing = await env.DB.prepare(`SELECT id FROM shared_waypoint_reports WHERE waypoint_id = ? AND user_id = ?`)
    .bind(id, user.id)
    .first<{ id: string }>();
  if (existing) return json({ reportId: existing.id }, 200);

  const nowMs = Date.now();
  const rateEvent = await consumeRateLimit(
    env,
    RATE_BUCKETS.sharedWaypointReport,
    user.id,
    nowMs,
    `Report limit of ${RATE_BUCKETS.sharedWaypointReport.limit} per day reached`,
    ctx
  );
  const nowIso = new Date(nowMs).toISOString();
  const reportId = crypto.randomUUID();
  const inserted = await env.DB.prepare(
    `INSERT INTO shared_waypoint_reports (id, waypoint_id, user_id, reason, detail, created_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(waypoint_id, user_id) DO NOTHING
     RETURNING id`
  )
    .bind(reportId, id, user.id, reason, detail, nowIso)
    .first<{ id: string }>();
  if (!inserted) {
    // Lost a race with a parallel report from the same account: a repeat is
    // free, so the allowance goes back.
    await refundRateLimit(env, rateEvent);
    const again = await env.DB.prepare(`SELECT id FROM shared_waypoint_reports WHERE waypoint_id = ? AND user_id = ?`)
      .bind(id, user.id)
      .first<{ id: string }>();
    return json({ reportId: again?.id ?? reportId }, 200);
  }

  // Enough distinct reporters hide it. One statement, so two reports landing
  // together cannot both miss the threshold. Registering is free, so only
  // accounts that were a day old when they reported count (as for community
  // routes), and only reports since an admin last restored it: the admin has
  // already weighed the earlier ones.
  const hideStamp = writeStamp();
  await env.DB.prepare(
    `UPDATE shared_waypoints SET deleted_at = ?, deleted_by = 'reports', updated_at = ?
      WHERE id = ? AND deleted_at IS NULL
        AND (SELECT COUNT(*) FROM shared_waypoint_reports r
               JOIN users u ON u.id = r.user_id
              WHERE r.waypoint_id = shared_waypoints.id
                AND (shared_waypoints.restored_at IS NULL OR r.created_at > shared_waypoints.restored_at)
                AND (julianday(r.created_at) - julianday(u.created_at)) * 86400000.0 >= ?) >= ?`
  )
    .bind(hideStamp, hideStamp, id, REPORTER_MIN_ACCOUNT_AGE_MS, USER_WAYPOINT_LIMITS.reportsToHide)
    .run();
  // The first qualifying report asks the automated review, which hides a
  // clearly bad waypoint without waiting for more reporters.
  ctx.waitUntil(reviewOnReport(env, 'waypoint', id));

  return json({ reportId: inserted.id }, 201);
}

// ---------------------------------------------------------------------------
// GET /v1/trails/:trailId/waypoints?since=
// ---------------------------------------------------------------------------

export async function getTrailSharedWaypoints(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  trailIdRaw: string
): Promise<Response> {
  const { id: trailId, feedOpen } = await resolveTrail(env, trailIdRaw, 'read');
  // Optional: a signed-in reader learns which waypoints are their own (after a
  // reinstall, say). Never required — the read is public.
  const viewer = await getUser(request, env, ctx);
  const url = new URL(request.url);
  const since = url.searchParams.get('since');
  const cursor = decodeCursor(url.searchParams.get('cursor'));
  const syncedAt = new Date().toISOString();
  // A route removed over `REMOVED_ROUTE_FEED_DAYS` ago serves nothing (#386).
  if (!feedOpen) {
    const closed: SharedWaypointsResponse = { waypoints: [], nextCursor: null, syncedAt };
    return json(closed, 200, { 'Cache-Control': 'no-store' });
  }

  const conditions = ['w.trail_id = ?'];
  const binds: unknown[] = [trailId];
  if (since) {
    appendSinceFilter(conditions, binds, 'w.updated_at', since);
  } else {
    conditions.push('w.deleted_at IS NULL');
  }
  if (cursor) {
    // Ascending keyset on (updated_at, id): rows sharing one stamp (an
    // account deletion tombstones all of its waypoints at once) still page.
    conditions.push('(w.updated_at > ? OR (w.updated_at = ? AND w.id > ?))');
    binds.push(cursor.sortValue, cursor.sortValue, cursor.id);
  }

  const { results } = await env.DB.prepare(
    `SELECT w.*, u.display_name AS display_name
       FROM shared_waypoints w JOIN users u ON u.id = w.user_id
      WHERE ${conditions.join(' AND ')}
      ORDER BY w.updated_at ASC, w.id ASC
      LIMIT ?`
  )
    .bind(...binds, SYNC_PAGE_LIMIT + 1)
    .all<SharedWaypointRow & { display_name: string }>();

  // A longer read than one page continues from the cursor with the same
  // `since`; the client keeps the first page's `syncedAt` as its mark.
  let nextCursor: string | null = null;
  if (results.length > SYNC_PAGE_LIMIT) {
    results.length = SYNC_PAGE_LIMIT;
    const last = results[results.length - 1];
    nextCursor = encodeCursor(last.updated_at, last.id);
  }

  const waypoints: SharedWaypointEntry[] = results.map((row) =>
    row.deleted_at !== null
      ? { id: row.id, deleted: true as const, updatedAt: row.updated_at }
      : toSharedWaypoint(row, row.display_name, viewer?.id ?? null)
  );
  const payload: SharedWaypointsResponse = { waypoints, nextCursor, syncedAt };
  return json(payload, 200, { 'Cache-Control': 'no-store' });
}

// ---------------------------------------------------------------------------
// GET /v1/admin/waypoints
// ---------------------------------------------------------------------------

export async function adminListSharedWaypoints(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  await requireAdmin(request, env, ctx);
  const url = new URL(request.url);
  const limit = parseLimit(url.searchParams.get('limit'), ADMIN_DEFAULT_LIMIT, ADMIN_MAX_LIMIT);
  // The order needs every row's report count, so the counts come from one
  // grouped pass over the reports' index rather than a probe per row; the
  // reports themselves are gathered only for the page, after the LIMIT. The
  // outer query repeats the order, which a subquery's does not carry.
  const order = (a: string, count: string) =>
    `(${a}.deleted_by IS 'reports') DESC, ${reviewFlaggedSql(a)} DESC, ${count} DESC, ${a}.created_at DESC, ${a}.id DESC`;
  const { results } = await env.DB.prepare(
    `SELECT p.*,
            (SELECT json_group_array(json_object(
                      'id', r.id, 'reporterUserId', r.user_id,
                      'reporterDisplayName', ru.display_name, 'reason', r.reason,
                      'detail', r.detail, 'createdAt', r.created_at))
               FROM shared_waypoint_reports r JOIN users ru ON ru.id = r.user_id
              WHERE r.waypoint_id = p.id) AS reports_json
       FROM (SELECT w.*, u.display_name AS display_name, u.is_banned AS user_banned,
                    u.is_admin AS user_admin, u.deleted_at AS user_deleted_at,
                    COALESCE(rc.n, 0) AS report_count
               FROM shared_waypoints w JOIN users u ON u.id = w.user_id
               LEFT JOIN (SELECT waypoint_id, COUNT(*) AS n FROM shared_waypoint_reports GROUP BY waypoint_id) rc
                 ON rc.waypoint_id = w.id
              ORDER BY ${order('w', 'report_count')}
              LIMIT ?) p
      ORDER BY ${order('p', 'p.report_count')}`
  )
    .bind(limit)
    .all<
      SharedWaypointRow & {
        display_name: string;
        user_banned: number;
        user_admin: number;
        user_deleted_at: string | null;
        report_count: number;
        reports_json: string | null;
      }
    >();
  const payload: AdminSharedWaypointsResponse = {
    waypoints: results.map((row) => ({
      ...toSharedWaypoint(row, row.display_name, null),
      userId: row.user_id,
      userBanned: row.user_banned === 1,
      userAdmin: row.user_admin === 1,
      userDeleted: row.user_deleted_at !== null,
      deletedAt: row.deleted_at,
      deletedBy: row.deleted_by,
      restoredAt: row.restored_at,
      reportCount: row.report_count,
      reports: parseAdminReports(row.reports_json),
      review: parseContentReview(row.review_json),
    })),
  };
  return json(payload);
}

// ---------------------------------------------------------------------------
// POST /v1/admin/waypoints/:id/restore
// ---------------------------------------------------------------------------

/**
 * Undo an admin or report hide. Reports filed before the restore no longer
 * count towards hiding it again, and the automated review never claims it
 * again. On a live waypoint it is the admin's "Keep": it sets `restored_at`
 * the same way and leaves `updated_at` alone. A waypoint its owner deleted is
 * theirs to share again, not an admin's to publish, so it is refused.
 */
export async function adminRestoreSharedWaypoint(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  id: string
): Promise<Response> {
  assertWaypointId(id);
  await requireAdmin(request, env, ctx);
  const row = await readRow(env, id);
  if (!row) throw new HttpError(404, 'not_found', 'Waypoint not found');
  if (row.deleted_at === null) {
    await env.DB.prepare(`UPDATE shared_waypoints SET restored_at = ? WHERE id = ? AND deleted_at IS NULL`)
      .bind(writeStamp(), id)
      .run();
    return noContent();
  }
  if (row.deleted_by === 'owner') {
    throw new HttpError(409, 'owner_deleted', 'Its owner deleted this waypoint');
  }
  const now = writeStamp();
  await env.DB.prepare(
    `UPDATE shared_waypoints
        SET deleted_at = NULL, deleted_by = NULL, restored_at = ?, updated_at = ?
      WHERE id = ? AND deleted_by IN ('admin', 'reports')`
  )
    .bind(now, now, id)
    .run();
  return noContent();
}
