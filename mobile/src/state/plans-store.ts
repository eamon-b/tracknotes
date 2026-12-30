/**
 * The hiker's plans for each trail, backed by the local `plans` table.
 *
 * A trail may hold several named plans (#400). `byTrail` is the ACTIVE one —
 * the plan every screen reads and every edit writes, exactly as it was the
 * trail's only plan before — and `plansByTrail` lists them all for the Plan
 * screen's switcher. Which plan is active is this phone's choice
 * (`plans-repo` `setActive`), never synced.
 *
 * Deliberately NOT an AsyncStorage-persisted zustand store like
 * `plan-inputs-store`: SQLite is the store. A plan is a synced document with a
 * tombstone, a source column and a last-writer-wins rule — state the outbox
 * drain reads and writes behind the UI's back — so a second persisted copy
 * would be a second truth to reconcile. This store is a live cache over the
 * repo, in the `favorites-store` idiom: hydrate on open, edit through `apply`,
 * every screen reads the same object.
 *
 * `apply` is the single write path. It takes an *editor* from
 * `@lib/plan-editor` rather than a new document, which buys three things:
 *
 * 1. Every platform edits the document through the same shared functions, so
 *    the phone cannot drift from the web on what a stop is or what the limits
 *    are.
 * 2. The editors return the SAME object when an edit changes nothing, which is
 *    exactly the "don't write" signal — no SQLite round trip and no re-render
 *    for a tap that toggled a stop on and straight back off.
 * 3. The plan is created lazily. There is no "new plan" button: the first edit
 *    on a trail with no plan mints one (`newPlan`), so an untouched guide never
 *    accumulates an empty document to sync.
 *
 * `apply` never rejects. It is called from `onPress` handlers as
 * `void applyEdit(...)`, and the editors throw for real (a 500-stop plan, a
 * document over 64 KB) — a rejected floating promise there is an unhandled
 * rejection that takes the screen down instead of the edit. Failures are
 * logged, leave the stored plan untouched, and land in `lastError` so the Plan
 * screen can say what happened instead of appearing to ignore the tap.
 *
 * Calls for one trail are also serialised: a per-trail promise chain makes the
 * second of two quick taps start from the first one's result, which is what a
 * hiker tapping twice means anyway. (Overlapping SQLite transactions — a tap
 * against a sync ack — are kept apart one level down, by `db/transaction`.)
 */

import { create } from 'zustand';
import {
  assertPlanDocumentWithinLimits,
  duplicatePlan,
  isStopSelected,
  newPlan,
  stampPlanData,
  type StopKey,
} from '@lib/plan-editor';
import { canAddPlan, copyPlanName, newPlanName } from '@lib/plan-list';
import { PLAN_LIMITS } from '@lib/plan-types';
import type { PlanDirection } from '@lib/plan-direction';
import type { PlanDocument } from '@lib/plan-types';
import { uuidv4 } from '../api/uuid';
import { getDatabase } from '../db/database';
import { trailDataUpdatedAt } from '../services/trail-data-updates';
import * as plansRepo from '../db/plans-repo';
import type { SqlDatabase } from '../db/sql-database';

/** What a lazily-minted plan is created with, when `apply` has to mint one. */
export interface PlanDefaults {
  /** Plan name, e.g. the trail's name. Trimmed and capped by the editor. */
  name?: string;
  /** The direction the hiker is viewing the guide in. Default 'NOBO'. */
  direction?: PlanDirection;
  /**
   * When the trail data the edit was made on was published. Default: the copy
   * the app reads now (`trailDataUpdatedAt`). An open guide keeps the copy it
   * opened with until Reload, so its edits pass the guide's own.
   */
  dataUpdatedAt?: string | null;
}

/**
 * Called after every successful local write, with the document that was stored.
 *
 * `sync/plan-sync` installs the real handler at app start: it queues a `plan`
 * outbox row for `PUT /v1/plans/:id` and debounces the drain, gated on
 * `services/server-trails.isServerKnown` so an imported trail's plan stays
 * local exactly as its comments do. Left unset here on purpose — the store must
 * work with no sync at all (that is what an imported guide, and any build
 * without an API base URL, gets).
 */
let onPlanChanged: ((doc: PlanDocument) => void) | undefined;

