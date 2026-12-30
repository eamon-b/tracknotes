/**
 * Offline-first comment sync.
 *
 * Two engines, both dependency-injected so they run against the in-memory test
 * DB with fixture fetches:
 *
 *   pullTrail(trailId)  — GET the trail-wide bulk/delta feed since the stored
 *                         high-water mark, upsert live rows, apply tombstones,
 *                         then persist the server's `syncedAt` as the next
 *                         `since`. First sync (no cursor) is a full snapshot.
 *                         It also pulls curated waypoint descriptions on their
 *                         own high-water mark (`sync_state.meta_synced_at`) —
 *                         independently, so a failure there never fails the
 *                         comment pull — and, the same way, the trail's shared
 *                         hiker waypoints (`sync_state.waypoints_synced_at`).
 *
 *   pullPlans()         — GET this user's day plans since
 *                         `sync_state.__plans__.plans_synced_at`, apply them
 *                         last-writer-wins, apply tombstones, persist the new
 *                         mark. User-scoped rather than trail-scoped, and
 *                         authenticated: a device with no identity has no plans
 *                         to ask for.
 *
 *   drainOutbox()       — walk the FIFO outbox, PUT/DELETE/POST each item against
 *                         the idempotent write endpoints. On 2xx flip the mirrored
 *                         comment to `source='server'` and drop the outbox row.
 *                         A network error STOPS the drain (retry later); a 401
 *                         PAUSES the whole queue and raises the identity store's
 *                         `authError` (the next drain asks the server about the
 *                         token and re-registers once if it is really dead); a 4xx
 *                         validation error — or a local failure that would recur
 *                         on every attempt (a photo whose file is gone, a payload
 *                         that does not parse) — marks the single item failed but
 *                         keeps it (and the optimistic comment) visible; a 5xx
 *                         charges the item an attempt and leaves it pending for
 *                         its backoff. Only the network and a 401 stop the drain:
 *                         one bad item never holds back the ones behind it.
 *                         A `report` item is settled by a 2xx (201 first report,
 *                         200 idempotent repeat) and equally by a 404/410 —
 *                         a comment that no longer exists needs no moderation.
 *                         A `plan` item is a full-document PUT whose answer
 *                         re-stamps the local copy with the server clock, with
 *                         one id adoption on 409 `plan_exists`; a `plan-delete`
 *                         is settled by a 204 and equally by a 404.
 *                         The shared hiker waypoint kinds mirror them: a
 *                         `waypoint` PUT (a 410 means reports or an admin hid
 *                         it, and the local copy is kept as a private one), a `waypoint-delete` settled
 *                         by 204 or 404, and a `waypoint-report` settled like a
 *                         comment report.
 *
 * Retry backoff is `min(2^attempts * 30s, 1h)` measured from the item's
 * `created_at`; attempts start at 0 (send immediately), and each 4xx, 5xx or
 * local failure bumps them.
 */

import type {
  PhotoContentType,
  PlanSyncEntry,
  PutCommentRequest,
  PutSharedWaypointRequest,
  ReportSharedWaypointRequest,
  ReportReason,
  WaterStatus,
} from '@lib/comments-api-types';
import {
  isPlanTombstone,
  isSharedWaypointTombstone,
  isSyncTombstone,
} from '@lib/comments-api-types';
import { isPlanDocument } from '@lib/plan-editor';
import { isUserWaypointId } from '@lib/user-waypoints';
import type { PlanDocument } from '@lib/plan-types';
import { getDatabase } from '../db/database';
import type { SqlDatabase } from '../db/sql-database';
import * as commentsRepo from '../db/comments-repo';
import type { CommentSource } from '../db/comments-repo';
import * as outboxRepo from '../db/outbox-repo';
import * as plansRepo from '../db/plans-repo';
import * as waypointMetaRepo from '../db/waypoint-meta-repo';
import * as userWaypointsRepo from '../db/user-waypoints-repo';
import { withTransaction } from '../db/transaction';
import { ApiError, NetworkError, getBaseUrl, type FetchLike } from '../api/client';
import * as commentsApi from '../api/comments';
import * as plansApi from '../api/plans';
import * as waypointsApi from '../api/waypoints';
import { getSession, verifySession, type Session } from '../api/auth';
import { usePlansStore } from '../state/plans-store';
import { useIdentityStore } from '../state/identity-store';
import { uuidv4 } from '../api/uuid';
import { isServerKnown } from '../services/server-trails';
import type { SelectedPhoto } from '../features/comments/photo-upload';
import {
  discardPhoto as discardKeptPhoto,
  keepPhoto as keepPickedPhoto,
  keptPhotoUri,
} from '../features/comments/photo-files';
import { parseReportPayload, validateReport } from '../features/comments/report-comment';
import { emitSyncChange } from './sync-events';

/** Payload persisted for a `kind='photo'` outbox row. */
export interface PhotoOutboxPayload {
  /** The comment this photo attaches to; the upload is gated on its confirm. */
  commentId: string;
  /** Local URI the upload reads bytes from. */
  localUri: string;
  contentType: PhotoContentType;
}

/** Read raw bytes from a local (`file://` / `content://`) URI for upload. */
export type ReadBytes = (uri: string) => Promise<Uint8Array>;

/**
 * Default byte reader: RN's `fetch` resolves local file/content URIs, and
 * `arrayBuffer()` gives us the raw bytes to POST. Injectable so tests avoid the
 * filesystem entirely.
 */
async function defaultReadBytes(uri: string): Promise<Uint8Array> {
  const res = await fetch(keptPhotoUri(uri));
  const buf = await res.arrayBuffer();
  return new Uint8Array(buf);
}

const BACKOFF_BASE_MS = 30_000;
const BACKOFF_MAX_MS = 60 * 60 * 1000;

/** Retry delay for an item that has failed `attempts` times. */
export function backoffMs(attempts: number): number {
  if (attempts <= 0) return 0;
  return Math.min(2 ** attempts * BACKOFF_BASE_MS, BACKOFF_MAX_MS);
}

/** Whether an outbox item is eligible to send at `nowMs` (backoff elapsed). */
export function isDrainable(item: { createdAt: string; attempts: number }, nowMs: number): boolean {
  const created = Date.parse(item.createdAt);
  const base = Number.isNaN(created) ? 0 : created;
  return nowMs >= base + backoffMs(item.attempts);
}

export interface SyncDeps {
  db?: SqlDatabase;
  baseUrl?: string;
  fetchImpl?: FetchLike;
  now?: () => number;
  getSessionFn?: () => Promise<Session | null>;
  /** Manual retry: ignore the backoff window and attempt every queued item. */
  force?: boolean;
  /** Test seam for reading photo bytes from a local URI. */
  readBytes?: ReadBytes;
  /** Test seams for the queued photo's own copy (default: `features/comments/photo-files`). */
  keepPhoto?: (uri: string) => Promise<string>;
  discardPhoto?: (uri: string) => void;
  /**
   * Nudge the in-memory plan cache for a trail whose plan the pull changed.
   * Defaults to re-reading it from SQLite through `state/plans-store`; tests
   * inject a spy so the pull never reaches the real (native) database.
   */
  refreshPlan?: (trailId: string) => void;
  /** Test seam for the auth-error state and re-registration (defaults to `state/identity-store`). */
  auth?: AuthHooks;
}

/**
 * What the sync layer needs from the device identity when the server answers
 * 401: somewhere to say so (the UI reads `selectAuthError` from
 * `state/identity-store`), and a way to mint a fresh identity.
 */
