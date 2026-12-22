/**
 * The planner's sync arm: the Sync button, the link dialog, the Share panel,
 * and the small state machine that keeps one trail's plan document in step
 * with the server.
 *
 * It is a separate module from `plan-viewer.ts` because the viewer's job is
 * the map, the days and the stops — everything here is about a token and a
 * `PUT`. The viewer hands over a few things and nothing else: the document as
 * it stands (`getPlan`), a way to take the server's copy (`adoptServerPlan`,
 * which re-renders), a way to stamp the server's id/timestamp onto the
 * document without re-rendering or provoking another save (`stampPlan`), a
 * way to settle an edit still inside its save debounce (`flushPendingSave`),
 * whether the document has been stored at all (`isStored`), and what to do
 * when the server says it was deleted elsewhere (`onActivePlanDeleted`).
 *
 * A hiker may keep several named plans per trail (#400); the page edits one,
 * the active plan, and this arm keeps that one in step exactly as it kept the
 * trail's only plan before. On every read it also settles the trail's other
 * plans in `plan-state` with the server, quietly and last-writer-wins: a plan
 * made on the phone appears in the plan list, one deleted there leaves it, a
 * plan made or duplicated here goes up, and a delete made here is sent.
 *
 * The order of operations never changes: the local `localStorage` write has
 * already happened when `onLocalSave()` is called, so a plan is never lost to
 * a flaky network — the server copy is the second write, not the first.
 *
 * Reads come before writes wherever the page may have fallen behind: at boot,
 * when the network returns, when the tab is looked at again, and before a push
 * from a page that has sat idle. There is no poll — one `GET` when there is a
 * reason for one — and nothing is ever written over the account's copy without
 * having compared against it first. `syncedUpdatedAt` is the server stamp this
 * page last saw, which is what lets `reconcile` tell an ordinary refresh from
 * a genuine two-writer conflict, and say which side of one won.
 *
 * Nothing in here runs at all unless `VITE_API_BASE_URL` was set at build
 * time; without it the buttons are removed and the planner is exactly the
 * local-only page it was before. Imported (`u_`) trails keep their plans on
 * this device, as their comments do, so they get the button with the reason
 * on it and no machinery behind it.
 */

import type { PlanDocument } from '@lib/plan-types';
import type { PlanSyncEntry } from '@lib/comments-api-types';
import { isPlanDocument } from '@lib/plan-editor';
import { ApiError, NetworkError, getApiBase } from '../api/client';
import {
  LINK_CODE_LENGTH,
  clearSession,
  linkDevice,
  loadSession,
  normaliseLinkCode,
  thisBrowserLabel,
  unlinkThisBrowser,
  type WebSession,
} from '../api/session';
import { deletePlan, fetchMyPlans, putPlan, sharePlan, unsharePlan, type MyPlansResult } from '../api/plans';
import { linkErrorMessage } from '../link-browser';
import { loadOtherPlans, pendingPlanDeletes, removePlan, settlePlanDelete, upsertOtherPlan } from './plan-state';

/** What the sync arm needs of the page it is bolted to. */
export interface PlanSyncHost {
  /** The id the plan is stored under — an `u_…` id means an imported trail. */
  trailId: string;
  /** The document as it stands right now. */
  getPlan(): PlanDocument;
  /**
   * Take the server's copy: replace the document, save it locally and
   * re-render the page (including the header inputs).
   */
  adoptServerPlan(plan: PlanDocument): void;
  /**
   * Write server-side bookkeeping (`updatedAt`, an adopted `id`) into the
   * document and save it locally. No re-render: neither field is on screen,
   * and no save is scheduled, so this can never loop back into a `PUT`.
   */
  stampPlan(patch: Partial<PlanDocument>): void;
  /**
   * Write an edit still waiting on the viewer's save debounce to
   * `localStorage` now, cancelling the debounce, and say whether there was
   * one. Does not call `onLocalSave`: `reconcile` asks this first, so an edit
   * made in the last 800 ms counts as an unsynced local edit rather than being
   * silently replaced by the server's copy (and then written back over it by
   * the debounce).
   */
  flushPendingSave(): boolean;
  /**
   * Whether the document on the page is in `localStorage` at all. False only
   * for the fresh plan a page opens with on a trail this browser has never
   * planned: the first read then opens the account's plan for the trail
   * instead of sending an empty one up beside it.
   */
  isStored(): boolean;
  /**
   * The server deleted the plan on the page (on the phone, or in another
   * browser), after this page's copy was last changed. The page drops it and
   * opens another of the trail's plans.
   */
  onActivePlanDeleted(): void;
  /**
   * A read changed the trail's other plans (stored one from another device,
   * dropped one deleted there) or opened the account's plan on the page: a
   * list of them on screen (the planner's Plans menu) is drawn again.
   */
  onPlanListChanged?(): void;
  /**
   * False once the page has given its plan up (it is reloading onto another
   * one): it then stores nothing it is handed, so there is nothing to read for.
   */
  isLive?(): boolean;
}