/** Install (or clear, with `undefined`) the post-write hook described above. */
export function setPlanChangedHandler(handler?: (doc: PlanDocument) => void): void {
  onPlanChanged = handler;
}

/**
 * Called after a plan is deleted here, with its trail and id. `sync/plan-sync`
 * installs the real handler: a `plan-delete` outbox row for a server trail,
 * nothing for an imported one. Unset, a delete is local only.
 */
let onPlanDeleted: ((trailId: string, planId: string) => void) | undefined;

/** Install (or clear) the post-delete hook described above. */
export function setPlanDeletedHandler(handler?: (trailId: string, planId: string) => void): void {
  onPlanDeleted = handler;
}

export interface PlansState {
  /** trailId → the trail's ACTIVE plan; absent until hydrated, undefined when there is none. */
  byTrail: Record<string, PlanDocument | undefined>;
  /**
   * trailId → every live plan for the trail, most recently changed first;
   * absent until hydrated. The switcher sorts them for display
   * (`@lib/plan-list` `sortPlans`).
   */
  plansByTrail: Record<string, PlanDocument[] | undefined>;
  /**
   * trailId → why the last edit did not land, or null once one has.
   *
   * A refused edit is otherwise invisible: `apply` swallows the throw to keep a
   * floating promise from taking the screen down, so without this the tap
   * simply appears to do nothing.
   */
  lastError: Record<string, string | null>;
  /** Read the trail's plan out of SQLite into the cache. */
  hydrate: (trailId: string) => Promise<void>;
  /**
   * Edit the trail's plan through a `@lib/plan-editor` function, persisting the
   * result. Mints a plan first when the trail has none.
   *
   * @returns the resulting document, or null when nothing was written
   *   (a no-op edit, or a failure — both leave the stored plan untouched).
   */
  apply: (
    trailId: string,
    edit: (plan: PlanDocument) => PlanDocument,
    defaults?: PlanDefaults,
  ) => Promise<PlanDocument | null>;
  /**
   * Make another of the trail's plans the active one.
   * @returns false when it is not a live plan of the trail, or the write failed.
   */
  switchPlan: (trailId: string, planId: string) => Promise<boolean>;
  /**
   * Make a new, empty plan for the trail, named from `defaults.name` (numbered
   * when taken), and make it active. Synced like any edit.
   * @returns the new plan, or null at the per-trail limit or on a failure.
   */
  createPlan: (trailId: string, defaults?: PlanDefaults) => Promise<PlanDocument | null>;
  /**
   * Copy the active plan as a new plan ("<name> (copy)"), and make it active.
   * `fallbackName` names the copy of an unnamed plan (the trail's name).
   */
  duplicatePlan: (trailId: string, fallbackName: string) => Promise<PlanDocument | null>;
  /**
   * Store a plan made elsewhere — a shared plan saved, a file's plan imported —
   * as a new plan of the trail under the id it carries, and make it active.
   */
  addPlan: (trailId: string, doc: PlanDocument) => Promise<PlanDocument | null>;
  /**
   * Delete one of the trail's plans (a tombstone, synced). Deleting the active
   * plan makes the most recently changed of the rest active.
   */
  deletePlan: (trailId: string, planId: string) => Promise<boolean>;
  /** Forget a trail's cached plan (it stays in SQLite unless the repo dropped it). */
  clear: (trailId: string) => void;
  /**
   * Forget every cached plan. Account deletion only: the rows are gone from
   * SQLite by then, so a cache left standing would show a deleted account's
   * plans until the app restarted.
   */
  clearAll: () => void;
}

/**
 * Per-trail cache generation, bumped by every write and by every hydrate that
 * starts. A hydrate is a read that takes a round trip through SQLite, so one
 * begun before an `apply` can resolve after it and put the pre-edit document
 * back on screen; comparing the generation it started with against the current
 * one tells it that it is holding a stale row and should say nothing.
 */
const cacheGeneration = new Map<string, number>();

function bumpGeneration(trailId: string): number {
  const next = (cacheGeneration.get(trailId) ?? 0) + 1;
  cacheGeneration.set(trailId, next);
  return next;
}