export interface AuthHooks {
  hasAuthError: () => boolean;
  setAuthError: (value: boolean) => void;
  /**
   * Whether the server still answers to `session`'s token: true when it does,
   * false when the server says it does not know it (a 401). Rejects when
   * there was no answer to learn from (the network, a 5xx).
   */
  verify: (session: Session) => Promise<boolean>;
  /**
   * Register this device again under `displayName`, resolving the new session.
   * Rejects when registration fails.
   */
  reregister: (displayName: string) => Promise<Session>;
}

const identityAuthHooks: AuthHooks = {
  hasAuthError: () => useIdentityStore.getState().authError,
  setAuthError: (value) => useIdentityStore.getState().setAuthError(value),
  verify: (session) => verifySession(session),
  // `register` clears `authError` itself once the new session is stored.
  reregister: (displayName) => useIdentityStore.getState().register(displayName),
};

function resolveAuth(deps: SyncDeps): AuthHooks {
  return deps.auth ?? identityAuthHooks;
}

/**
 * How far this auth-error episode has got with its one re-registration:
 * `unspent` (not tried, or tried without an answer), `refused` (the server
 * turned the registration down — tried again only on a manual retry), or
 * `replaced` (a new identity was minted; if the server refuses that one too,
 * nothing more is tried, or every drain would mint another). Reset whenever a
 * drain starts with no auth error standing (the recovery worked, or the hiker
 * re-registered by hand), so a later 401 gets its own try.
 */
let authRecovery: 'unspent' | 'refused' | 'replaced' = 'unspent';

/**
 * Recover from a standing 401, at most one new identity per episode.
 *
 * Re-registering is not free: the new identity owns none of the comments or
 * plans the old one made (`isMine` goes false on every one of them, and the
 * plans stay with the orphaned user), and there is no way back. So the token
 * is first asked about directly (`verify`): a 401 that does not reproduce —
 * a server misconfiguration, a bad deploy — clears the pause and keeps the
 * identity. Only a token the server confirms it no longer knows is replaced,
 * because a dead token cannot be renewed, only replaced (`api/auth`), and the
 * alternative is a queue paused for good.
 *
 * Returns the session to drain with, or null when the queue must stay paused.
 * No answer (the network, a 5xx, a 429 on the register limit) spends nothing:
 * the next drain asks again. A refused registration is retried only by a
 * manual retry (`force`), so a paused queue always has a way out that is not
 * reinstalling the app.
 */
async function recoverFromAuthError(
  session: Session,
  auth: AuthHooks,
  force = false,
): Promise<Session | null> {
  if (!auth.hasAuthError()) {
    authRecovery = 'unspent';
    return session;
  }
  if (authRecovery === 'replaced') return null;
  if (authRecovery === 'refused' && !force) return null;
  let alive: boolean;
  try {
    alive = await auth.verify(session);
  } catch {
    return null;
  }
  if (alive) {
    // The 401 was the server's moment, not the token's: carry on as before.
    authRecovery = 'unspent';
    auth.setAuthError(false);
    return session;
  }
  try {
    const renewed = await auth.reregister(session.displayName);
    authRecovery = 'replaced';
    auth.setAuthError(false);
    return renewed;
  } catch (e) {
    if (!isRetryableFailure(e)) authRecovery = 'refused';
    return null;
  }
}

/** A failure that says nothing about the request itself: ask again later. */
function isRetryableFailure(e: unknown): boolean {
  if (e instanceof NetworkError) return true;
  return e instanceof ApiError && (e.status === 429 || e.status >= 500);
}

/** Test seam: forget the module's single-flight and auth-recovery state. */
export function resetSyncStateForTests(): void {
  authRecovery = 'unspent';
  activeDrain = null;
  pendingDrainDeps = null;
  activePlansPull = null;
  pendingPlansDeps = null;
}

async function resolveDb(deps: SyncDeps): Promise<SqlDatabase> {
  return deps.db ?? (await getDatabase());
}

/**
 * The outbox choke point: every user-authored write (comment, its photo, and a
 * moderation report) is minted by `submitComment` / `submitReport`, so guarding
 * those two is enough to make a `u_` trail id unrepresentable in the queue —
 * a `delete` row can only follow a comment that got in, and the drain is
 * therefore id-clean by construction.
 *
 * This is defence in depth: the UI never offers a composer on an imported
 * guide. Reaching it means a bug, so it throws rather than silently dropping
 * the user's note.
 */
function assertServerTrail(trailId: string): void {
  if (!isServerKnown(trailId)) {
    throw new Error(
      `Refusing to queue a server write for "${trailId}": imported trails have no server side.`,
    );
  }
}

// ---------------------------------------------------------------------------
// sync_state high-water mark
// ---------------------------------------------------------------------------

async function readSince(db: SqlDatabase, trailId: string): Promise<string | undefined> {
  const row = await db.getFirstAsync<{ last_synced_at: string | null }>(
    'SELECT last_synced_at FROM sync_state WHERE trail_id = ?',
    [trailId],
  );
  return row?.last_synced_at ?? undefined;
}

async function writeSince(db: SqlDatabase, trailId: string, syncedAt: string): Promise<void> {
  await db.runAsync(
    `INSERT INTO sync_state (trail_id, last_synced_at) VALUES (?, ?)
     ON CONFLICT(trail_id) DO UPDATE SET last_synced_at = excluded.last_synced_at`,
    [trailId, syncedAt],
  );
}

/**
 * `sync_state.trail_id` of the row carrying the plans high-water mark.
 *
 * Plans are user-scoped, not trail-scoped: one `GET /v1/plans` brings every
 * trail's plan at once, so there is no trail to key the mark to. The sentinel
 * keeps the established one-column-per-channel shape (`last_synced_at`,
 * `meta_synced_at`, `plans_synced_at`) instead of adding a table for a single
 * timestamp. `__plans__` can never collide with a trail id — bundled ids are
 * slugs and imported ones are `u_<hash>`.
 */
export const PLANS_SYNC_KEY = '__plans__';

async function readPlansSince(db: SqlDatabase): Promise<string | undefined> {
  const row = await db.getFirstAsync<{ plans_synced_at: string | null }>(
    'SELECT plans_synced_at FROM sync_state WHERE trail_id = ?',
    [PLANS_SYNC_KEY],
  );
  return row?.plans_synced_at ?? undefined;
}

async function writePlansSince(db: SqlDatabase, syncedAt: string): Promise<void> {
  await db.runAsync(
    `INSERT INTO sync_state (trail_id, plans_synced_at) VALUES (?, ?)
     ON CONFLICT(trail_id) DO UPDATE SET plans_synced_at = excluded.plans_synced_at`,
    [PLANS_SYNC_KEY, syncedAt],
  );
}

/**
 * Normalise a live plan entry into the document to store.
 *
 * The row's own columns win over whatever the document body says: the server
 * stamps `updated_at` on the row and mirrors it into the document, and a
 * document that disagrees (an old build, a hand-edited share payload) would
 * otherwise poison the last-writer-wins comparison for good.
 */
function entryDocument(entry: PlanSyncEntry): PlanDocument | null {
  const doc = {
    ...entry.document,
    id: entry.id,
    trailId: entry.trailId,
    updatedAt: entry.updatedAt,
  };
  return isPlanDocument(doc) ? doc : null;
}

function refreshPlanCache(trailId: string, deps: SyncDeps): void {
  if (deps.refreshPlan) {
    deps.refreshPlan(trailId);
    return;
  }
  // A mounted Plan screen (or a map drawing stop rings) is reading the cached
  // document, not SQLite; without this the pull lands silently and shows up
  // only on the next remount.
  void usePlansStore
    .getState()
    .hydrate(trailId)
    .catch(() => undefined);
}

// ---------------------------------------------------------------------------
// pullTrailMeta — curated waypoint descriptions
// ---------------------------------------------------------------------------

