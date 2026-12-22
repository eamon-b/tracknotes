/**
 * Day-planner plans: any number of named live documents per (user, trail), up
 * to `PLAN_LIMITS.plansPerTrailMax` (#400; one per trail before migration 0016).
 *
 * Unlike comments, plans are private — every read is scoped to the
 * authenticated user, and the only public surface is a share link the owner
 * mints explicitly. The sync channel is deliberately the same shape as the
 * comment one (`since` + keyset cursor + tombstones + `syncedAt`) so the
 * mobile drain and the web client can reuse their existing machinery.
 */

import { HttpError, json, noContent, readJson } from './http';
import type { Env } from './http';
import { requireUser } from './auth';
import type { AuthUser } from './auth';
import { appendSinceFilter, decodeCursor, encodeCursor, writeStamp } from './cursor';
import { RATE_BUCKETS, consumeRateLimit } from './rate-limit';
import {
  PLAN_TRAIL_REFUSAL,
  assertClientPlanId,
  keepFieldsNewerThanClient,
  parseLimit,
  readPlanSchema,
  serialisePlanDocument,
  validatePlanDocument,
} from './validation';
import { resolveTrail } from './trails';
import { PLAN_LIMITS, type PlanDocument } from '../../../src/lib/plan-types';
import type {
  PlanSyncEntry,
  PlanSyncEntryUnion,
  PlansSyncResponse,
  SharePlanResponse,
  SharedPlanResponse,
} from '../../../src/lib/comments-api-types';

const PLANS_DEFAULT_LIMIT = 100;
const PLANS_MAX_LIMIT = 500;

/** Bytes of randomness behind a share id: 16 → 22 url-safe base64 chars. */
const SHARE_ID_BYTES = 16;