/**
 * Per-trail write chain — the mutex behind `apply`. Each entry is the tail of
 * that trail's edits; it never rejects, because `apply`'s body swallows its own
 * failures, so `.then(run, run)` is belt and braces rather than error handling.
 */
const writeChains = new Map<string, Promise<unknown>>();

/**
 * What to show a hiker when an edit is refused. The editors throw with a
 * `plan-editor:` prefix — useful in a log, noise on a screen — so it is
 * stripped once here rather than at every surface that reads the error.
 */
export function planEditFailureMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw.replace(/^plan-editor:\s*/, '').trim() || 'The edit could not be saved.';
}

export const usePlansStore = create<PlansState>((set, get) => {
  /** Record (or clear) a trail's last failure, without churning the state. */
  const noteError = (trailId: string, message: string | null) =>
    set((s) => {
      if ((s.lastError[trailId] ?? null) === message) return s;
      return { lastError: { ...s.lastError, [trailId]: message } };
    });

  const applyNow = async (
    trailId: string,
    edit: (plan: PlanDocument) => PlanDocument,
    defaults?: PlanDefaults,
  ): Promise<PlanDocument | null> => {
    try {
      const db = await getDatabase();
      // The cache may not have been hydrated yet (a waypoint detail screen can
      // be the first thing to touch a plan), and minting a second document for
      // a trail that already has one is the one mistake with a lasting cost —
      // the server would answer `plan_exists`. Read through on a miss.
      const cached = get().byTrail[trailId];
      const current = cached
        ? await storedOver(db, cached)
        : ((await plansRepo.getByTrail(db, trailId)) ?? undefined);
      const base =
        current ??
        newPlan(trailId, defaults?.name ?? '', defaults?.direction ?? 'NOBO', {
          idFactory: uuidv4,
        });

      const edited = edit(base);
      // Unchanged: either a genuine no-op on a stored plan, or an edit that did
      // nothing to a plan we just minted — in which case there is nothing worth
      // persisting either. A read-through that found a plan the cache did not
      // have still lands in the cache.
      if (edited === base) {
        if (current !== cached) {
          bumpGeneration(trailId);
          set((s) => ({ byTrail: { ...s.byTrail, [trailId]: current } }));
        }
        noteError(trailId, null);
        return current ?? null;
      }

      // Every write raises the plan's data stamp to the data it was made on, so
      // a device on older data leaves the stops where this data has them
      // (`refreshStopKms`). Resolved here, not left behind by a screen.
      const dataUpdatedAt =
        defaults?.dataUpdatedAt !== undefined
          ? defaults.dataUpdatedAt
          : trailDataUpdatedAt(trailId);
      const next = stampPlanData(edited, dataUpdatedAt);
      assertPlanDocumentWithinLimits(next);
      // A pull stored another device's copy since it was read: edit that one.
      if (!(await plansRepo.upsertLocal(db, next, current?.updatedAt))) {
        return applyNow(trailId, edit, defaults);
      }
      // A plan minted by this edit (or an editor that re-keyed it) is the one
      // the hiker is working on.
      if (!current || current.id !== next.id) await plansRepo.setActive(db, trailId, next.id);
      bumpGeneration(trailId);
      set((s) => ({
        byTrail: { ...s.byTrail, [trailId]: next },
        plansByTrail: { ...s.plansByTrail, [trailId]: withPlan(s.plansByTrail[trailId], next) },
      }));
      noteError(trailId, null);
      onPlanChanged?.(next);
      return next;
    } catch (e) {
      console.warn(`plans-store: edit to ${trailId} was not applied`, e);
      noteError(trailId, planEditFailureMessage(e));
      return null;
    }
  };

  /** Run `task` on the trail's write chain, after every edit already queued. */
  function chain<T>(trailId: string, task: () => Promise<T>): Promise<T> {
    const chained = (writeChains.get(trailId) ?? Promise.resolve()).then(task, task);
    writeChains.set(trailId, chained);
    return chained;
  }

  /** Re-read the trail's active plan and list into the cache, now. */
  const reload = async (trailId: string): Promise<void> => {
    const db = await getDatabase();
    const plan = await plansRepo.getByTrail(db, trailId);
    const plans = await plansRepo.listByTrail(db, trailId);
    bumpGeneration(trailId);
    set((s) => ({
      byTrail: { ...s.byTrail, [trailId]: plan ?? undefined },
      plansByTrail: { ...s.plansByTrail, [trailId]: plans },
    }));
  };

  /** Store a new plan for the trail and make it active; the shared tail of create/duplicate/add. */
  const storeNew = async (trailId: string, doc: PlanDocument): Promise<PlanDocument | null> => {
    try {
      const db = await getDatabase();
      const plans = await plansRepo.listByTrail(db, trailId);
      if (!canAddPlan(plans.filter((p) => p.id !== doc.id).length)) {
        throw new Error(
          `A trail holds at most ${PLAN_LIMITS.plansPerTrailMax} plans: delete one to make another.`,
        );
      }
      const next = stampPlanData(doc, trailDataUpdatedAt(trailId));
      assertPlanDocumentWithinLimits(next);
      await plansRepo.upsertLocal(db, next);
      await plansRepo.setActive(db, trailId, next.id);
      await reload(trailId);
      noteError(trailId, null);
      onPlanChanged?.(next);
      return next;
    } catch (e) {
      console.warn(`plans-store: a new plan for ${trailId} was not stored`, e);
      noteError(trailId, planEditFailureMessage(e));
      return null;
    }
  };

  return {
    byTrail: {},
    plansByTrail: {},
    lastError: {},

    hydrate: async (trailId: string) => {
      const generation = bumpGeneration(trailId);
      const db = await getDatabase();
      const plan = await plansRepo.getByTrail(db, trailId);
      const plans = await plansRepo.listByTrail(db, trailId);
      // An edit (or a newer hydrate) landed while this read was out, so the row
      // it came back with is already history — dropping it is the whole point.
      if (cacheGeneration.get(trailId) !== generation) return;
      set((s) => ({
        byTrail: { ...s.byTrail, [trailId]: plan ?? undefined },
        plansByTrail: { ...s.plansByTrail, [trailId]: plans },
      }));
    },

    apply: (trailId, edit, defaults) => chain(trailId, () => applyNow(trailId, edit, defaults)),

    switchPlan: (trailId, planId) =>
      chain(trailId, async () => {
        try {
          const db = await getDatabase();
          const plans = await plansRepo.listByTrail(db, trailId);
          if (!plans.some((p) => p.id === planId)) return false;
          await plansRepo.setActive(db, trailId, planId);
          await reload(trailId);
          noteError(trailId, null);
          return true;
        } catch (e) {
          console.warn(`plans-store: could not switch ${trailId} to ${planId}`, e);
          return false;
        }
      }),

    createPlan: (trailId, defaults) =>
      chain(trailId, async () => {
        const db = await getDatabase();
        const plans = await plansRepo.listByTrail(db, trailId);
        const doc = newPlan(
          trailId,
          newPlanName(plans, defaults?.name?.trim() || 'Plan'),
          defaults?.direction ?? 'NOBO',
          { idFactory: uuidv4 },
        );
        return storeNew(trailId, doc);
      }),

    duplicatePlan: (trailId, fallbackName) =>
      chain(trailId, async () => {
        const db = await getDatabase();
        const source = await plansRepo.getByTrail(db, trailId);
        if (!source) return null;
        const plans = await plansRepo.listByTrail(db, trailId);
        const copy = duplicatePlan(source, copyPlanName(plans, source, fallbackName), {
          idFactory: uuidv4,
        });
        return storeNew(trailId, copy);
      }),

    addPlan: (trailId, doc) =>
      chain(trailId, () => storeNew(trailId, doc.trailId === trailId ? doc : { ...doc, trailId })),

    deletePlan: (trailId, planId) =>
      chain(trailId, async () => {
        try {
          const db = await getDatabase();
          const stored = await plansRepo.getById(db, planId);
          if (!stored || stored.trailId !== trailId || stored.deletedAt !== null) return false;
          await plansRepo.tombstone(db, planId);
          // The next plan up is the most recently changed of the rest, which
          // is what `getByTrail` falls back to once the choice is gone.
          const next = await plansRepo.getByTrail(db, trailId);
          if (next) await plansRepo.setActive(db, trailId, next.id);
          await reload(trailId);
          noteError(trailId, null);
          onPlanDeleted?.(trailId, planId);
          return true;
        } catch (e) {
          console.warn(`plans-store: could not delete ${planId}`, e);
          noteError(trailId, planEditFailureMessage(e));
          return false;
        }
      }),

    clear: (trailId: string) =>
      set((s) => {
        if (!(trailId in s.byTrail) && !(trailId in s.lastError) && !(trailId in s.plansByTrail)) {
          return s;
        }
        bumpGeneration(trailId);
        const byTrail = { ...s.byTrail };
        delete byTrail[trailId];
        const plansByTrail = { ...s.plansByTrail };
        delete plansByTrail[trailId];
        // The failure goes with the plan it was about — this is called when an
        // imported guide is deleted, and there is nothing left to say it of.
        const lastError = { ...s.lastError };
        delete lastError[trailId];
        return { byTrail, plansByTrail, lastError };
      }),

    clearAll: () =>
      set((s) => {
        if (
          Object.keys(s.byTrail).length === 0 &&
          Object.keys(s.lastError).length === 0 &&
          Object.keys(s.plansByTrail).length === 0
        ) {
          return s;
        }
        for (const trailId of Object.keys(s.byTrail)) bumpGeneration(trailId);
        return { byTrail: {}, plansByTrail: {}, lastError: {} };
      }),
  };
});

