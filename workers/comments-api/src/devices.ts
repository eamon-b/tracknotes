/**
 * Device identity endpoints: register a device, read/update the current user.
 */

import { HttpError, json, noContent, readJson } from './http';
import type { Env } from './http';
import { generateToken, requirePrimaryUser, requireUser, sha256Hex } from './auth';
import type { UserRow } from './auth';
import { writeStamp } from './cursor';
import { deleteCommentPhotos } from './photos';
import { deattributeStatement, deattributeStoredRoutes } from './community';
import { RATE_BUCKETS, consumeRateLimit, ipRateKey } from './rate-limit';
import { validateDisplayName } from './validation';
import type { MeResponse, RegisterDeviceResponse } from '../../../src/lib/comments-api-types';

/**
 * POST /v1/devices — mint a new anonymous user + token.
 *
 * Unauthenticated by nature, so it is capped per address
 * (`RATE_BUCKETS.deviceRegister`: 20 an hour per IPv4 address or IPv6 /64).
 * Every account carries its own daily comment, photo and plan allowances, so an
 * uncapped mint would make those per-user limits meaningless. The body is
 * validated first: a malformed request is a client bug, not a registration.
 */
export async function registerDevice(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const body = await readJson(request);
  const displayName = validateDisplayName(body.displayName);

  await consumeRateLimit(
    env,
    RATE_BUCKETS.deviceRegister,
    ipRateKey(request.headers.get('CF-Connecting-IP')),
    Date.now(),
    'Too many devices registered from this network; try again later',
    ctx
  );

  const token = generateToken();
  const tokenHash = await sha256Hex(token);
  const userId = crypto.randomUUID();
  const now = new Date().toISOString();

  // `users.token_hash` is written for one more release (rollback safety); the
  // authenticating lookup is the `device_tokens` row.
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO users (id, display_name, token_hash, is_admin, is_banned, created_at, last_seen_at)
       VALUES (?, ?, ?, 0, 0, ?, ?)`
    ).bind(userId, displayName, tokenHash, now, now),
    env.DB.prepare(
      `INSERT INTO device_tokens (token_hash, user_id, kind, label, created_at, last_seen_at, expires_at, revoked_at)
       VALUES (?, ?, 'primary', NULL, ?, ?, NULL, NULL)`
    ).bind(tokenHash, userId, now, now),
  ]);

  const payload: RegisterDeviceResponse = { userId, token, displayName };
  return json(payload, 201);
}

function meResponse(user: UserRow): MeResponse {
  return {
    userId: user.id,
    displayName: user.display_name,
    isAdmin: user.is_admin === 1,
  };
}

/** GET /v1/me — return the authenticated user's public identity. */
export async function getMe(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const user = await requireUser(request, env, ctx);
  return json(meResponse(user));
}

/** PATCH /v1/me — update the authenticated user's display name. */
export async function updateMe(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const user = await requireUser(request, env, ctx);
  // The display name is printed on every comment the account ever left, so a
  // banned account renaming itself is still putting new text in front of the
  // public — the same write the ban refuses for comments and plans.
  if (user.is_banned === 1) {
    throw new HttpError(403, 'banned', 'This account may not change its display name');
  }
  const body = await readJson(request);
  const displayName = validateDisplayName(body.displayName);

  if (displayName === user.display_name) return json(meResponse(user));

  // Phones and other clients keep a copy of the name with each comment, and a
  // delta sync only re-sends a row whose `updated_at` moved: without the touch
  // the old name stayed on every phone that already had the comment. A comment
  // under review is left alone, since the review's write is conditional on the
  // stamp it read, and a rename must not be a way to void one. Shared waypoints
  // are not touched: the app dates a place by `updated_at` ("Reported by Jo ·
  // 12 Oct"), and a rename must not make old information look fresh.
  await env.DB.batch([
    env.DB.prepare(`UPDATE users SET display_name = ? WHERE id = ?`).bind(displayName, user.id),
    env.DB.prepare(
      `UPDATE comments SET updated_at = ?
        WHERE user_id = ? AND deleted_at IS NULL AND (review_status IS NULL OR review_status != 'pending')`
    ).bind(writeStamp(), user.id),
  ]);

  return json(meResponse({ ...user, display_name: displayName }));
}

/** Display name shown for comments left by a deleted account (they're tombstoned). */
const DELETED_DISPLAY_NAME = 'Deleted user';

/**
 * DELETE /v1/me — delete the authenticated device account (Apple UGC requirement).
 *
 * The user row is scrubbed rather than removed: the feed and sync queries inner-join
 * `users`, so a hard delete would silently drop the tombstones that tell offline
 * clients the comments are gone. Instead every live comment is soft-deleted (so the
 * tombstones flow through delta sync), the row is anonymised, and `token_hash` is
 * replaced with the hash of a fresh token nobody ever sees — the account stays
 * unique but is permanently unauthenticatable.
 *
 * Reports the user filed are deliberately kept: they are a moderation record and
 * only reference the now-scrubbed row. Their free text (`detail`/`note`) is
 * cleared; the reason stays.
 *
 * Community routes stay up: they were released as CC0, so deleting the account
 * does not take them down, but they are de-attributed — `submitted_by_name` is
 * cleared here and the stored trail JSON is rewritten without the name off the
 * response path. `user_id` keeps pointing at the scrubbed row, so the
 * moderation record (and an admin's ability to remove them) is intact.
 *
 * Plans and shared waypoints are soft-deleted the same way comments are (their
 * tombstones flow through `GET /v1/plans` and `GET /v1/trails/:id/waypoints`).
 * The content of all three is blanked, not just hidden: comment text, water
 * status and observed time, the plan document and its share link, a
 * waypoint's name, note and position. Every device token — the phone's and any linked
 * browser's — is revoked, so no second device outlives the account. Only the
 * phone may ask: a linked browser is a window onto the account, not the account.
 */
export async function deleteMe(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const user = await requirePrimaryUser(request, env, ctx);

  // Snapshot which comments have photos before the update clears the column.
  const { results: withPhotos } = await env.DB.prepare(
    `SELECT id FROM comments WHERE user_id = ? AND photo_urls_json IS NOT NULL`
  )
    .bind(user.id)
    .all<{ id: string }>();

  const now = new Date().toISOString();
  const deadTokenHash = await sha256Hex(generateToken());

  await env.DB.batch([
    // Every row the account wrote is blanked, including ones already deleted
    // (by its owner, an admin or reports): a tombstone keeps only its id,
    // where it was filed and when (the automated review keeps its verdict
    // but drops its summary, which paraphrases the text). A row already
    // deleted keeps its stamps, so it is not sent to phones as a second
    // tombstone. (SQLite evaluates every SET expression against the row as
    // it was.)
    env.DB.prepare(
      `UPDATE comments
          SET text = '', water_status = NULL, observed_at = NULL,
              photo_urls_json = NULL, photo_hashes_json = NULL,
              review_json = json_remove(review_json, '$.summary'),
              deleted_by = CASE WHEN deleted_at IS NULL OR deleted_by = 'reports' THEN 'owner' ELSE deleted_by END,
              updated_at = CASE WHEN deleted_at IS NULL THEN ? ELSE updated_at END,
              deleted_at = COALESCE(deleted_at, ?)
        WHERE user_id = ?`
    ).bind(now, now, user.id),
    env.DB.prepare(
      `UPDATE plans
          SET document_json = '{}', share_id = NULL,
              updated_at = CASE WHEN deleted_at IS NULL THEN ? ELSE updated_at END,
              deleted_at = COALESCE(deleted_at, ?)
        WHERE user_id = ?`
    ).bind(now, now, user.id),
    // Shared waypoints go the way of comments: tombstoned, so phones drop them.
    // One an admin or reports hid becomes the owner's delete too, so a
    // restore (which refuses an owner's delete) cannot republish it blank.
    env.DB.prepare(
      `UPDATE shared_waypoints
          SET name = '', description = '', lat = 0, lon = 0, deleted_by = 'owner',
              review_json = json_remove(review_json, '$.summary'),
              updated_at = CASE WHEN deleted_at IS NULL THEN ? ELSE updated_at END,
              deleted_at = COALESCE(deleted_at, ?)
        WHERE user_id = ?`
    ).bind(now, now, user.id),
    // Reports it filed stay as a moderation record, without its free text.
    env.DB.prepare(`UPDATE comment_reports SET detail = NULL WHERE user_id = ?`).bind(user.id),
    env.DB.prepare(`UPDATE shared_waypoint_reports SET detail = NULL WHERE user_id = ?`).bind(user.id),
    env.DB.prepare(`UPDATE community_route_reports SET note = NULL WHERE user_id = ?`).bind(user.id),
    env.DB.prepare(`UPDATE device_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL`).bind(
      now,
      user.id
    ),
    env.DB.prepare(`UPDATE link_codes SET used_at = ? WHERE user_id = ? AND used_at IS NULL`).bind(now, user.id),
    env.DB.prepare(
      `UPDATE users
          SET display_name = ?, token_hash = ?, is_admin = 0, is_banned = 1, deleted_at = ?
        WHERE id = ?`
    ).bind(DELETED_DISPLAY_NAME, deadTokenHash, now, user.id),
    deattributeStatement(env, user.id),
  ]);

  ctx.waitUntil(deattributeStoredRoutes(env, user.id));

  // Best-effort R2 cleanup off the response path, as with single-comment deletes.
  if (withPhotos.length > 0) {
    ctx.waitUntil(Promise.all(withPhotos.map((row) => deleteCommentPhotos(env, row.id))).then(() => undefined));
  }

  return noContent();
}