export interface PlanSyncController {
  /** Called by `commitSave` once the local write has happened. */
  onLocalSave(): void;
  /**
   * Send the page's plan if it has edits the server has not confirmed, and
   * settle when that (and anything already in the air) has landed or failed.
   * The Plans menu waits on it before the page moves to another plan, so the
   * plan it leaves goes up from here, with this page's bookkeeping, rather
   * than being weighed against the server's copy by clock on the next boot.
   */
  settle(): Promise<void>;
}

const NO_OP: PlanSyncController = { onLocalSave() {}, settle: async () => {} };

/** True for an id minted by the GPX importer: its plan never leaves this browser. */
function isImportedTrail(trailId: string): boolean {
  return trailId.startsWith('u_');
}

function byId<T extends HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null;
}

/** "Synced 14:32" — the wall clock, because that is what a person checks against. */
function clockTime(date: Date): string {
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

/**
 * Backoff for a refusal the server might yet accept: 30 s, 2 min, 5 min, then
 * the edit waits for the next one (or for the tab to be looked at again).
 * Bounded on purpose — a page left open overnight must not keep knocking.
 */
const RETRY_DELAYS_MS = [30_000, 120_000, 300_000];

/**
 * How stale the last server read may be before a push takes one `GET` first.
 * This is the whole of the page's freshness policy: no poll, no interval — it
 * asks when it has a reason to, and otherwise stays quiet.
 */
const REFRESH_INTERVAL_MS = 5 * 60_000;

/** Newer of two ISO stamps, tolerating a document whose stamp is unparseable. */
function isNewer(a: string, b: string): boolean {
  const left = Date.parse(a);
  const right = Date.parse(b);
  if (Number.isFinite(left) && Number.isFinite(right)) return left > right;
  return a > b;
}

export function initPlanSync(host: PlanSyncHost): PlanSyncController {
  const syncBtn = byId<HTMLButtonElement>('sync-btn');
  const statusEl = byId('sync-status');
  const shareBtn = byId<HTMLButtonElement>('share-btn');
  const sharePanel = byId('share-panel');
  const dialog = byId<HTMLDialogElement>('link-dialog');

  // No API in this build: the planner is the local-only page it always was.
  if (!getApiBase()) {
    for (const el of [syncBtn, statusEl, shareBtn, sharePanel, dialog]) el?.remove();
    return NO_OP;
  }

  if (!syncBtn || !statusEl) return NO_OP;

  // An imported trail says why it does not sync, and stops there.
  if (isImportedTrail(host.trailId)) {
    syncBtn.hidden = false;
    syncBtn.disabled = true;
    syncBtn.textContent = 'Imported trails stay on this device';
    syncBtn.title = 'A plan for a GPX you imported is never uploaded';
    shareBtn?.remove();
    sharePanel?.remove();
    dialog?.remove();
    return NO_OP;
  }

  // -------------------------------------------------------------------------
  // State
  // -------------------------------------------------------------------------

  let session: WebSession | null = loadSession();
  /** A `PUT` is in the air. */
  let inFlight = false;
  /** The whole push — the `PUT` and any follow-up — so `share()` can wait on it. */
  let currentPush: Promise<void> | null = null;
  /** An edit landed while one was in the air; push again when it returns. */
  let dirty = false;
  /** A `GET` is in the air. */
  let pulling = false;
  /**
   * The server stamp this page last saw — from the `PUT` that stored our copy,
   * or from the copy we adopted. It is what makes a conflict recognisable: a
   * server stamp that is not this one means somebody else wrote.
   */
  let syncedUpdatedAt: string | null = null;
  /**
   * Every server stamp a `PUT` from this page caused, including one whose
   * document was edited again before the reply came back (and so never became
   * `syncedUpdatedAt`). A pull that hands back one of these is reading this
   * page's own write, never the phone's — it must not count as a conflict.
   */
  const ownStamps = new Set<string>();
  /** Edits made here that no `PUT` has confirmed yet. */
  let localEdits = false;
  /** When the server was last read, so an idle page can freshen before a push. */
  let lastPullAt: number | null = null;
  /** A conflict the reader should keep seeing after the sync settles. */
  let conflictNote: string | null = null;
  /**
   * 409 `plan_exists` adopts the server's id once per push — never in a loop.
   * Only a server still keeping one plan per trail says it (migration 0016 is
   * applied by hand), and it is adopted only while this browser holds no other
   * plan for the trail: with others, the id it names may be one of them.
   */
  let adoptedExistingId = false;
  /**
   * Backoff attempts spent on the refusal in hand; reset by a `PUT` that lands
   * and by a new local edit, so a page that ran out of retries once still
   * retries the next edit's transient failure.
   */
  let retryAttempt = 0;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;

  // -------------------------------------------------------------------------
  // Status line
  // -------------------------------------------------------------------------

  function setStatus(text: string, tone: 'plain' | 'warn' = 'plain'): void {
    if (!statusEl) return;
    statusEl.hidden = text === '';
    statusEl.textContent = text;
    statusEl.className = tone === 'warn' ? 'sync-warn' : '';
  }

  function setSynced(): void {
    // A conflict is not cleared by the sync that followed it: the reader is
    // told what happened to their edits until they make another one.
    const stamp = `Synced ${clockTime(new Date())}`;
    if (conflictNote) setStatus(`${conflictNote} \u00B7 ${stamp}`, 'warn');
    else setStatus(stamp);
  }

  /** The button reads who this browser is signed in as, once it is linked. */
  function renderChrome(): void {
    if (!syncBtn) return;
    syncBtn.hidden = false;
    syncBtn.disabled = false;
    if (session) {
      syncBtn.textContent = session.displayName;
      syncBtn.title = 'Linked browser — click to manage';
      if (shareBtn) shareBtn.hidden = false;
    } else {
      syncBtn.textContent = 'Sync';
      syncBtn.title = 'Link this browser to your phone to sync this plan';
      if (shareBtn) shareBtn.hidden = true;
      if (sharePanel) sharePanel.hidden = true;
      setStatus('');
    }
  }

  // -------------------------------------------------------------------------
  // The state machine
  // -------------------------------------------------------------------------

  /**
   * Read what the server holds for this trail and reconcile it with ours.
   *
   * Runs at boot, when the network comes back, when the tab is looked at
   * again, and before a push from a page that has been idle. One request each
   * time, and never on a timer: the plan on screen is only ever a few seconds
   * behind the phone when there is a reason for it to be.
   */
  async function pull(): Promise<void> {
    if (!session) return;
    if (host.isLive?.() === false) return;
    // A `PUT` in the air is about to report the server's stamp anyway, and a
    // second read alongside it would reconcile against a copy that is already
    // out of date by the time it lands.
    if (inFlight || pulling) return;
    pulling = true;
    setStatus('Syncing…');
    const readWith = session;
    try {
      const result = await fetchMyPlans(readWith, host.trailId);
      // Unlinked (or relinked) while the read was in the air: its answer is
      // about a session this page no longer holds.
      if (session !== readWith) {
        pulling = false;
        return;
      }
      lastPullAt = Date.now();
      // An edit still inside the viewer's save debounce is an unsynced local
      // edit like any other: stored and counted before anything is compared.
      if (host.flushPendingSave()) {
        localEdits = true;
        conflictNote = null;
      }
      await sendDeletes(readWith, result);
      if (session !== readWith) {
        pulling = false;
        return;
      }

      const entry = result.live.find(e => e.id === host.getPlan().id) ?? null;
      let openedServerPlan = false;
      if (!entry && !localEdits && !host.isStored()) {
        // A page opened on a trail this browser never planned shows a fresh,
        // empty plan. The account's newest plan for the trail opens instead,
        // rather than the empty one going up beside it.
        const newest = newestReadable(result.live);
        if (newest) {
          adopt(newest.document);
          openedServerPlan = true;
        }
      }

      await settleOthers(readWith, result);
      pulling = false;
      host.onPlanListChanged?.();
      if (session !== readWith || openedServerPlan) return;

      if (entry && !isPlanDocument(entry.document)) {
        // Everything off the wire is data, not instructions: a document this
        // page cannot read is dropped whole rather than half-adopted, and the
        // local plan is left exactly as it was.
        setStatus('Sync failed: the server sent a plan this page cannot read', 'warn');
        return;
      }
      if (!entry) {
        const deletedAt = result.deleted.get(host.getPlan().id);
        if (deletedAt !== undefined && !localEdits && isNewer(deletedAt, host.getPlan().updatedAt)) {
          // Deleted elsewhere after this copy was last changed: the delete
          // wins, as it does on the phone. A copy changed here since is newer,
          // and goes back up below.
          host.onActivePlanDeleted();
          return;
        }
      }
      await reconcile(entry?.document ?? null);
    } catch (err) {
      pulling = false;
      if (session !== readWith) return;
      handleFailure(err);
    }
  }

  /** The most recently changed of these entries whose document this page can read. */
  function newestReadable(entries: readonly PlanSyncEntry[]): PlanSyncEntry | null {
    let best: PlanSyncEntry | null = null;
    for (const candidate of entries) {
      if (!isPlanDocument(candidate.document)) continue;
      if (best === null || isNewer(candidate.updatedAt, best.updatedAt)) best = candidate;
    }
    return best;
  }

  /**
   * Send the deletes this browser still owes the server, and leave the plans
   * they name out of `result.live` (the read may predate them). A delete the
   * server already has, or a plan it never had, is settled without a request.
   * One that fails stays owed for the next read; a network failure or a
   * refused token stops the round.
   */
  async function sendDeletes(sentWith: WebSession, result: MyPlansResult): Promise<void> {
    const owed = pendingPlanDeletes(host.trailId);
    if (owed.length === 0) return;
    const liveOnServer = new Set(result.live.map(e => e.id));
    const owedSet = new Set(owed);
    result.live = result.live.filter(e => !owedSet.has(e.id));
    for (const id of owed) {
      if (!liveOnServer.has(id)) {
        settlePlanDelete(host.trailId, id);
        continue;
      }
      try {
        await deletePlan(sentWith, id);
        settlePlanDelete(host.trailId, id);
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) {
          settlePlanDelete(host.trailId, id);
          continue;
        }
        if (err instanceof NetworkError || (err instanceof ApiError && err.status === 401)) throw err;
        // Anything else: owed until the next read.
      }
    }
  }

  /**
   * Bring the trail's other plans (`plan-state`'s list, never the page's own)
   * in step with the server, last writer wins:
   *
   *  - a plan the server has and this browser does not joins the list;
   *  - a newer server copy replaces this browser's, and a newer copy here (one
   *    edited while it was the active plan, before it went up) is sent;
   *  - a plan here the server does not have is sent — it was made or
   *    duplicated here — unless the server deleted it after it last changed,
   *    in which case it leaves the list.
   *
   * Requests go one at a time and a failure leaves that plan for the next
   * read; a network failure or a refused token stops the round.
   */
  async function settleOthers(sentWith: WebSession, result: MyPlansResult): Promise<void> {
    const activeId = host.getPlan().id;
    const owed = new Set(pendingPlanDeletes(host.trailId));
    const local = new Map(loadOtherPlans(host.trailId).map(plan => [plan.id, plan]));
    const toSend: PlanDocument[] = [];

    for (const entry of result.live) {
      if (entry.id === activeId || owed.has(entry.id)) continue;
      if (!isPlanDocument(entry.document)) continue;
      const mine = local.get(entry.id);
      local.delete(entry.id);
      if (!mine || isNewer(entry.updatedAt, mine.updatedAt)) {
        upsertOtherPlan(host.trailId, { ...entry.document, updatedAt: entry.updatedAt });
      } else if (mine.updatedAt !== entry.updatedAt) {
        toSend.push(mine);
      }
    }
    for (const mine of local.values()) {
      if (mine.id === activeId) continue;
      const deletedAt = result.deleted.get(mine.id);
      if (deletedAt !== undefined && isNewer(deletedAt, mine.updatedAt)) {
        removePlan(host.trailId, mine.id, false);
      } else {
        toSend.push(mine);
      }
    }

    for (const plan of toSend) {
      if (session !== sentWith) return;
      try {
        const stored = await putPlan(sentWith, plan);
        upsertOtherPlan(host.trailId, { ...plan, updatedAt: stored.updatedAt });
      } catch (err) {
        if (err instanceof NetworkError || (err instanceof ApiError && err.status === 401)) throw err;
        // A refusal (a plan over the per-trail limit, a write budget spent)
        // leaves the plan here, to go up on a later read.
      }
    }
  }

  /**
   * Decide between the server's copy and this page's.
   *
   * Two clocks are involved and neither can be trusted against the other:
   * `updatedAt` on the server's copy is the server's stamp, ours is this
   * browser's. Last writer by timestamp is still the rule — the phone and this
   * browser are nearly always the same person minutes apart, and anything
   * cleverer needs a history the document does not carry — but the losing side
   * is now said out loud rather than vanishing.
   *
   * The cases, in order:
   *
   *  - Nothing unsynced here, and we have spoken to the server before: its
   *    copy is simply the truth, whatever the clocks say. A browser clock an
   *    hour fast must not pin a stale copy over the phone's newer one.
   *  - Unsynced edits here AND a server stamp we have never seen: a real
   *    conflict. Timestamps still decide it; `conflictNote` says which way.
   *  - Otherwise (the boot read, before any server stamp is known — the local
   *    copy may well hold edits made offline in an earlier session): last
   *    writer by timestamp, quietly.
   *
   * Two checks come before all of that. An edit still inside the viewer's
   * save debounce is an unsynced local edit like any other, so it is flushed
   * and counted first. And a server copy that is this page's own write — the
   * very document on screen, or a stamp one of our `PUT`s caused — is never
   * news and never a conflict.
   */
  async function reconcile(serverDoc: PlanDocument | null): Promise<void> {
    if (!serverDoc) {
      // The server does not hold this plan, so ours is the only copy.
      await push();
      return;
    }
    const local = host.getPlan();
    if (serverDoc.id === local.id && serverDoc.updatedAt === local.updatedAt) {
      // The server holds exactly the document on screen: `stampPlan` wrote its
      // stamp onto ours when it was stored. Typically the boot read of an
      // unchanged plan — re-sending it would hand the server a new stamp that
      // beats the phone's pending offline edits.
      syncedUpdatedAt = serverDoc.updatedAt;
      localEdits = false;
      setSynced();
      return;
    }
    // The page follows what the trail's other tabs save (`plan-edit-queue.ts`),
    // and a tab closed on its edit, or offline, never sent it. A document that
    // is not the one this page last had confirmed is unsynced whoever made it.
    if (syncedUpdatedAt !== null && local.updatedAt !== syncedUpdatedAt) localEdits = true;
    // The feed's cursor is inclusive, so a pull can hand back the very row we
    // last stored. An equal stamp is therefore not news, it is the same copy:
    // nothing is adopted and nothing is sent. Nor is any other stamp our own
    // `PUT`s caused: edits made since sit on top of it, and go up as a push.
    if (serverDoc.updatedAt === syncedUpdatedAt || ownStamps.has(serverDoc.updatedAt)) {
      if (localEdits) await push();
      else setSynced();
      return;
    }
    // From here on the server copy is somebody else's write.
    if (!localEdits) {
      if (syncedUpdatedAt !== null) {
        adopt(serverDoc);
        return;
      }
    } else if (syncedUpdatedAt !== null) {
      if (isNewer(serverDoc.updatedAt, host.getPlan().updatedAt)) {
        conflictNote = 'Replaced by the copy from your phone';
        adopt(serverDoc);
      } else {
        conflictNote = 'Kept your edits';
        await push();
      }
      return;
    }

    if (isNewer(serverDoc.updatedAt, host.getPlan().updatedAt)) {
      adopt(serverDoc);
      return;
    }
    await push();
  }

  /** Take the server's copy, and stop trying to send the one it replaced. */
  function adopt(serverDoc: PlanDocument): void {
    syncedUpdatedAt = serverDoc.updatedAt;
    localEdits = false;
    dirty = false;
    retryAttempt = 0;
    clearRetry();
    host.adoptServerPlan(serverDoc);
    setSynced();
  }

  /**
   * Send the document, unless the server already has this exact version or a
   * `PUT` is still in the air (in which case one more goes out when it lands —
   * a burst of toggles is one request, not one per toggle, and the debounce in
   * the viewer has already collapsed most of it).
   *
   * Returns a promise that settles when the whole push has, follow-ups
   * included, so `share()` can wait for the plan to be on the server before it
   * asks for a link to it.
   */
  function push(): Promise<void> {
    if (!session) return Promise.resolve();
    if (currentPush) {
      dirty = true;
      return currentPush;
    }
    clearRetry();
    const running = pushLoop().finally(() => {
      if (currentPush === running) currentPush = null;
    });
    currentPush = running;
    return running;
  }

  /**
   * One `PUT`, then another if the document moved on under it or the server
   * handed us its own id. A loop rather than recursion, so the promise
   * `push()` returns covers every request the edit causes.
   */
  async function pushLoop(): Promise<void> {
    for (;;) {
      if (!session) return;
      const sent = host.getPlan();
      if (syncedUpdatedAt !== null && sent.updatedAt === syncedUpdatedAt) {
        // The server already holds this exact version: nothing here is unsynced.
        localEdits = false;
        setSynced();
        return;
      }

      inFlight = true;
      setStatus('Syncing…');
      const sentWith = session;
      try {
        const entry = await putPlan(sentWith, sent);
        inFlight = false;
        // Unlinked (or relinked) while the PUT was in the air: its reply must
        // not stamp a document or say "Synced" on a page that is no longer
        // linked to that account.
        if (session !== sentWith) return;
        ownStamps.add(entry.updatedAt);
        adoptedExistingId = false;
        retryAttempt = 0;
        // Only stamp the server's clock on when nothing was edited under us;
        // otherwise the newer local document keeps its own stamp and the
        // follow-up below sends it.
        if (host.getPlan().updatedAt === sent.updatedAt) {
          syncedUpdatedAt = entry.updatedAt;
          localEdits = false;
          host.stampPlan({ updatedAt: entry.updatedAt });
        }
        setSynced();
        if (!dirty) return;
        dirty = false;
      } catch (err) {
        inFlight = false;
        if (session !== sentWith) return;
        // The server already holds a plan for this trail under another id, and
        // has just said which: send the same document again under that id.
        if (adoptExistingId(err)) continue;
        handlePushFailure(err);
        return;
      }
    }
  }

  /**
   * 409 `plan_exists`, from a server still keeping one plan per trail: this
   * browser's only plan for the trail is the same plan by a different id, so
   * it takes the id the server named rather than becoming a second plan. True
   * when the id was taken and the document should go again. A browser holding
   * other plans for the trail never adopts — the named id could be one of
   * them, and sending this document under it would overwrite it.
   */
  function adoptExistingId(err: unknown): boolean {
    if (adoptedExistingId) return false;
    if (loadOtherPlans(host.trailId).length > 0) return false;
    if (!(err instanceof ApiError) || err.status !== 409 || err.code !== 'plan_exists') return false;
    const existingId = (err.body as { existingId?: unknown } | undefined)?.existingId;
    if (typeof existingId !== 'string') return false;
    adoptedExistingId = true;
    host.stampPlan({ id: existingId });
    return true;
  }

  /** A failure with no document in flight (a read). */
  function handleFailure(err: unknown): void {
    if (err instanceof NetworkError) {
      // `onOnline` re-reads the server and reconciles, so a boot read that
      // failed here never turns into a blind `PUT` of a stale document.
      setStatus('Offline, will retry', 'warn');
      return;
    }
    if (err instanceof ApiError && err.status === 401) {
      onUnauthorised();
      return;
    }
    if (err instanceof ApiError && err.code === 'primary_token_required') {
      // Something only the phone's own token may do. Nothing on this page asks
      // for it, but a code the reader cannot act on is no answer if one ever
      // does — say where the button is instead.
      setStatus('Only your phone can do that — open Tracknotes there', 'warn');
      return;
    }
    if (err instanceof ApiError) {
      setStatus(`Sync failed: ${err.code}`, 'warn');
      return;
    }
    setStatus('Sync failed', 'warn');
  }

  /**
   * True for a refusal that is about this moment rather than this document:
   * too many requests, or a server having a bad minute.
   *
   * Everything else is permanent and retrying it would be noise — a 400
   * (`duplicate_stop_km`, `duplicate_stop_waypoint`) will be refused the same
   * way for ever, and a 403 `banned` account will not be unbanned by asking
   * again. Those show their code and stop.
   */
  function isRetriable(err: unknown): err is ApiError {
    return err instanceof ApiError && (err.status === 429 || err.status >= 500);
  }

  function handlePushFailure(err: unknown): void {
    // Whatever went wrong, the next 409 may adopt again: leaving the flag set
    // for the life of the page would strand the plan under an id the server
    // refuses.
    adoptedExistingId = false;
    if (isRetriable(err)) {
      // Too many requests, or the server having a bad minute. The edit is
      // saved locally either way; this is only about when it goes up.
      setStatus(`Sync failed: ${err.code}`, 'warn');
      scheduleRetry();
      return;
    }
    handleFailure(err);
  }

  function clearRetry(): void {
    if (retryTimer === null) return;
    clearTimeout(retryTimer);
    retryTimer = null;
  }

  /** Book the next backoff attempt, if there is one left. */
  function scheduleRetry(): void {
    if (retryAttempt >= RETRY_DELAYS_MS.length) return;
    const delay = RETRY_DELAYS_MS[retryAttempt];
    retryAttempt += 1;
    clearRetry();
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void push();
    }, delay);
  }

  /** True when the last good read is old enough to be worth refreshing. */
  function readIsStale(): boolean {
    return lastPullAt !== null && Date.now() - lastPullAt > REFRESH_INTERVAL_MS;
  }

  /** The token is gone (revoked from the phone, or expired). */
  function onUnauthorised(): void {
    clearSession();
    clearRetry();
    session = null;
    syncedUpdatedAt = null;
    renderChrome();
    setStatus('Browser unlinked — link again', 'warn');
  }

  // -------------------------------------------------------------------------
  // The link dialog
  // -------------------------------------------------------------------------

  const codeInput = byId<HTMLInputElement>('link-code');
  const labelInput = byId<HTMLInputElement>('link-label');
  const errorEl = byId('link-error');
  const unlinkedPane = byId('link-unlinked');
  const linkedPane = byId('link-linked');
  const displayNameEl = byId('link-display-name');
  const submitBtn = byId<HTMLButtonElement>('link-submit');

  function setLinkError(message: string): void {
    if (!errorEl) return;
    errorEl.hidden = message === '';
    errorEl.textContent = message;
  }

  function openDialog(): void {
    if (!dialog) return;
    setLinkError('');
    const linked = session !== null;
    if (unlinkedPane) unlinkedPane.hidden = linked;
    if (linkedPane) linkedPane.hidden = !linked;
    if (submitBtn) submitBtn.hidden = linked;
    if (displayNameEl) displayNameEl.textContent = session?.displayName ?? '';
    if (!linked && labelInput && labelInput.value.trim() === '') {
      labelInput.value = thisBrowserLabel();
    }
    // jsdom (and a browser without <dialog>) has no showModal; the `open`
    // attribute shows the element in place, which is all a test needs.
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
    if (!linked) codeInput?.focus();
  }

  function closeDialog(): void {
    if (!dialog) return;
    if (typeof dialog.close === 'function') dialog.close();
    else dialog.removeAttribute('open');
  }

  async function submitCode(): Promise<void> {
    if (!codeInput) return;
    const code = normaliseLinkCode(codeInput.value);
    codeInput.value = code;
    if (code.length !== LINK_CODE_LENGTH) {
      setLinkError(`Enter the ${LINK_CODE_LENGTH}-character code from your phone.`);
      return;
    }
    setLinkError('');
    if (submitBtn) submitBtn.disabled = true;
    try {
      session = await linkDevice(code, labelInput?.value ?? thisBrowserLabel());
      closeDialog();
      renderChrome();
      // A freshly linked browser has a local plan the account has never seen,
      // so this is where it first goes up.
      await pull();
    } catch (err) {
      setLinkError(linkErrorMessage(err));
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  }

  async function unlink(): Promise<void> {
    if (!session) return;
    const current = session;
    session = null;
    syncedUpdatedAt = null;
    closeDialog();
    renderChrome();
    setStatus('');
    await unlinkThisBrowser(current);
  }

  // -------------------------------------------------------------------------
  // Sharing
  // -------------------------------------------------------------------------

  const shareUrlInput = byId<HTMLInputElement>('share-url');
  const shareCopyBtn = byId<HTMLButtonElement>('share-copy');
  const shareNote = byId('share-note');

  function setShareNote(text: string): void {
    if (!shareNote) return;
    shareNote.hidden = text === '';
    shareNote.textContent = text;
  }

  async function share(): Promise<void> {
    if (!session || !sharePanel) return;
    setShareNote('');
    try {
      // A plan the server has never seen cannot be shared, so the document
      // goes up first. `push()` settles only when the `PUT` in the air (and
      // any follow-up it causes) has landed — sharing a plan the server has
      // not stored yet would mint a link to the version before this edit.
      await push();
      const { url } = await sharePlan(session, host.getPlan().id);
      if (shareUrlInput) shareUrlInput.value = url;
      sharePanel.hidden = false;
    } catch (err) {
      sharePanel.hidden = false;
      if (shareUrlInput) shareUrlInput.value = '';
      setShareNote(err instanceof ApiError ? `Could not share: ${err.code}` : 'Could not reach the server.');
    }
  }

  async function copyShareUrl(): Promise<void> {
    const url = shareUrlInput?.value ?? '';
    if (!url) return;
    const clipboard = navigator.clipboard;
    if (clipboard && typeof clipboard.writeText === 'function') {
      try {
        await clipboard.writeText(url);
        setShareNote('Link copied.');
        return;
      } catch {
        // Permission refused, or an insecure origin — fall through.
      }
    }
    shareUrlInput?.select();
    setShareNote('Press ⌘C / Ctrl-C to copy.');
  }

  async function stopSharing(): Promise<void> {
    if (!session) return;
    try {
      await unsharePlan(session, host.getPlan().id);
      if (shareUrlInput) shareUrlInput.value = '';
      if (sharePanel) sharePanel.hidden = true;
      setShareNote('');
    } catch (err) {
      setShareNote(err instanceof ApiError ? `Could not unshare: ${err.code}` : 'Could not reach the server.');
    }
  }

  // -------------------------------------------------------------------------
  // Wiring
  // -------------------------------------------------------------------------

  /**
   * The network is back. Re-read before writing: whatever failed may have been
   * the boot read, and pushing on its own would send a document this page has
   * never compared against the server's — straight over whatever the phone
   * synced in the meantime. `pull()` ends in a push when ours is the copy to
   * keep, so nothing is lost either way.
   */
  const onOnline = (): void => {
    if (!session) return;
    void pull();
  };

  /** Coming back to the tab is the other moment a stale plan is worth a read. */
  const onVisibilityChange = (): void => {
    if (!session) return;
    if (document.visibilityState !== 'visible') return;
    void pull();
  };

  syncBtn.addEventListener('click', openDialog);
  byId('link-cancel')?.addEventListener('click', closeDialog);
  byId('link-unlink')?.addEventListener('click', () => void unlink());
  byId<HTMLFormElement>('link-form')?.addEventListener('submit', event => {
    event.preventDefault();
    void submitCode();
  });
  submitBtn?.addEventListener('click', event => {
    // The button is a submit, but a dialog in a browser without form
    // submission (and jsdom) needs the direct path too.
    event.preventDefault();
    void submitCode();
  });
  codeInput?.addEventListener('input', () => {
    if (codeInput.value !== codeInput.value.toUpperCase()) {
      codeInput.value = codeInput.value.toUpperCase();
    }
  });
  shareBtn?.addEventListener('click', () => void share());
  shareCopyBtn?.addEventListener('click', () => void copyShareUrl());
  byId('share-unshare')?.addEventListener('click', () => void stopSharing());
  byId('share-close')?.addEventListener('click', () => {
    if (sharePanel) sharePanel.hidden = true;
  });
  window.addEventListener('online', onOnline);
  document.addEventListener('visibilitychange', onVisibilityChange);

  renderChrome();
  // Boot: ask the server what it holds for this trail, and reconcile.
  if (session) void pull();

  return {
    async settle(): Promise<void> {
      if (!session) return;
      if (currentPush) await currentPush;
      if (localEdits) await push();
    },
    onLocalSave(): void {
      if (!session) return;
      localEdits = true;
      // The reader has moved on; whatever the last conflict was, it is no
      // longer what the status line should be saying.
      conflictNote = null;
      // A new edit earns a fresh set of backoff attempts: running out of them
      // on an earlier edit's 503 must not leave this one never retried.
      retryAttempt = 0;
      // A page that has sat idle asks what the server holds before writing
      // over it — one `GET`, at most every REFRESH_INTERVAL_MS, and the
      // reconciliation that follows pushes this edit when it is the newer one.
      // Only when nothing is already in the air, though: `pull()` declines to
      // run alongside a request, and this edit would go nowhere.
      if (currentPush === null && !pulling && readIsStale()) void pull();
      else void push();
    },
  };
}