/**
 * The document an edit of the cached plan starts from: the row in SQLite when
 * it has moved on, else the cached object itself (its identity is what keeps
 * untouched rows from re-rendering).
 *
 * A pull stores another device's edits before it refreshes this cache, so for
 * a moment the cache is behind; an edit built on it would be written over
 * theirs and then sent as the newest copy. A plan deleted meanwhile keeps the
 * cached copy, so the edit still lands on the plan the hiker was looking at.
 */
async function storedOver(db: SqlDatabase, cached: PlanDocument): Promise<PlanDocument> {
  const stored = await plansRepo.getById(db, cached.id);
  if (!stored || stored.deletedAt !== null) return cached;
  return stored.document.updatedAt === cached.updatedAt ? cached : stored.document;
}

/** A trail's plan list with `doc` in place of its old copy (or added). */
function withPlan(list: PlanDocument[] | undefined, doc: PlanDocument): PlanDocument[] {
  if (!list) return [doc];
  const index = list.findIndex((p) => p.id === doc.id);
  if (index === -1) return [doc, ...list];
  const next = [...list];
  next[index] = doc;
  return next;
}

/**
 * Reactive selector for every live plan of the trail (undefined until hydrated).
 * The cached array itself, so its identity only changes with the list.
 */
export function selectPlans(trailId: string) {
  return (s: PlansState): PlanDocument[] | undefined => s.plansByTrail[trailId];
}

