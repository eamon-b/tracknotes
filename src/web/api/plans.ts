/**
 * The plans half of the API, as the web planner uses it.
 *
 * The planner works on one trail at a time, so the reads here are narrower
 * than the mobile client's: it wants "my plans for this trail" (a hiker may
 * keep several, #400), and gets them by walking the same delta-sync feed the
 * phone drains (`GET /v1/plans`) and keeping the entries for the trail in hand.
 *
 * Every call takes the session explicitly rather than reading storage, so a
 * caller cannot accidentally issue an authenticated request with whatever
 * token happens to be lying in `localStorage`.
 */

import { PLAN_SCHEMA, type PlanDocument } from '@lib/plan-types';
import type {
  PlanSyncEntry,
  PlansSyncResponse,
  PutPlanRequest,
  SharePlanResponse,
  SharedPlanResponse,
} from '@lib/comments-api-types';
import { isPlanTombstone } from '@lib/comments-api-types';
import { apiRequest, type FetchLike } from './client';
import type { WebSession } from './session';

export interface PlanApiDeps {
  fetchImpl?: FetchLike;
}

/** Pages this client asks for at a time. One page covers any realistic account. */
const PAGE_LIMIT = 200;

/** Pages walked before giving up — a guard against a cursor that never ends. */
const MAX_PAGES = 20;

/**
 * The start of the feed. Asking for everything "since" it, rather than for the
 * snapshot, is what brings the tombstones too: a plan deleted on the phone has
 * to be told apart from one this browser made and never sent.
 */
const FEED_START = '1970-01-01T00:00:00.000Z';

/** What the server holds for one trail. */
export interface MyPlansResult {
  /** Every live plan for the trail, in feed order (oldest change first). */
  live: PlanSyncEntry[];
  /** Plans for the trail the server has deleted: id → the delete's stamp. */
  deleted: Map<string, string>;
  /** Server clock at query time. */
  syncedAt: string;
}

/**
 * This user's plans for `trailId`: the live ones, and the deleted ones by id.
 *
 * Walks every page of the feed (the cursor is keyset, ascending by
 * `updated_at`) because a wanted plan may be on any of them. Each id is
 * reported once, as its latest state: a later entry for the same id (the feed
 * is in update order) replaces an earlier one.
 */
export async function fetchMyPlans(
  session: WebSession,
  trailId: string,
  deps: PlanApiDeps = {}
): Promise<MyPlansResult> {
  let cursor: string | null = null;
  const latest = new Map<string, PlanSyncEntry | { deletedAt: string }>();
  let syncedAt: string | null = null;

  for (let page = 0; page < MAX_PAGES; page++) {
    const query = new URLSearchParams({ since: FEED_START, limit: String(PAGE_LIMIT) });
    if (cursor) query.set('cursor', cursor);
    const response: PlansSyncResponse = await apiRequest<PlansSyncResponse>(`/v1/plans?${query.toString()}`, {
      token: session.token,
      fetchImpl: deps.fetchImpl,
    });
    // From the first page, as the phone keeps it: a plan changed while the
    // later pages were read is then never older than the mark.
    syncedAt ??= response.syncedAt;

    for (const row of response.plans) {
      if (row.trailId !== trailId) continue;
      latest.delete(row.id);
      latest.set(row.id, isPlanTombstone(row) ? { deletedAt: row.updatedAt } : row);
    }

    cursor = response.nextCursor;
    if (!cursor) break;
  }

  const live: PlanSyncEntry[] = [];
  const deleted = new Map<string, string>();
  for (const [id, state] of latest) {
    if ('deletedAt' in state) deleted.set(id, state.deletedAt);
    else live.push(state);
  }
  return { live, deleted, syncedAt: syncedAt ?? new Date().toISOString() };
}

/**
 * Store the document, creating or replacing this user's plan under its id.
 *
 * `updatedAt` is stripped: it is the server's clock, and sending ours back
 * would invite a client with a fast clock to win every conflict. The response
 * carries the stored document with the server's stamp on it.
 */
export async function putPlan(
  session: WebSession,
  document: PlanDocument,
  deps: PlanApiDeps = {}
): Promise<PlanSyncEntry> {
  // Field by field rather than a rest-spread: this is the wire shape, and
  // anything a future field adds to the document should be a deliberate
  // addition here rather than something that leaks out on its own.
  const body: PutPlanRequest = {
    id: document.id,
    trailId: document.trailId,
    name: document.name,
    direction: document.direction,
    startDate: document.startDate,
    stops: document.stops,
    version: document.version,
    // The plan fields this build knows: the server keeps any newer field
    // stored by a newer client instead of reading its absence as a clear.
    planSchema: PLAN_SCHEMA,
    ...(document.resupplyStops === undefined ? {} : { resupplyStops: document.resupplyStops }),
    ...(document.resupplyZeroDays === undefined ? {} : { resupplyZeroDays: document.resupplyZeroDays }),
    ...(document.startZeroDays === undefined ? {} : { startZeroDays: document.startZeroDays }),
    ...(document.alternates === undefined ? {} : { alternates: document.alternates }),
    // The data the plan was saved against: without it a phone on older data
    // would take the server copy as unstamped and move the stops back.
    ...(document.dataUpdatedAt === undefined ? {} : { dataUpdatedAt: document.dataUpdatedAt }),
  };
  return apiRequest<PlanSyncEntry>(`/v1/plans/${encodeURIComponent(document.id)}`, {
    method: 'PUT',
    token: session.token,
    body,
    fetchImpl: deps.fetchImpl,
  });
}

/**
 * Delete one of this user's plans (a tombstone on the server, which the phone
 * then pulls). Idempotent; a plan the server never had is a 404, which the
 * caller treats as done.
 */
export async function deletePlan(session: WebSession, planId: string, deps: PlanApiDeps = {}): Promise<void> {
  await apiRequest<void>(`/v1/plans/${encodeURIComponent(planId)}`, {
    method: 'DELETE',
    token: session.token,
    fetchImpl: deps.fetchImpl,
  });
}

/** Mint (or replay) the public read-only link for a plan. */
export async function sharePlan(
  session: WebSession,
  planId: string,
  deps: PlanApiDeps = {}
): Promise<SharePlanResponse> {
  return apiRequest<SharePlanResponse>(`/v1/plans/${encodeURIComponent(planId)}/share`, {
    method: 'POST',
    token: session.token,
    fetchImpl: deps.fetchImpl,
  });
}

/** Revoke the public link. Idempotent: an unshared plan is a 204 too. */
export async function unsharePlan(session: WebSession, planId: string, deps: PlanApiDeps = {}): Promise<void> {
  await apiRequest<void>(`/v1/plans/${encodeURIComponent(planId)}/share`, {
    method: 'DELETE',
    token: session.token,
    fetchImpl: deps.fetchImpl,
  });
}

/**
 * Read a shared plan. Public: no token, and none may be sent — the share id is
 * the whole credential, and it belongs to someone who is not necessarily this
 * browser's user.
 */
export async function fetchSharedPlan(shareId: string, deps: PlanApiDeps = {}): Promise<SharedPlanResponse> {
  return apiRequest<SharedPlanResponse>(`/v1/shared/plans/${encodeURIComponent(shareId)}`, {
    fetchImpl: deps.fetchImpl,
  });
}