/**
 * Pull the curated waypoint descriptions for a trail (delta since the stored
 * `meta_synced_at`) and mirror them locally. Cleared rows — empty descriptions —
 * are stored as-is; the repo hides them from readers.
 *
 * Returns the waypoint ids the pull touched. Throws on transport/API failure:
 * the caller decides how loudly to fail (`pullTrail` swallows it so a broken
 * description endpoint never breaks comment sync).
 */
async function pullTrailMeta(
  db: SqlDatabase,
  trailId: string,
  ctx: commentsApi.ApiContext,
): Promise<string[]> {
  const since = await waypointMetaRepo.readMetaSyncedAt(db, trailId);
  const result = await commentsApi.getTrailDescriptions(ctx, { trailId, since });
  const rows = result.descriptions ?? [];
  await waypointMetaRepo.upsertDescriptions(db, trailId, rows);
  await waypointMetaRepo.writeMetaSyncedAt(db, trailId, result.syncedAt);
  return rows.map((row) => row.waypointId).filter((id): id is string => !!id);
}

/** Payload of a `kind='waypoint'` outbox row. */
export interface WaypointOutboxPayload {
  id: string;
  request: PutSharedWaypointRequest;
}

/** Payload of a `kind='waypoint-report'` outbox row. */
export interface WaypointReportOutboxPayload extends ReportSharedWaypointRequest {
  id: string;
}

/**
 * Pull the trail's shared hiker waypoints (delta since `waypoints_synced_at`)
 * and mirror them locally. A waypoint this device has a write or delete still
 * queued for is skipped: the queued write is the newer word on it.
 *
 * Sends the token when there is one, so the server can say which waypoints are
 * this account's own. Returns how many rows it applied; throws on failure, which
 * `pullTrail` swallows like the descriptions channel.
 */
async function pullTrailWaypoints(
  db: SqlDatabase,
  trailId: string,
  ctx: commentsApi.ApiContext,
): Promise<number> {
  const since = await userWaypointsRepo.readSyncedAt(db, trailId);
  const result = await waypointsApi.listTrailSharedWaypoints(ctx, { trailId, since });
  if (result.waypoints.length === 0) {
    await userWaypointsRepo.writeSyncedAt(db, trailId, result.syncedAt);
    return 0;
  }
  // One read of what is queued, and one transaction for the rows: a first pull
  // of a busy trail is thousands of entries.
  return withTransaction(db, async (tx) => {
    const queued = new Set(
      (
        await tx.getAllAsync<{ waypoint_id: string }>(
          "SELECT DISTINCT waypoint_id FROM outbox WHERE kind IN ('waypoint', 'waypoint-delete') AND waypoint_id IS NOT NULL",
        )
      ).map((row) => row.waypoint_id),
    );
    let applied = 0;
    for (const entry of result.waypoints) {
      if (queued.has(entry.id)) continue;
      if (isSharedWaypointTombstone(entry)) {
        await userWaypointsRepo.applyTombstone(tx, entry.id);
      } else if (entry.trailId === trailId) {
        await userWaypointsRepo.applyServer(tx, entry);
      } else {
        continue;
      }
      applied += 1;
    }
    await userWaypointsRepo.writeSyncedAt(tx, trailId, result.syncedAt);
    return applied;
  });
}

// ---------------------------------------------------------------------------
// pullTrail
// ---------------------------------------------------------------------------

export type PullOutcome =
  | 'unconfigured'
  | 'pulled'
  | 'offline'
  | 'error'
  /** The trail is user-imported: it has no server side, so nothing was pulled. */
  | 'not-server-trail'
  /** Plans only: they are private, so with no device identity there is nothing to pull. */
  | 'no-identity'
  /** Plans only: the server refused the token (`authError` is raised for the UI). */
  | 'unauthorized';

export interface PullResult {
  outcome: PullOutcome;
  applied: number;
  syncedAt: string | null;
}

/**
 * Pull the trail-wide delta (or full snapshot) and apply it locally.
 *
 * The server-boundary gate comes before everything, including the base-URL
 * read: an imported trail must not produce a request under any configuration.
 */
export async function pullTrail(trailId: string, deps: SyncDeps = {}): Promise<PullResult> {
  if (!isServerKnown(trailId)) {
    return { outcome: 'not-server-trail', applied: 0, syncedAt: null };
  }

  const baseUrl = deps.baseUrl ?? getBaseUrl();
  if (!baseUrl) return { outcome: 'unconfigured', applied: 0, syncedAt: null };

  const db = await resolveDb(deps);
  const ctx: commentsApi.ApiContext = { baseUrl, fetchImpl: deps.fetchImpl };
  const since = await readSince(db, trailId);
  // The token is optional on these public reads: it only has the server mark
  // this account's own rows (`mine`), so a restored or reinstalled comment of
  // ours keeps its Delete. A bad token still reads, as anonymous.
  const session = await (deps.getSessionFn ?? getSession)().catch(() => null);

  let result: commentsApi.TrailCommentsResult;
  try {
    result = await commentsApi.listTrailComments(
      { ...ctx, token: session?.token },
      { trailId, since },
    );
  } catch (e) {
    if (e instanceof NetworkError) return { outcome: 'offline', applied: 0, syncedAt: null };
    return { outcome: 'error', applied: 0, syncedAt: null };
  }

  // One transaction for the rows and the high-water mark: a first pull of a
  // busy trail is thousands of entries (one commit each was the cost), and the
  // mark must never land without the rows it covers.
  const changedWaypoints = new Set<string>();
  const droppedPhotos: string[] = [];
  const applied = await withTransaction(db, async (tx) => {
    // A comment of ours with a delete still queued stays deleted: the server
    // keeps answering it as live until that delete drains, and re-inserting it
    // would undo the hiker's delete on screen (shared waypoints do the same).
    const queuedDeletes = await outboxRepo.queuedCommentDeletes(tx);
    let count = 0;
    for (const entry of result.entries) {
      if (isSyncTombstone(entry)) {
        await commentsRepo.applyTombstone(tx, entry.id);
        // Its queued photos can never attach now; left behind they are re-gated
        // on every drain, never sent and never failed.
        droppedPhotos.push(...(await outboxRepo.queuedPhotoUris(tx, entry.id)));
        await outboxRepo.removePhotosFor(tx, entry.id);
      } else if (queuedDeletes.has(entry.id)) {
        continue;
      } else {
        await commentsRepo.upsertServerComment(tx, {
          id: entry.id,
          trailId,
          waypointId: entry.waypointId,
          displayName: entry.displayName,
          text: entry.text,
          waterStatus: entry.waterStatus,
          observedAt: entry.observedAt,
          createdAt: entry.createdAt,
          photoUrls: entry.photoUrls,
          mineAuthorId: entry.mine === true ? session?.userId : undefined,
        });
        if (entry.waypointId) changedWaypoints.add(entry.waypointId);
      }
      count += 1;
    }
    await writeSince(tx, trailId, result.syncedAt);
    return count;
  });
  // Only once the transaction holds: a rolled-back pull still needs the files.
  droppedPhotos.forEach((uri) => (deps.discardPhoto ?? discardKeptPhoto)(uri));

  // Descriptions ride the same trigger but are a SEPARATE channel: a failure
  // here (offline mid-pull, endpoint not deployed yet) must not turn a
  // successful comment pull into an error, so it is swallowed and simply
  // retried on the next pull.
  let metaApplied = 0;
  try {
    const metaWaypoints = await pullTrailMeta(db, trailId, ctx);
    metaApplied = metaWaypoints.length;
    for (const id of metaWaypoints) changedWaypoints.add(id);
  } catch {
    // Keep the comment pull's outcome; the meta high-water mark is unchanged.
  }

  // Shared hiker waypoints: a third channel on the same trigger, swallowed the
  // same way. The token is optional (it only marks this account's own).
  let waypointsApplied = 0;
  try {
    waypointsApplied = await pullTrailWaypoints(db, trailId, {
      ...ctx,
      token: session?.token,
    });
  } catch {
    // Retried on the next pull; the high-water mark is unchanged.
  }

  // Nudge any mounted feed for this trail to re-read the freshly-applied rows.
  if (applied > 0 || metaApplied > 0 || waypointsApplied > 0) {
    emitSyncChange({
      trailId,
      waypointIds: [...changedWaypoints],
      ...(waypointsApplied > 0 ? { userWaypoints: true } : {}),
    });
  }
  return { outcome: 'pulled', applied, syncedAt: result.syncedAt };
}