/**
 * Reactive selector for the trail's ticked resupply options, as stored in the
 * document. `undefined` is "no plan made" — the selection surfaces read that as
 * *nothing* planned, never everything (see `features/plan/use-planned-resupply`,
 * which falls back to the device-local selection a pre-sync build left behind).
 *
 * Returns the document's own array, so its identity is stable under zustand's
 * `Object.is` compare until the selection itself changes.
 */
export function selectResupplyStops(trailId: string) {
  return (s: PlansState): string[] | undefined => s.byTrail[trailId]?.resupplyStops;
}

/** Reactive selector for why the trail's last edit did not land (null if it did). */
export function selectPlanError(trailId: string) {
  return (s: PlansState): string | null => s.lastError[trailId] ?? null;
}

/** Reactive selector for a trail's plan (undefined when it has none). */
export function selectPlan(trailId: string) {
  return (s: PlansState): PlanDocument | undefined => s.byTrail[trailId];
}

/**
 * Reactive selector for "is this place a stop of the trail's plan?". Returns a
 * primitive, so it is re-render-safe under zustand's `Object.is` compare.
 *
 * @param key NOBO-absolute km plus the waypoint id when there is one — convert
 *   an active-direction km with `toNoboKm` first.
 */
export function selectIsStop(trailId: string, key: StopKey) {
  return (s: PlansState): boolean => {
    const plan = s.byTrail[trailId];
    return plan ? isStopSelected(plan, key) : false;
  };
}
