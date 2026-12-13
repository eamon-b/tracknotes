/**
 * Bringing the plan a `.tracknotes.json` carried into the phone's plan store.
 *
 * Kept apart from `./import-gpx` so the file-reading side (which
 * `incoming-file` and `poi-search` also import) does not pull in the plans
 * store. The plan arrives validated and re-keyed by `@lib/trail-handoff`; the
 * review screen (`app/import.tsx`) saves the trail first, then the plan.
 *
 * A trail may hold several named plans (#400), so a file's plan is added as a
 * plan of its own beside any the phone has — never over one, which is why the
 * review screen no longer asks before importing it.
 */

import { newPlanName } from '@lib/plan-list';
import type { PlanDocument } from '@lib/plan-types';

import { uuidv4 } from '../../api/uuid';
import { usePlansStore } from '../../state/plans-store';

/**
 * The name a plan coming in from elsewhere (a file, a share) is stored under:
 * its own, numbered when the trail already has a plan of that name, or
 * `fallback` when it has none. Reads through to SQLite when the trail's plans
 * have not been read yet.
 */
export async function incomingPlanName(
  trailId: string,
  name: string,
  fallback: string,
): Promise<string> {
  if (!(trailId in usePlansStore.getState().plansByTrail)) {
    await usePlansStore.getState().hydrate(trailId);
  }
  const plans = usePlansStore.getState().plansByTrail[trailId] ?? [];
  return newPlanName(plans, name.trim() || fallback);
}

/**
 * Store a file's plan as a new plan of this trail, and make it the one the
 * guide opens on.
 *
 * The copy gets a new id and a fresh clock, as a shared plan saved on the phone
 * does: it is this device's document from now on, not a second writer on the
 * browser's. It goes through the plans store, so the limits (the per-trail
 * plan count included) are checked again and an imported trail's plan stays
 * local.
 *
 * @returns the stored plan, or null when the store refused it (its
 *   `lastError` says why).
 */
export async function saveImportedPlan(
  plan: PlanDocument,
  trailId: string,
  fallbackName = 'Imported plan',
): Promise<PlanDocument | null> {
  const copy: PlanDocument = {
    ...plan,
    id: uuidv4(),
    trailId,
    name: await incomingPlanName(trailId, plan.name, fallbackName),
    updatedAt: new Date().toISOString(),
  };
  return usePlansStore.getState().addPlan(trailId, copy);
}