// ---------------------------------------------------------------------------
// pullPlans
// ---------------------------------------------------------------------------

/**
 * Pull this user's day plans (delta since `sync_state.__plans__.plans_synced_at`)
 * and mirror them locally.
 *
 * Unlike the comment pull this is USER-scoped, not trail-scoped: one request
 * brings every trail's plan, which is why it is called once per sync rather
 * than once per open guide, and why a device with no identity simply has
 * nothing to ask for (`no-identity`, not an error).
 *
 * Conflicts are last-writer-wins on `updatedAt`, decided by `plansRepo`: a
 * local edit still queued in the outbox carries this device's clock and keeps
 * winning until its PUT lands and the server's stamp comes back. A tombstone
 * entry deletes locally the same way. A plan with a write still queued here is
 * not overwritten at all — see the loop below.
 *
 * Single-flight like {@link drainOutbox}: foregrounding fires both the AppState
 * and the reconnect edge, and registering pulls too, so overlapping calls are
 * common. A call made while one is running gets that run's result, after one
 * follow-up pull (with the latest caller's deps) — the running one may have
 * started before whatever prompted the new call (a registration, say).
 */
export function pullPlans(deps: SyncDeps = {}): Promise<PullResult> {
  if (activePlansPull) {
    pendingPlansDeps = deps;
    return activePlansPull;
  }
  const run = async (): Promise<PullResult> => {
    try {
      let result = await pullPlansNow(deps);
      while (pendingPlansDeps) {
        const next = pendingPlansDeps;
        pendingPlansDeps = null;
        result = await pullPlansNow(next);
      }
      return result;
    } finally {
      // Cleared synchronously with the loop's last check, so a caller arriving
      // after it starts a fresh pull rather than joining one that has finished.
      activePlansPull = null;
    }
  };
  activePlansPull = run();
  return activePlansPull;
}

let activePlansPull: Promise<PullResult> | null = null;
let pendingPlansDeps: SyncDeps | null = null;

/** Whether a plan write of either kind is still queued for `planId`. */
async function hasQueuedPlanWrite(db: SqlDatabase, planId: string): Promise<boolean> {
  return (
    (await outboxRepo.hasQueued(db, 'plan', planId)) ||
    (await outboxRepo.hasQueued(db, 'plan-delete', planId))
  );
}

async function pullPlansNow(deps: SyncDeps): Promise<PullResult> {
  const baseUrl = deps.baseUrl ?? getBaseUrl();
  if (!baseUrl) return { outcome: 'unconfigured', applied: 0, syncedAt: null };

  const session = await (deps.getSessionFn ?? getSession)();
  if (!session) return { outcome: 'no-identity', applied: 0, syncedAt: null };

  const db = await resolveDb(deps);
  const ctx: plansApi.ApiContext = {
    baseUrl,
    fetchImpl: deps.fetchImpl,
    token: session.token,
  };
  const since = await readPlansSince(db);

  let result: plansApi.PlansResult;
  try {
    result = await plansApi.listPlans(ctx, { since });
  } catch (e) {
    if (e instanceof NetworkError) return { outcome: 'offline', applied: 0, syncedAt: null };
    if (e instanceof ApiError && e.status === 401) {
      // Same dead token the drain would hit: say so, and let the next drain
      // re-register (`recoverFromAuthError`).
      resolveAuth(deps).setAuthError(true);
      return { outcome: 'unauthorized', applied: 0, syncedAt: null };
    }
    return { outcome: 'error', applied: 0, syncedAt: null };
  }

  let applied = 0;
  const changedTrails = new Set<string>();
  for (const entry of result.entries) {
    // A write this device has queued but the server has not acknowledged wins
    // outright, whichever way round the two are: an edit or a delete here, a
    // live copy or a tombstone from the server. Last-writer-wins alone is not
    // enough: the queued write is stamped by this device's clock, and one
    // running behind can stamp it OLDER than the server copy it was made after
    // — the pull would then throw away a write that has not even been sent,
    // and the write would go on to undo the pull server-side (a queued PUT
    // undeletes; a queued DELETE removes what the pull just restored, or is
    // itself dropped by the first edit of the resurrected plan). Once the
    // write lands the server's own stamp comes back (`applyServerPlan`) and
    // the comparison is fair again.
    if (await hasQueuedPlanWrite(db, entry.id)) continue;
    if (isPlanTombstone(entry)) {
      // Last-writer-wins applies to a delete too: a tombstone older than the
      // local copy leaves it alone.
      if (await plansRepo.tombstoneFromServer(db, entry.id, entry.updatedAt)) {
        changedTrails.add(entry.trailId);
      }
      applied += 1;
      continue;
    }
    const doc = entryDocument(entry);
    if (!doc) {
      // A document this build cannot read is not worth storing: `plansRepo`
      // would reject it on the way back out and report the plan as absent.
      console.warn(`pullPlans: plan ${entry.id} is not a valid PlanDocument — skipped`);
      continue;
    }
    const stored = await plansRepo.upsertServer(db, doc);
    if (stored) changedTrails.add(doc.trailId);
    applied += 1;
  }

  await writePlansSince(db, result.syncedAt);

  for (const trailId of changedTrails) {
    refreshPlanCache(trailId, deps);
    emitSyncChange({ trailId });
  }

  return { outcome: 'pulled', applied, syncedAt: result.syncedAt };
}

// ---------------------------------------------------------------------------
// drainOutbox
// ---------------------------------------------------------------------------

export type DrainOutcome =
  | 'idle'
  | 'drained'
  /** The drain stopped on a transport failure: nothing more can be sent until the network returns. */
  | 'offline'
  /**
   * The drain went through the queue, but the server failed (5xx) at least one
   * item; those wait out their backoff as pending. Everything else was sent.
   */
  | 'server-error'
  | 'unauthorized'
  | 'unconfigured'
  | 'no-identity';

export interface DrainResult {
  outcome: DrainOutcome;
  sent: number;
  failed: number;
}

// Drains must not overlap: listPending includes stale 'sending' rows (crash
// recovery), so two concurrent drains would both pick up an in-flight photo
// row and double-upload it (photo POSTs append; only comment PUTs are
// idempotent). Concurrent callers coalesce onto the active drain, and one
// follow-up drain runs afterwards so work enqueued mid-drain isn't stranded
// until the next external trigger.
let activeDrain: Promise<DrainResult> | null = null;
/**
 * The options the follow-up drain will run with, or null when none is queued.
 * Every caller that joins a running drain merges into it, so the follow-up
 * honours the strongest request made while waiting: a manual retry (`force`)
 * that joins an automatic drain must still ignore the backoff.
 */
let pendingDrainDeps: SyncDeps | null = null;

function mergeDrainDeps(queued: SyncDeps | null, next: SyncDeps): SyncDeps {
  return { ...next, force: !!(queued?.force || next.force) };
}

