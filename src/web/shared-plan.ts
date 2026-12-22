/**
 * Boot script for `shared-plan.html` — somebody else's plan, read-only.
 *
 * The share id in `?s=` is the whole credential: `GET /v1/shared/plans/:id` is
 * public and needs no token, so this page works for a reader who has never
 * linked a browser. It fetches the plan, fetches the trail the plan names from
 * this site's own generated JSON (a community route's, `c_…`, from the API's
 * public copy, as its route page does), and boots the ordinary planner with
 * `readOnly: true` — the same map, elevation profile, day cards and datasheet,
 * with nothing that edits or stores anything.
 *
 * Everything the server hands back is hostile input: the plan's name, its
 * stop notes and the owner's display name were all typed by a stranger, so
 * every one of them reaches the page through `textContent` or `escapeHtml`.
 *
 * On a phone with Tracknotes installed, this page's URL is an app link and
 * opens the app instead (`mobile/src/navigation/app-links.ts`), so the page is
 * seen there only when the link was opened from inside a browser or the app
 * is not installed.
 * Two actions sit in the header. "Open in Tracknotes" is the `tracknotes://`
 * deep link the phone app claims. "Copy to my plans" appears only for a
 * browser that is linked to an account, and writes the document into that
 * account as the reader's own plan for the trail.
 */

import { initPlanViewer } from './trails/plan-viewer';
import {
  addPlan,
  loadOrMigratePlan,
  loadPlanDocument,
  loadPlanList,
  loadPlanState,
  type PlanTrailSource,
} from './trails/plan-state';
import { SITE_ROOT, generatedDataUrl, getQueryParam } from './web-utils';
import { ApiError, NetworkError, getApiBase } from './api/client';
import { loadSession } from './api/session';
import { fetchMyPlans, fetchSharedPlan, putPlan } from './api/plans';
import { newPlanName } from '@lib/plan-list';
import { fetchCommunityTrail, getCommunityRoute } from './api/community';
import { isPlanDocument } from '@lib/plan-editor';
import { isCommunityRouteId } from '@lib/community-types';
import type { SharedPlanResponse } from '@lib/comments-api-types';
import { PLAN_LIMITS, type PlanDocument } from '@lib/plan-types';

function byId<T extends HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null;
}

function hideLoading(): void {
  const loading = byId('plan-loading');
  if (loading) loading.hidden = true;
}

/** Swap the page into the "there is nothing to show" state. */
function showMissing(title: string, detail: string): void {
  const missing = byId('plan-missing');
  if (missing) missing.hidden = false;
  const titleEl = byId('plan-missing-title');
  if (titleEl) titleEl.textContent = title;
  const detailEl = byId('plan-missing-detail');
  if (detailEl) detailEl.textContent = detail;

  const shell = byId('plan-shell');
  if (shell) shell.hidden = true;
  hideLoading();
}

/**
 * The header's own fills: which trail it is (the plan's name is beside it, where
 * the planner has its name box), and whose plan it is.
 *
 * `textContent` throughout — `ownerDisplayName` and `document.name` are
 * strangers' text, and this page renders it beside a link the reader may act on.
 */
function applyIdentity(shared: SharedPlanResponse, shareId: string, trailName: string): void {
  const name = shared.document.name || 'Shared plan';
  document.title = `${name} - Tracknotes`;

  const title = byId('trail-title');
  if (title) title.textContent = trailName;

  const sharedBy = byId('shared-by');
  if (sharedBy) sharedBy.textContent = `Shared by ${shared.ownerDisplayName}`;

  const openInApp = byId<HTMLAnchorElement>('open-in-app');
  if (openInApp) {
    // The share id is url-safe base64 from the server, but it is still
    // somebody else's string: encode it rather than trusting its shape.
    openInApp.href = `tracknotes://plan/${encodeURIComponent(shareId)}`;
    openInApp.hidden = false;
  }
}

/** A trail's JSON; `missing` when there is none to be had, `unreachable` when asking for it failed. */
type LoadedTrail = Record<string, unknown> | 'missing' | 'unreachable';

/**
 * A community route's trail, from the API's detail and its public `trailUrl`
 * (as `community-route.html` reads it), under the route's own id and current
 * name; missing when the route is not shared (any more) or cannot be read.
 */
async function loadCommunityTrail(trailId: string): Promise<LoadedTrail> {
  try {
    const detail = await getCommunityRoute(trailId);
    const trail = await fetchCommunityTrail(detail);
    trail.config = { ...trail.config, id: trailId, name: detail.name, shortName: detail.name };
    return trail as unknown as Record<string, unknown>;
  } catch (err) {
    return err instanceof NetworkError ? 'unreachable' : 'missing';
  }
}

/** The trail this site carries under that id. */
async function loadTrail(trailId: string): Promise<LoadedTrail> {
  if (isCommunityRouteId(trailId)) return loadCommunityTrail(trailId);
  try {
    // Relative to this top-level page, as index.html's fetch is, so a site
    // served from a sub-path still finds its data.
    const response = await fetch(
      generatedDataUrl(`${encodeURIComponent(trailId)}.json`, SITE_ROOT.topLevel, document.baseURI)
    );
    if (response.status === 404) return 'missing';
    if (!response.ok) return 'unreachable';
    return (await response.json()) as Record<string, unknown>;
  } catch {
    return 'unreachable';
  }
}