/** A row as stored in the `plans` table. */
export interface PlanRow {
  id: string;
  user_id: string;
  trail_id: string;
  document_json: string;
  share_id: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

function parseDocument(row: PlanRow): PlanDocument {
  return JSON.parse(row.document_json) as PlanDocument;
}

function toPlanSyncEntry(row: PlanRow): PlanSyncEntry {
  return {
    id: row.id,
    trailId: row.trail_id,
    document: parseDocument(row),
    shareId: row.share_id,
    updatedAt: row.updated_at,
  };
}

/** A 22-char url-safe id with no padding (128 bits). */
function generateShareId(): string {
  const bytes = new Uint8Array(SHARE_ID_BYTES);
  crypto.getRandomValues(bytes);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function shareUrl(env: Env, shareId: string): string {
  const base = (env.SITE_BASE ?? '').replace(/\/+$/, '');
  return `${base}/shared-plan.html?s=${shareId}`;
}

/**
 * A banned account is read-only, exactly as it is for comments: it may still
 * pull its plans down to the devices it already has, but it may not write one
 * or put a new one in front of the public. Revoking a share is deliberately
 * still allowed — taking something down is never the abuse we banned for.
 */
function assertNotBanned(user: AuthUser): void {
  if (user.is_banned === 1) {
    throw new HttpError(403, 'banned', 'This account may not change plans');
  }
}

/**
 * The 409 for "this trail already has a plan on this account", with the id the
 * client should adopt. Only a database that still has the one-plan-per-trail
 * index (migration 0016 not yet applied: it is a hand-applied drop) answers
 * this now; it is the answer the old worker gave, so every client already
 * knows it.
 */
function planExistsResponse(existingId: string): Response {
  return json(
    {
      error: {
        code: 'plan_exists',
        message: 'This trail already has a plan on this account',
      },
      existingId,
    },
    409
  );
}

/**
 * True for a D1 failure that is the unique index refusing a duplicate. D1
 * surfaces it as a message rather than a code, hence the string match — kept
 * narrow, so anything else still surfaces as the 500 it is.
 */
export function isUniqueConstraintError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /UNIQUE constraint failed/i.test(message);
}

/** Load a plan the caller owns, or 404 — a plan of someone else's is not theirs to see. */
async function requireOwnPlan(env: Env, id: string, userId: string): Promise<PlanRow> {
  const row = await env.DB.prepare(`SELECT * FROM plans WHERE id = ?`).bind(id).first<PlanRow>();
  if (!row || row.user_id !== userId) {
    throw new HttpError(404, 'not_found', 'Plan not found');
  }
  return row;
}

// ---------------------------------------------------------------------------
// GET /v1/plans — this user's plans (full snapshot or delta)
// ---------------------------------------------------------------------------

export async function listPlans(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const user = await requireUser(request, env, ctx);
  const url = new URL(request.url);
  const limit = parseLimit(url.searchParams.get('limit'), PLANS_DEFAULT_LIMIT, PLANS_MAX_LIMIT);
  const cursor = decodeCursor(url.searchParams.get('cursor'));
  const since = url.searchParams.get('since');
  const syncedAt = new Date().toISOString();

  const conditions = ['user_id = ?'];
  const binds: unknown[] = [user.id];

  if (since) {
    // Delta mode: everything touched since `since`, tombstones included.
    appendSinceFilter(conditions, binds, 'updated_at', since);
  } else {
    // Snapshot mode: only live rows.
    conditions.push('deleted_at IS NULL');
  }

  if (cursor) {
    conditions.push('(updated_at > ? OR (updated_at = ? AND id > ?))');
    binds.push(cursor.sortValue, cursor.sortValue, cursor.id);
  }

  const { results } = await env.DB.prepare(
    `SELECT * FROM plans
      WHERE ${conditions.join(' AND ')}
      ORDER BY updated_at ASC, id ASC
      LIMIT ?`
  )
    .bind(...binds, limit + 1)
    .all<PlanRow>();

  let nextCursor: string | null = null;
  const page = results;
  if (page.length > limit) {
    page.length = limit;
    const last = page[page.length - 1];
    nextCursor = encodeCursor(last.updated_at, last.id);
  }

  const plans: PlanSyncEntryUnion[] = page.map((row) =>
    row.deleted_at !== null
      ? { id: row.id, trailId: row.trail_id, deleted: true as const, updatedAt: row.updated_at }
      : toPlanSyncEntry(row)
  );

  const payload: PlansSyncResponse = { plans, nextCursor, syncedAt };
  return json(payload);
}

// ---------------------------------------------------------------------------
// PUT /v1/plans/:id — full replace (create or overwrite)
// ---------------------------------------------------------------------------

export async function putPlan(request: Request, env: Env, ctx: ExecutionContext, id: string): Promise<Response> {
  assertClientPlanId(id);
  const user = await requireUser(request, env, ctx);
  assertNotBanned(user);

  const body = await readJson(request);
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const planSchema = readPlanSchema(body);
  const sent = validatePlanDocument(body, id, now);
  // The form check above lets a `c_` id through; it must also be a route the
  // server has. Any status: a plan is private, and a hiker keeps planning on
  // a route that was taken down (`trails.ts`).
  await resolveTrail(env, sent.trailId, 'private-write', PLAN_TRAIL_REFUSAL);

  const existing = await env.DB.prepare(`SELECT * FROM plans WHERE id = ?`).bind(id).first<PlanRow>();
  if (existing && existing.user_id !== user.id) {
    throw new HttpError(409, 'id_conflict', 'This plan id belongs to another user');
  }

  // A client older than a field leaves it out of the whole document it saves;
  // keep what a newer client stored rather than erasing it (#283). Only from
  // the live plan on the same trail: an undelete or a trail change is a plan
  // rebuilt from scratch, which inherits nothing.
  const stored =
    existing && existing.deleted_at === null && existing.trail_id === sent.trailId
      ? parseDocument(existing)
      : undefined;
  const document = keepFieldsNewerThanClient(sent, stored, planSchema);
  // Refuses an oversized plan before the write budget is spent on it.
  serialisePlanDocument(document);

  // Several named plans per trail (#400), but not without end. A write that
  // keeps a plan live on its trail never counts against it — only one that
  // makes a new live plan there (a create, an undelete, a trail change). The
  // count is a read, so parallel creates can pass it together and overshoot by
  // a few; it is a ceiling on clutter, not a security boundary, and the daily
  // write budget below bounds the rest.
  const staysLive = existing !== null && existing.deleted_at === null && existing.trail_id === document.trailId;
  if (!staysLive) {
    const live = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM plans
        WHERE user_id = ? AND trail_id = ? AND deleted_at IS NULL AND id != ?`
    )
      .bind(user.id, document.trailId, id)
      .first<{ n: number }>();
    if ((live?.n ?? 0) >= PLAN_LIMITS.plansPerTrailMax) {
      throw new HttpError(
        409,
        'plan_limit',
        `This account already has ${PLAN_LIMITS.plansPerTrailMax} plans for this trail; delete one first`
      );
    }
  }

  // Spent before the write, not recorded after it: a count read here and a
  // row written after the UPDATE would let parallel PUTs all pass the check.
  // A write that then fails still costs its unit, which is the safe way round.
  await consumeRateLimit(
    env,
    RATE_BUCKETS.planPut,
    user.id,
    nowMs,
    `Plan write limit of ${RATE_BUCKETS.planPut.limit} per day reached`,
    ctx
  );

  // A unique-index violation with a live sibling plan for the trail can only
  // come from the one-plan-per-trail index, still in place until migration
  // 0016 is applied by hand: answer it as the worker before #400 did, so an
  // undeployed migration is a refusal every client handles, never a 500.
  const planExistsOrRethrow = async (err: unknown): Promise<Response> => {
    if (!isUniqueConstraintError(err)) throw err;
    const winner = await env.DB.prepare(
      `SELECT id FROM plans
        WHERE user_id = ? AND trail_id = ? AND deleted_at IS NULL AND id != ?`
    )
      .bind(user.id, document.trailId, id)
      .first<{ id: string }>();
    // No live sibling means some other uniqueness was violated (the id
    // itself, say): not ours to relabel.
    if (!winner) throw err;
    return planExistsResponse(winner.id);
  };

  // Stamped again now, not at `now`: a device that synced during the round
  // trips since would never be sent this version. The row and the document
  // carry the same stamp, as clients compare the one with the other.
  const stamp = writeStamp();
  const documentJson = serialisePlanDocument({ ...document, updatedAt: stamp });

  let row: PlanRow | null;
  if (existing) {
    // Full replace — including an undelete, so a plan the user removed on one
    // device and rebuilt on another lands on the same id.
    // Reviving a deleted plan, or moving one to another trail, meets the old
    // index if it is still there: same answer as below.
    try {
      row = await env.DB.prepare(
        `UPDATE plans
            SET trail_id = ?, document_json = ?, updated_at = ?, deleted_at = NULL
          WHERE id = ?
        RETURNING *`
      )
        .bind(document.trailId, documentJson, stamp, id)
        .first<PlanRow>();
    } catch (err) {
      return await planExistsOrRethrow(err);
    }
  } else {
    // A second plan for the trail is an ordinary create now; only a database
    // still carrying the old unique index refuses it, as `plan_exists`.
    try {
      row = await env.DB.prepare(
        `INSERT INTO plans (id, user_id, trail_id, document_json, share_id, created_at, updated_at, deleted_at)
         VALUES (?, ?, ?, ?, NULL, ?, ?, NULL)
         RETURNING *`
      )
        .bind(id, user.id, document.trailId, documentJson, stamp, stamp)
        .first<PlanRow>();
    } catch (err) {
      return await planExistsOrRethrow(err);
    }
  }

  if (!row) {
    throw new HttpError(500, 'write_failed', 'Plan could not be stored');
  }

  return json(toPlanSyncEntry(row), existing ? 200 : 201);
}

// ---------------------------------------------------------------------------
// DELETE /v1/plans/:id — soft delete (tombstone)
// ---------------------------------------------------------------------------

export async function deletePlan(request: Request, env: Env, ctx: ExecutionContext, id: string): Promise<Response> {
  const user = await requireUser(request, env, ctx);
  assertNotBanned(user);
  const row = await requireOwnPlan(env, id, user.id);

  // Idempotent: already tombstoned → 204 without re-stamping it.
  if (row.deleted_at !== null) {
    return noContent();
  }

  // The share id goes with it: a PUT may undelete this row (that is how a plan
  // rebuilt on another device lands on the same id), and the link the owner
  // deleted must not come back to life with it.
  const now = new Date().toISOString();
  await env.DB.prepare(`UPDATE plans SET deleted_at = ?, updated_at = ?, share_id = NULL WHERE id = ?`)
    .bind(now, now, id)
    .run();

  return noContent();
}

// ---------------------------------------------------------------------------
// POST/DELETE /v1/plans/:id/share — mint or revoke the public read link
// ---------------------------------------------------------------------------

/**
 * Both share routes bump `updated_at` and rewrite the document's own
 * `updatedAt` to match, so the row and the document never disagree and the
 * owner's other devices learn the share state on their next delta pull.
 */
function stampDocument(row: PlanRow, updatedAt: string): string {
  const document = parseDocument(row);
  document.updatedAt = updatedAt;
  return JSON.stringify(document);
}

export async function sharePlan(request: Request, env: Env, ctx: ExecutionContext, id: string): Promise<Response> {
  const user = await requireUser(request, env, ctx);
  assertNotBanned(user);

  // Mint by compare-and-swap. Two parallel POSTs both read `share_id IS NULL`;
  // a blind UPDATE let the second overwrite the first's id, so the link the
  // first caller had already handed out was dead on arrival. The UPDATE only
  // lands while the row is still unshared *and* unchanged since this round
  // read it (the stamped document is built from that read, so a PUT in
  // between must not be overwritten by the older copy); a loser re-reads and
  // replays whatever id won, exactly as a retried POST would.
  for (let attempt = 0; attempt < 3; attempt++) {
    const row = await requireOwnPlan(env, id, user.id);
    if (row.deleted_at !== null) {
      throw new HttpError(404, 'not_found', 'Plan not found');
    }

    // Idempotent: a plan that is already shared replays its id and URL.
    if (row.share_id !== null) {
      const payload: SharePlanResponse = {
        shareId: row.share_id,
        url: shareUrl(env, row.share_id),
      };
      return json(payload);
    }

    const shareId = generateShareId();
    const now = new Date().toISOString();
    const minted = await env.DB.prepare(
      `UPDATE plans SET share_id = ?, document_json = ?, updated_at = ?
        WHERE id = ? AND share_id IS NULL AND deleted_at IS NULL AND updated_at = ?`
    )
      .bind(shareId, stampDocument(row, now), now, id, row.updated_at)
      .run();
    if ((minted.meta.changes ?? 0) === 1) {
      const payload: SharePlanResponse = { shareId, url: shareUrl(env, shareId) };
      return json(payload);
    }
  }

  throw new HttpError(409, 'share_conflict', 'The plan changed while sharing; try again');
}

export async function unsharePlan(request: Request, env: Env, ctx: ExecutionContext, id: string): Promise<Response> {
  const user = await requireUser(request, env, ctx);

  // Compare-and-swap, as in `sharePlan`: the stamped document is built from
  // this round's read, so the UPDATE only lands while the row is unchanged
  // since then. A blind UPDATE overwrote a PUT that committed in between with
  // the older copy, losing that edit on every device.
  for (let attempt = 0; attempt < 3; attempt++) {
    const row = await requireOwnPlan(env, id, user.id);

    // Idempotent: nothing shared → 204.
    if (row.share_id === null) {
      return noContent();
    }

    const now = new Date().toISOString();
    const cleared = await env.DB.prepare(
      `UPDATE plans SET share_id = NULL, document_json = ?, updated_at = ?
        WHERE id = ? AND share_id IS NOT NULL AND updated_at = ?`
    )
      .bind(stampDocument(row, now), now, id, row.updated_at)
      .run();
    if ((cleared.meta.changes ?? 0) === 1) {
      return noContent();
    }
  }

  throw new HttpError(409, 'share_conflict', 'The plan changed while unsharing; try again');
}

// ---------------------------------------------------------------------------
// GET /v1/shared/plans/:shareId — public, read-only
// ---------------------------------------------------------------------------

export async function getSharedPlan(env: Env, shareId: string): Promise<Response> {
  const row = await env.DB.prepare(
    `SELECT p.*, u.display_name AS display_name
       FROM plans p JOIN users u ON u.id = p.user_id
      WHERE p.share_id = ? AND p.deleted_at IS NULL`
  )
    .bind(shareId)
    .first<PlanRow & { display_name: string }>();

  // A revoked, deleted or never-minted share id is indistinguishable: 404.
  if (!row) {
    throw new HttpError(404, 'not_found', 'No such shared plan');
  }

  const payload: SharedPlanResponse = {
    document: parseDocument(row),
    trailId: row.trail_id,
    ownerDisplayName: row.display_name,
  };
  return json(payload, 200, { 'Cache-Control': 'no-store' });
}