/** Drain the outbox FIFO against the API. See module docs for semantics. */
export function drainOutbox(deps: SyncDeps = {}): Promise<DrainResult> {
  if (activeDrain) {
    pendingDrainDeps = mergeDrainDeps(pendingDrainDeps, deps);
    return activeDrain;
  }
  const run = async (): Promise<DrainResult> => {
    try {
      let result = await drainOutboxNow(deps);
      while (pendingDrainDeps) {
        const next = pendingDrainDeps;
        pendingDrainDeps = null;
        result = await drainOutboxNow(next);
      }
      return result;
    } finally {
      // Synchronously with the loop's last check — not in a `.finally()` a
      // microtask later. In that gap a new caller saw a drain still "active",
      // queued a follow-up nobody would run, and was handed a result from
      // before its own write was enqueued.
      activeDrain = null;
    }
  };
  activeDrain = run();
  return activeDrain;
}

/**
 * The comment a `delete` row deletes: its payload's `id`, which is the row's
 * own id except for a delete queued while the comment's create was in flight
 * (see `deleteOwnComment`).
 */
function deleteTarget(item: outboxRepo.OutboxItem): string {
  try {
    const { id } = JSON.parse(item.payloadJson) as { id?: unknown };
    if (typeof id === 'string' && id) return id;
  } catch {
    // An unreadable payload falls back to the row id, as before payloads mattered.
  }
  return item.id;
}

/** A queued photo's payload when the comment it is for is gone from this phone, else null. */
async function orphanedPhoto(
  db: SqlDatabase,
  item: outboxRepo.OutboxItem,
): Promise<PhotoOutboxPayload | null> {
  try {
    const payload = JSON.parse(item.payloadJson) as PhotoOutboxPayload;
    return (await commentsRepo.getById(db, payload.commentId)) ? null : payload;
  } catch {
    // An unreadable payload is settled as that item's failure, by the send.
    return null;
  }
}