/**
 * Copy the shared plan into the reader's own account, as a new plan of theirs
 * for the trail (#400) — beside any plans they already have, never over one.
 *
 * A new id, because the reader's copy is their document and not the owner's,
 * and the shared plan's name, numbered if the reader already has a plan of
 * that name. It goes to the server first (where the per-trail limit is
 * enforced), then into this browser as the trail's active plan, so the plan
 * page opens on it.
 */
async function copyToMyPlans(shared: SharedPlanResponse, trail: PlanTrailSource): Promise<void> {
  const session = loadSession();
  if (!session) return;

  const button = byId<HTMLButtonElement>('copy-to-plans');
  if (button) button.disabled = true;
  // The button stays disabled only once the page is on its way to the copy;
  // a failure hands it back.
  let leaving = false;
  try {
    // A plan from before the day planner is still only under its legacy key
    // until the plan page first opens it. Migrated now, it is listed beside
    // the copy; left alone, the copy would take the active key and the plan
    // page would never look for it again.
    if (!loadPlanDocument(shared.trailId) && loadPlanState(shared.trailId)) {
      loadOrMigratePlan(shared.trailId, trail);
    }
    const mine = await fetchMyPlans(session, shared.trailId);
    const known = [...mine.live.map(entry => entry.document), ...loadPlanList(shared.trailId)];
    const copy: PlanDocument = {
      ...shared.document,
      id: crypto.randomUUID(),
      trailId: shared.trailId,
      name: newPlanName(known, shared.document.name || 'Shared plan'),
      updatedAt: new Date().toISOString(),
    };
    const stored = await putPlan(session, copy);
    // Written locally too, as the active plan, so the trail's own plan page
    // opens on it straight away instead of waiting for its first sync; the
    // plan that was active stays in this browser's list.
    addPlan(shared.trailId, stored.document);
    leaving = true;
    window.location.href = `./trails/${encodeURIComponent(shared.trailId)}/plan.html`;
  } catch (err) {
    const sharedBy = byId('shared-by');
    if (sharedBy) {
      sharedBy.textContent =
        err instanceof ApiError && err.code === 'plan_limit'
          ? `Could not copy: you already have ${PLAN_LIMITS.plansPerTrailMax} plans for this trail. Delete one first.`
          : err instanceof ApiError
            ? `Could not copy: ${err.code}`
            : 'Could not reach the server.';
    }
  } finally {
    if (button && !leaving) button.disabled = false;
  }
}

async function init(): Promise<void> {
  const shareId = getQueryParam(window.location.search, 's');
  if (!shareId) {
    showMissing('No plan link', 'This page needs a share link — ask whoever sent it for a new one.');
    return;
  }
  if (!getApiBase()) {
    showMissing(
      'Shared plans are unavailable',
      'This copy of the site was built without a server to read shared plans from.'
    );
    return;
  }

  let shared: SharedPlanResponse;
  try {
    shared = await fetchSharedPlan(shareId);
  } catch (err) {
    showMissing(
      'Plan not found',
      err instanceof ApiError && err.status === 404
        ? 'This link is no longer shared, or it was never valid.'
        : 'Could not reach the server. Try again in a moment.'
    );
    return;
  }

  // Everything in that response is a stranger's data, the shape included. The
  // viewer takes the document on trust once it is handed over — it sorts its
  // stops, measures them along the track and draws them — so it is checked
  // here, whole, before any of that starts.
  if (!isPlanDocument(shared.document)) {
    showMissing(
      'Plan not found',
      'This plan is not in a shape this page can read. Ask whoever sent it for a new link.'
    );
    return;
  }

  const trail = await loadTrail(shared.trailId);
  if (trail === 'unreachable') {
    showMissing(
      'Could not load this plan',
      'The trail it is for did not load. Check your connection and reload the page.'
    );
    return;
  }
  if (trail === 'missing') {
    showMissing('Trail not on this site', 'This plan is for a trail this site does not have.');
    return;
  }

  applyIdentity(shared, shareId, (trail as unknown as PlanTrailSource).config.name);

  // Not for a community route: the copy opens the trail's own plan page, and
  // this site has none for a route (the phone's plan sync does).
  const copyBtn = byId<HTMLButtonElement>('copy-to-plans');
  if (copyBtn && loadSession() && !isCommunityRouteId(shared.trailId)) {
    copyBtn.hidden = false;
    copyBtn.addEventListener('click', () => void copyToMyPlans(shared, trail as unknown as PlanTrailSource));
  }

  // Before the viewer: its map measures the panel it is put in.
  hideLoading();
  await initPlanViewer(shared.trailId, trail as never, {
    readOnly: true,
    preloadedPlan: shared.document,
  });
}

// A throw inside the viewer would otherwise leave a half-drawn planner and an
// unhandled rejection in the console.
void init().catch((err: unknown) => {
  console.error('Could not open this shared plan', err);
  showMissing('Plan not found', 'Something went wrong opening this plan.');
});