async function drainOutboxNow(deps: SyncDeps = {}): Promise<DrainResult> {
  const baseUrl = deps.baseUrl ?? getBaseUrl();
  if (!baseUrl) return { outcome: 'unconfigured', sent: 0, failed: 0 };

  const db = await resolveDb(deps);
  const nowMs = (deps.now ?? Date.now)();
  const stored = await (deps.getSessionFn ?? getSession)();
  if (!stored) return { outcome: 'no-identity', sent: 0, failed: 0 };
  const auth = resolveAuth(deps);
  const session = await recoverFromAuthError(stored, auth, deps.force);
  if (!session) return { outcome: 'unauthorized', sent: 0, failed: 0 };

  const ctx: commentsApi.ApiContext = {
    baseUrl,
    fetchImpl: deps.fetchImpl,
    token: session.token,
  };
  const readBytes = deps.readBytes ?? defaultReadBytes;

  // Photos go last. One is megabytes to everything else's hundred bytes, and an
  // upload that outlasts its timeout stops the drain like any lost connection:
  // in queue order, a photo too big for the signal held back every comment,
  // report and plan queued after it, on every drain. (Sort is stable, so each
  // half keeps its FIFO order; a photo waits for its comment either way.)
  const items = (await outboxRepo.listPending(db)).sort(
    (a, b) => Number(a.kind === 'photo') - Number(b.kind === 'photo'),
  );
  let sent = 0;
  let failed = 0;
  /** Items the server failed (5xx) this drain, left pending for their backoff. */
  let retrying = 0;

  // Track what changed so a single event fires on the way out (whether the
  // drain finished cleanly or bailed early), nudging any mounted feed to re-read.
  const changedWaypoints = new Set<string>();
  let changedTrail: string | undefined;
  /** Every trail whose hiker waypoints a drained item changed. */
  const userWaypointTrails = new Set<string>();
  const noteChange = (item: {
    kind: outboxRepo.OutboxKind;
    trailId: string | null;
    waypointId: string | null;
  }) => {
    // A plan row's entity key is a plan id, not a waypoint — announcing it as
    // one would have every mounted comment feed re-query for nothing.
    const isPlan = item.kind === 'plan' || item.kind === 'plan-delete';
    if (item.waypointId && !isPlan) changedWaypoints.add(item.waypointId);
    if (item.trailId) changedTrail = item.trailId;
    if ((item.kind === 'waypoint' || item.kind === 'waypoint-delete') && item.trailId) {
      userWaypointTrails.add(item.trailId);
    }
  };
  const finish = (outcome: DrainOutcome): DrainResult => {
    // Failures announce themselves too: the row that failed is what a screen
    // reads to say a write has not landed (`outboxRepo.lastFailure`), and it is
    // the only change a drain that sent nothing made.
    if (sent > 0 || failed > 0) {
      emitSyncChange({
        trailId: changedTrail,
        waypointIds: [...changedWaypoints],
        ...(changedTrail && userWaypointTrails.has(changedTrail) ? { userWaypoints: true } : {}),
      });
      // The event names one trail; any other trail whose hiker waypoints moved
      // gets its own, or its open guide would keep the stale list.
      for (const trailId of userWaypointTrails) {
        if (trailId !== changedTrail) emitSyncChange({ trailId, userWaypoints: true });
      }
    }
    return { outcome, sent, failed };
  };

  /**
   * Settle an item whose send threw, without stopping the drain — the network
   * and a 401 are the only failures that do (they would fail every item alike),
   * and the caller handles those first.
   */
  const settleFailure = async (item: outboxRepo.OutboxItem, e: unknown): Promise<void> => {
    if (e instanceof ApiError && e.status >= 400 && e.status < 500 && e.status !== 429) {
      await outboxRepo.markFailed(db, item.id, `${e.code}: ${e.message}`);
      failed += 1;
    } else if (e instanceof ApiError) {
      // 429: the allowance is spent, which says nothing about this item — a
      // hiker back in signal with more queued than the allowance must not have
      // the rest parked as failed. Asked again later, like a 5xx.
      // 5xx (or an unreadable 2xx): the server's problem, and likely a passing
      // one. Charged an attempt so the backoff spaces the retries, but left
      // pending — and the drain moves on, so a server that keeps failing one
      // item does not hold back every write queued after it.
      await outboxRepo.markRetry(db, item.id, `${e.code}: ${e.message}`);
      retrying += 1;
    } else {
      // Not the network, not the server: this item cannot be sent from here —
      // a photo whose cached file was purged, a payload that does not parse.
      // It would fail the same way on every attempt, so it is marked failed
      // (with the reason, for the "did not send" banners) instead of going
      // back to pending and stopping the drain, which wedged the whole queue.
      const message = e instanceof Error ? e.message : String(e);
      await outboxRepo.markFailed(db, item.id, `local_error: ${message}`);
      failed += 1;
    }
  };

  // Items gated in a pass: photos on a not-yet-confirmed comment, and comments
  // on a hiker waypoint whose share is still on its way. Later passes re-check
  // them until one sends nothing new, so a waypoint+comment+photo composed
  // together lands in ONE drain, deterministically — regardless of outbox
  // ordering or clock ticks.
  const processItems = async (
    list: typeof items,
    gated: typeof items,
  ): Promise<DrainResult | null> => {
    for (const item of list) {
      // Its comment was deleted while it was uploading, and the upload failed:
      // it can never attach. Before the skips below, or a refused one would
      // stay, and its copy of the photo with it.
      const orphan = item.kind === 'photo' ? await orphanedPhoto(db, item) : null;
      if (orphan) {
        await outboxRepo.remove(db, item.id);
        (deps.discardPhoto ?? discardKeptPhoto)(orphan.localUri);
        continue;
      }
      if (!deps.force && !isDrainable(item, nowMs)) continue;
      // A failed row (a 4xx, or something that cannot be sent from here) is not
      // sent again unless the hiker retries it: the backoff is measured from
      // `createdAt`, so without this every drain re-sent it once it was an hour old.
      if (!deps.force && item.status === 'failed') continue;

      /** The uploaded photo's local copy, removed once its row is settled. */
      let uploadedUri: string | null = null;
      try {
        // A photo can only be attached once its comment exists server-side. Gate
        // the upload on the comment row being `source='server'` (the PUT
        // confirmed); until then leave the photo row pending — do NOT mark it
        // sending or charge an attempt. The second pass picks up photos whose
        // comment confirmed during this drain; this check is the correctness
        // guarantee, not the ordering. (Inside the try: a payload that does not
        // parse is this item's failure, not the drain's.)
        if (item.kind === 'photo') {
          const { commentId } = JSON.parse(item.payloadJson) as PhotoOutboxPayload;
          const comment = await commentsRepo.getById(db, commentId);
          if (!comment || comment.source !== 'server') {
            gated.push(item);
            continue;
          }
        }

        // The server refuses a comment on a hiker waypoint it does not hold
        // (404), so one on the hiker's own waypoint waits for its share to land.
        // A re-queued share (an edit) sorts after the comment, and a share the
        // server answered 5xx is still pending; sending the comment first would
        // fail it for good. Gated like a photo: left pending, no attempt charged.
        // A share that FAILED (a 4xx) is not waited on — it will not be sent
        // again unless the hiker retries it — so the comment goes and takes the
        // server's 404, which shows it as not sent rather than pending forever.
        if (
          item.kind === 'comment' &&
          isUserWaypointId(item.waypointId) &&
          (await outboxRepo.hasPending(db, 'waypoint', item.waypointId as string))
        ) {
          gated.push(item);
          continue;
        }

        // A report we can't parse can never succeed — drop it instead of
        // retrying a payload we can't turn into a request.
        if (item.kind === 'report' && parseReportPayload(item.payloadJson) === null) {
          await outboxRepo.remove(db, item.id);
          continue;
        }

        // Gone since the list was read (a comment cancelled, a plan edit
        // superseded): nothing to send. Atomic with the cancel, which queues a
        // delete instead once the row reads `sending`.
        if (!(await outboxRepo.markSending(db, item.id))) continue;

        if (item.kind === 'delete') {
          const commentId = deleteTarget(item);
          await commentsApi.deleteComment(ctx, commentId);
          await commentsRepo.deleteById(db, commentId);
        } else if (item.kind === 'photo') {
          const payload = JSON.parse(item.payloadJson) as PhotoOutboxPayload;
          const bytes = await readBytes(payload.localUri);
          const res = await commentsApi.uploadCommentPhoto(
            ctx,
            payload.commentId,
            bytes,
            payload.contentType,
          );
          await commentsRepo.setPhotoUrls(db, payload.commentId, res.photoUrls);
          uploadedUri = payload.localUri;
        } else if (item.kind === 'report') {
          // Pre-checked above, so this parse always succeeds; reports own no
          // local comment row, the outbox row IS the whole record.
          const payload = parseReportPayload(item.payloadJson);
          if (payload) {
            await commentsApi.reportComment(ctx, payload.commentId, {
              reason: payload.reason,
              detail: payload.detail,
            });
          }
        } else if (item.kind === 'plan') {
          await sendPlan(db, ctx, JSON.parse(item.payloadJson) as PlanDocument, deps);
        } else if (item.kind === 'plan-delete') {
          const { id } = JSON.parse(item.payloadJson) as { id: string };
          await plansApi.deletePlan(ctx, id);
        } else if (item.kind === 'waypoint') {
          const payload = JSON.parse(item.payloadJson) as WaypointOutboxPayload;
          const server = await waypointsApi.putSharedWaypoint(ctx, payload.id, payload.request);
          // Settled first, so the check below sees only writes queued behind it:
          // an edit made while this PUT was in flight keeps the row 'local' until
          // it lands too, and no pull can put the older copy back meanwhile.
          await outboxRepo.remove(db, item.id);
          if (!(await outboxRepo.hasQueued(db, 'waypoint', payload.id))) {
            await userWaypointsRepo.confirmServer(db, payload.id, {
              displayName: server.displayName,
              updatedAt: server.updatedAt,
            });
          }
        } else if (item.kind === 'waypoint-delete') {
          const { id } = JSON.parse(item.payloadJson) as { id: string };
          await waypointsApi.deleteSharedWaypoint(ctx, id);
        } else if (item.kind === 'waypoint-report') {
          const { id, reason, detail } = JSON.parse(
            item.payloadJson,
          ) as WaypointReportOutboxPayload;
          await waypointsApi.reportSharedWaypoint(ctx, id, { reason, detail });
        } else {
          const payload = JSON.parse(item.payloadJson) as PutCommentRequest;
          const server = await commentsApi.putComment(ctx, item.id, payload);
          await commentsRepo.confirmServer(db, item.id, {
            displayName: server.displayName,
            text: server.text,
            waterStatus: server.waterStatus,
            observedAt: server.observedAt,
            createdAt: server.createdAt,
          });
        }
        await outboxRepo.remove(db, item.id);
        if (uploadedUri) (deps.discardPhoto ?? discardKeptPhoto)(uploadedUri);
        noteChange(item);
        sent += 1;
      } catch (e) {
        if (e instanceof NetworkError) {
          await outboxRepo.markPending(db, item.id);
          return finish('offline');
        }
        if (e instanceof ApiError && e.status === 401) {
          await outboxRepo.markPending(db, item.id);
          // Without this the queue paused for good with nothing on screen: the
          // UI reads `authError`, and the next drain re-registers once.
          auth.setAuthError(true);
          return finish('unauthorized');
        }
        if (e instanceof ApiError && e.status === 404 && item.kind === 'delete') {
          // Already gone server-side (or never got there) — the delete is a
          // no-op success.
          await commentsRepo.deleteById(db, deleteTarget(item));
          await outboxRepo.remove(db, item.id);
          noteChange(item);
          sent += 1;
          continue;
        }
        if (
          e instanceof ApiError &&
          ((item.kind === 'waypoint-delete' && e.status === 404) ||
            (item.kind === 'waypoint-report' && (e.status === 404 || e.status === 410)))
        ) {
          // Already gone server-side: what the delete asked for, and nothing
          // left for a report to moderate.
          await outboxRepo.remove(db, item.id);
          noteChange(item);
          sent += 1;
          continue;
        }
        if (e instanceof ApiError && e.status === 410 && item.kind === 'waypoint') {
          // Hidden server-side (reports or an admin): the share has nothing to
          // land on. The hiker's own copy stays, on this phone only — it may be
          // the only record of the place. (A waypoint the hiker made private and
          // shares again is revived by the server, not refused.)
          const { id } = JSON.parse(item.payloadJson) as WaypointOutboxPayload;
          await outboxRepo.remove(db, item.id);
          await userWaypointsRepo.keepAsPrivate(db, id);
          noteChange(item);
          sent += 1;
          continue;
        }
        if (e instanceof ApiError && e.status === 404 && item.kind === 'plan-delete') {
          // The plan is already gone (deleted from another device, or never
          // reached the server at all) — which is exactly what we asked for.
          await outboxRepo.remove(db, item.id);
          noteChange(item);
          sent += 1;
          continue;
        }
        if (
          e instanceof ApiError &&
          item.kind === 'report' &&
          (e.status === 404 || e.status === 410)
        ) {
          // Unknown or already-deleted comment — there is nothing left to
          // moderate, so the report is settled rather than failed.
          await outboxRepo.remove(db, item.id);
          noteChange(item);
          sent += 1;
          continue;
        }
        await settleFailure(item, e);
      }
    }
    return null;
  };

  // Each pass after the first only revisits what the last one gated, and runs
  // only while the last one sent something, so it ends within one pass per
  // item: a chain gated in the worst order (photo, comment, waypoint) lands in
  // three.
  let gated: typeof items = [];
  const early = await processItems(items, gated);
  if (early) return early;
  while (gated.length > 0) {
    const sentBefore = sent + failed;
    const next: typeof items = [];
    const late = await processItems(gated, next);
    if (late) return late;
    if (sent + failed === sentBefore) break;
    gated = next;
  }

  if (retrying > 0) return finish('server-error');
  return finish(sent > 0 || failed > 0 ? 'drained' : 'idle');
}

// ---------------------------------------------------------------------------
// Plan writes
// ---------------------------------------------------------------------------

/**
 * Store the server's answer to a plan PUT, so the local copy carries the SERVER
 * clock from here on — the only clock last-writer-wins can safely compare
 * across devices.
 *
 * Skipped when the stored row is no longer the document we sent: an edit made
 * while the PUT was in flight is already queued behind it, and stamping the
 * older document over it would show yesterday's plan until that write lands.
 * A tombstone written while the PUT was in flight is skipped for the same
 * reason — the delete is queued, and re-storing the document would put the
 * plan back on this screen until it drains.
 *
 * Past that guard the write is UNCONDITIONAL (`upsertServerAck`, not
 * `upsertServer`): it is the same document with the server's clock on it, so
 * it is by construction the newest copy. Comparing stamps here would let a
 * device clock running ahead of the server keep its own — and then discard
 * every edit from a linked browser until the two clocks crossed.
 */
async function applyServerPlan(
  db: SqlDatabase,
  sent: PlanDocument,
  entry: PlanSyncEntry,
): Promise<void> {
  const stored = await plansRepo.getById(db, sent.id);
  if (stored && (stored.deletedAt !== null || stored.document.updatedAt !== sent.updatedAt)) return;
  const doc = entryDocument(entry);
  if (!doc) return;
  await plansRepo.upsertServerAck(db, doc);
}

/**
 * PUT one plan document, adopting the server's id if it says this trail already
 * has a plan under a different one — and this phone holds no other.
 *
 * Since #400 a trail may hold several plans, and the server stores every id it
 * is sent. Only a server still keeping one plan per trail (its migration 0016
 * is applied by hand) answers `plan_exists`, naming the id it holds: on a
 * phone whose only plan for the trail this is, that is the same plan minted
 * twice (the plan is created lazily by the first edit, so an offline phone and
 * a linked browser can both mint one), and adopting the id is the whole
 * reconciliation. On a phone with other plans for the trail the id could be
 * one of them, and sending this document under it would overwrite it, so the
 * refusal stands. Either way it is ONE retry at most: a server that keeps
 * answering `plan_exists` marks the item failed through the generic 4xx path.
 */
async function sendPlan(
  db: SqlDatabase,
  ctx: plansApi.ApiContext,
  doc: PlanDocument,
  deps: SyncDeps,
): Promise<void> {
  try {
    const entry = await plansApi.putPlan(ctx, doc);
    await applyServerPlan(db, doc, entry);
    return;
  } catch (e) {
    const existingId = plansApi.planExistsId(e);
    if (!existingId || existingId === doc.id) throw e;
    const others = (await plansRepo.listByTrail(db, doc.trailId)).filter((p) => p.id !== doc.id);
    if (others.length > 0) throw e;
    // The local row is re-keyed first, so the adopted id is the only plan this
    // device holds for the trail even if the retry below never reaches the
    // server.
    const adopted: PlanDocument = { ...doc, id: existingId };
    await plansRepo.rekey(db, doc.id, adopted);
    // And the cache with it: a screen still holding the abandoned id would
    // edit that document, and every one of those edits would 409 into this
    // same adoption — two PUTs per tap, forever.
    refreshPlanCache(adopted.trailId, deps);
    const entry = await plansApi.putPlan(ctx, adopted);
    await applyServerPlan(db, adopted, entry);
  }
}

/**
 * Queue a plan document for `PUT /v1/plans/:id`, superseding any queued-but-not
 * -yet-sent write for the same plan.
 *
 * The queue is the durability boundary: the row is written before anything
 * touches the network, so an app killed between an edit and its request still
 * sends it on the next launch. {@link assertServerTrail} is the same gate the
 * comment writes use — an imported trail's plan lives in SQLite and nowhere
 * else, and reaching here with one is a bug, not a case to swallow.
 *
 * A queued DELETE for the same plan goes too, the mirror of what
 * {@link submitPlanDelete} does to a queued write. The plan exists again (this
 * document is it), and FIFO would otherwise send the delete and then undelete
 * it with this PUT, leaving the server live and the local row tombstoned.
 */
export async function enqueuePlan(
  trailId: string,
  doc: PlanDocument,
  deps: SyncDeps = {},
): Promise<void> {
  assertServerTrail(trailId);
  const db = await resolveDb(deps);
  await outboxRepo.replacePending(db, 'plan', doc.id);
  await outboxRepo.replacePending(db, 'plan-delete', doc.id);
  await outboxRepo.enqueue(db, {
    id: uuidv4(),
    kind: 'plan',
    trailId,
    // The entity key for a plan row — what `replacePending` coalesces on.
    waypointId: doc.id,
    payload: doc,
    // Always an explicit ISO instant (`EnqueueInput.createdAt` is required).
    // The column's old default, SQLite's `datetime('now')`, wrote a zone-less
    // `YYYY-MM-DD HH:MM:SS` that `isDrainable` parses as LOCAL time: WEST of
    // UTC that put a just-queued row hours in the "future" and held the write
    // back; east of UTC it skipped the backoff (schema migration 6).
    createdAt: new Date((deps.now ?? Date.now)()).toISOString(),
  });
}

/** Queue a plan write and try to send it now. Returns the drain's outcome. */
export async function submitPlan(
  trailId: string,
  doc: PlanDocument,
  deps: SyncDeps = {},
): Promise<DrainResult> {
  const db = await resolveDb(deps);
  await enqueuePlan(trailId, doc, { ...deps, db });
  return drainOutbox({ ...deps, db });
}

/**
 * Queue a plan tombstone. The local row is tombstoned by the caller (the repo),
 * so this is only the server half.
 */
export async function submitPlanDelete(
  trailId: string,
  planId: string,
  deps: SyncDeps = {},
): Promise<DrainResult> {
  assertServerTrail(trailId);
  const db = await resolveDb(deps);
  // A queued write for a plan being deleted is pointless work, and sending it
  // after the delete would resurrect the plan (PUT undeletes).
  await outboxRepo.replacePending(db, 'plan', planId);
  await outboxRepo.enqueue(db, {
    id: uuidv4(),
    kind: 'plan-delete',
    trailId,
    waypointId: planId,
    payload: { id: planId },
    createdAt: new Date((deps.now ?? Date.now)()).toISOString(),
  });
  return drainOutbox({ ...deps, db });
}

// ---------------------------------------------------------------------------
// Compose / delete orchestration used by the detail screen
// ---------------------------------------------------------------------------

export interface SubmitCommentInput {
  trailId: string;
  waypointId: string;
  text?: string | null;
  waterStatus?: WaterStatus | null;
  /** When the hiker saw the water; a water report without one takes the posting time. */
  observedAt?: string | null;
  session: Session;
  /** Optional photo to attach; uploaded after the comment itself confirms. */
  photo?: SelectedPhoto | null;
}

export interface SubmitCommentResult {
  id: string;
  drain: DrainResult;
}

/**
 * Compose a comment: mint its id, insert the optimistic local row, enqueue the
 * outbox write, and attempt an immediate drain. The row is visible instantly
 * regardless of connectivity; the drain result tells the caller whether it went
 * out now or is waiting.
 */
export async function submitComment(
  input: SubmitCommentInput,
  deps: SyncDeps = {},
): Promise<SubmitCommentResult> {
  assertServerTrail(input.trailId);
  const db = await resolveDb(deps);
  const nowMs = (deps.now ?? Date.now)();
  const id = uuidv4();
  const createdAt = new Date(nowMs).toISOString();

  const trimmed = input.text?.trim() ?? '';
  const text = trimmed.length > 0 ? trimmed : null;
  const waterStatus = input.waterStatus ?? null;
  // A water report is worth its age, and the server stamps `createdAt` when it
  // receives the comment: one written at a tank and synced in town five days
  // later read as today's. So it carries the time it was made (the server keeps
  // only the day, issue #248).
  const observedAt = input.observedAt ?? (waterStatus ? createdAt : null);

  // Before the transaction: the queue must never name a file that is not there.
  const photo = input.photo
    ? { ...input.photo, uri: await (deps.keepPhoto ?? keepPickedPhoto)(input.photo.uri) }
    : null;

  // One transaction: the row, its outbox write and its photo's are one
  // compose. Apart, a crash between them left a comment on screen that was
  // never queued to send (or a photo queued for a comment that never was).
  await withTransaction(db, async (tx) => {
    await commentsRepo.insertLocalComment(tx, {
      id,
      trailId: input.trailId,
      waypointId: input.waypointId,
      authorId: input.session.userId,
      authorName: input.session.displayName,
      body: text,
      waterStatus,
      observedAt,
      createdAt,
      // Optimistic local preview: show the picked image immediately; the upload
      // replaces this with the server URL on success.
      photoUrls: photo ? [photo.uri] : undefined,
    });

    const payload: PutCommentRequest = {
      trailId: input.trailId,
      waypointId: input.waypointId,
      text,
      waterStatus,
      observedAt,
    };
    await outboxRepo.enqueue(tx, {
      id,
      kind: 'comment',
      trailId: input.trailId,
      waypointId: input.waypointId,
      payload,
      createdAt,
    });

    if (photo) {
      // Same createdAt as the comment: the drain's photo gate + its second pass
      // guarantee comment-then-photo within one drain, so no clock-tick ordering
      // hack is needed (a +1ms timestamp made the row ineligible when the drain
      // ran within the same millisecond).
      const photoPayload: PhotoOutboxPayload = {
        commentId: id,
        localUri: photo.uri,
        contentType: photo.contentType,
      };
      await outboxRepo.enqueue(tx, {
        id: uuidv4(),
        kind: 'photo',
        trailId: input.trailId,
        waypointId: input.waypointId,
        payload: photoPayload,
        createdAt,
      });
    }
  });

  // The new row counts already: without this the list's water status kept the
  // old verdict until the report was sent, days later on a trail with no signal.
  emitSyncChange({ trailId: input.trailId, waypointIds: [input.waypointId] });

  const drain = await drainOutbox({
    ...deps,
    db,
    getSessionFn: deps.getSessionFn ?? (async () => input.session),
  });
  return { id, drain };
}

export interface SubmitReportInput {
  /** The reported comment's server id. */
  commentId: string;
  trailId: string;
  waypointId: string;
  reason: ReportReason;
  detail?: string | null;
  /** A report is authenticated, so the reporter must be registered first. */
  session: Session;
}

export interface SubmitReportResult {
  /** The outbox row id (a fresh uuid — reports own no comment row). */
  id: string;
  drain: DrainResult;
}

/**
 * Report a comment for moderation: validate, enqueue, and attempt an immediate
 * drain. Nothing is written to the comment cache — the report is invisible in
 * the feed, and the server treats a repeat report from the same device as
 * idempotent, so a queued report is safe to send whenever connectivity returns.
 *
 * Throws when the reason/detail fail validation so the caller can surface the
 * message inline.
 */
export async function submitReport(
  input: SubmitReportInput,
  deps: SyncDeps = {},
): Promise<SubmitReportResult> {
  assertServerTrail(input.trailId);
  const check = validateReport({
    commentId: input.commentId,
    reason: input.reason,
    detail: input.detail,
  });
  if (!check.ok) throw new Error(check.message);

  const db = await resolveDb(deps);
  const nowMs = (deps.now ?? Date.now)();
  const id = uuidv4();

  await outboxRepo.enqueue(db, {
    id,
    kind: 'report',
    trailId: input.trailId,
    waypointId: input.waypointId,
    payload: check.value,
    createdAt: new Date(nowMs).toISOString(),
  });

  const drain = await drainOutbox({
    ...deps,
    db,
    getSessionFn: deps.getSessionFn ?? (async () => input.session),
  });
  return { id, drain };
}

/**
 * Delete one of the current user's comments. A never-synced local comment is
 * simply cancelled (its optimistic row + pending outbox item are removed); a
 * server-confirmed comment is optimistically removed locally and a `delete`
 * write is enqueued + drained. So is a local comment whose create is in flight
 * (outbox row `sending`): the PUT may land, so it gets a `delete` too. One that
 * was sent after the screen last read it is server-confirmed, whatever
 * `source` says.
 *
 * Each branch is one transaction, so a crash cannot leave half of it (a row
 * gone with its delete never queued).
 */
export async function deleteOwnComment(
  input: { id: string; source: CommentSource },
  deps: SyncDeps = {},
): Promise<DrainResult | undefined> {
  const db = await resolveDb(deps);
  const createdAt = new Date((deps.now ?? Date.now)()).toISOString();

  let droppedPhotos: string[] = [];
  let deleted: commentsRepo.CommentRecord | null = null;
  const queuedDelete = await withTransaction(db, async (tx) => {
    // A photo still queued (or failed) for a comment being deleted can only
    // fail against a comment the server no longer has; for a cancelled one,
    // the photo rows are keyed by their own ids, so removing the comment's
    // row alone left them gated forever on a comment that will never confirm.
    droppedPhotos = await outboxRepo.queuedPhotoUris(tx, input.id);
    await outboxRepo.removePhotosFor(tx, input.id);
    // What the screen showed when Delete was tapped can be out of date: a drain
    // may have sent the comment while the hiker was confirming. The stored row
    // is asked too, or the server copy would stay up with nothing to remove it.
    const stored = await commentsRepo.getById(tx, input.id);
    deleted = stored;
    const onServer = input.source === 'server' || stored?.source === 'server';
    await commentsRepo.deleteById(tx, input.id);

    // Removing the create's row is what stops a drain that has not reached it
    // yet (its `markSending` finds nothing). One already sending cannot be
    // recalled.
    const queued = await outboxRepo.getById(tx, input.id);
    const create = queued?.kind === 'comment' ? queued : null;
    if (create) await outboxRepo.remove(tx, input.id);
    const inFlight = create?.status === 'sending';
    if (!onServer && !inFlight) return false;

    await outboxRepo.enqueue(tx, {
      // The create may land, so the comment is deleted after it, under a row id
      // of its own: the in-flight create still settles under the comment's id,
      // and its `remove` on success would otherwise take this row with it.
      id: inFlight ? uuidv4() : input.id,
      kind: 'delete',
      trailId: create?.trailId,
      waypointId: create?.waypointId,
      payload: { id: input.id },
      createdAt,
    });
    return true;
  });

  droppedPhotos.forEach((uri) => (deps.discardPhoto ?? discardKeptPhoto)(uri));
  const gone = deleted as commentsRepo.CommentRecord | null;
  if (gone) emitSyncChange({ trailId: gone.trailId, waypointIds: [gone.waypointId] });
  return queuedDelete ? drainOutbox({ ...deps, db }) : undefined;
}

/** Manual "retry" — drain ignoring backoff so failed items are attempted now. */
export async function retryOutbox(deps: SyncDeps = {}): Promise<DrainResult> {
  return drainOutbox({ ...deps, force: true });
}
