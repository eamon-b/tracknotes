/**
 * Several named plans per trail in `localStorage` (#400): the active plan under
 * the key the planner always used, the others beside it, and the deletes the
 * server is still owed.
 *
 * The migration from one plan per trail is that there is nothing to migrate:
 * the first tests pin that a browser holding only the old keys reads as one
 * active plan and no others, whichever of the two old shapes it holds.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import {
  activatePlan,
  addPlan,
  clearPlanStorage,
  loadOrMigratePlan,
  loadOtherPlans,
  loadPlanDocument,
  loadPlanList,
  pendingPlanDeletes,
  planStorageKind,
  removePlan,
  savePlanDocument,
  savePlanState,
  saveOtherPlans,
  settlePlanDelete,
  upsertOtherPlan,
} from './plan-state';
import type { PlanDocument } from '@lib/plan-types';

const TRAIL = 'heysen';

function plan(id: string, name: string, updatedAt = '2026-01-01T00:00:00.000Z'): PlanDocument {
  return {
    id,
    trailId: TRAIL,
    name,
    direction: 'NOBO',
    startDate: null,
    stops: [],
    updatedAt,
    version: 1,
  };
}

const ids = (plans: PlanDocument[]) => plans.map(p => p.id);

beforeEach(() => {
  localStorage.clear();
});

describe('a browser from before several plans per trail', () => {
  it('reads its one stored plan as the active plan, with no others', () => {
    const only = plan('only', 'My Heysen plan');
    localStorage.setItem(`trail-plan-doc-${TRAIL}`, JSON.stringify(only));

    expect(loadPlanDocument(TRAIL)).toEqual(only);
    expect(loadOtherPlans(TRAIL)).toEqual([]);
    expect(ids(loadPlanList(TRAIL))).toEqual(['only']);
    // Nothing was rewritten to get there.
    expect(localStorage.getItem(`trail-plan-others-${TRAIL}`)).toBeNull();
  });

  it('migrates a pre-day-planner save into the active plan, as before', () => {
    savePlanState(TRAIL, { name: 'Old', startDate: null, stops: [] });
    const { plan: migrated, origin } = loadOrMigratePlan(
      TRAIL,
      { config: { id: TRAIL, name: 'Heysen Trail' } },
      { idFactory: () => 'migrated-id' }
    );
    expect(origin).toBe('migrated');
    expect(ids(loadPlanList(TRAIL))).toEqual([migrated.id]);
  });

  it('has an empty list when it never stored a plan', () => {
    expect(loadPlanList(TRAIL)).toEqual([]);
  });
});

describe('making and switching plans', () => {
  it('adds a plan as the active one and keeps the previous one among the others', () => {
    savePlanDocument(TRAIL, plan('a', 'Fast'));
    expect(addPlan(TRAIL, plan('b', 'Slow'))).toBe(true);

    expect(loadPlanDocument(TRAIL)?.id).toBe('b');
    expect(ids(loadOtherPlans(TRAIL))).toEqual(['a']);
    expect(ids(loadPlanList(TRAIL))).toEqual(['b', 'a']);
  });

  it('adds the first plan with nothing to set aside', () => {
    expect(addPlan(TRAIL, plan('a', 'First'))).toBe(true);
    expect(ids(loadPlanList(TRAIL))).toEqual(['a']);
  });

  it('switches by swapping the active plan with one of the others', () => {
    savePlanDocument(TRAIL, plan('a', 'Fast'));
    addPlan(TRAIL, plan('b', 'Slow'));
    addPlan(TRAIL, plan('c', 'Section'));

    expect(activatePlan(TRAIL, 'a')).toBe(true);
    expect(loadPlanDocument(TRAIL)?.id).toBe('a');
    expect(ids(loadOtherPlans(TRAIL)).sort()).toEqual(['b', 'c']);
    // Each plan is still whole.
    expect(loadPlanList(TRAIL).find(p => p.id === 'c')?.name).toBe('Section');
  });

  it('refuses to switch to a plan it does not hold, and is a no-op for the active one', () => {
    savePlanDocument(TRAIL, plan('a', 'Fast'));
    expect(activatePlan(TRAIL, 'zzz')).toBe(false);
    expect(activatePlan(TRAIL, 'a')).toBe(true);
    expect(ids(loadPlanList(TRAIL))).toEqual(['a']);
  });

  it('reads a switch interrupted between its two writes as finished, losing nothing', () => {
    // The others were written with both plans in them, the active key moved
    // to `b`, and then the second write of the others never happened.
    savePlanDocument(TRAIL, plan('b', 'Slow'));
    saveOtherPlans(TRAIL, [plan('b', 'Slow'), plan('a', 'Fast')]);
    expect(ids(loadOtherPlans(TRAIL))).toEqual(['a']);
  });

  it('drops a malformed or repeated entry among the others, and keeps the rest', () => {
    localStorage.setItem(
      `trail-plan-others-${TRAIL}`,
      JSON.stringify([plan('a', 'Fast'), { id: 'broken' }, plan('a', 'Fast again'), plan('b', 'Slow')])
    );
    expect(ids(loadOtherPlans(TRAIL))).toEqual(['a', 'b']);
  });

  it('reads an unreadable list of others as none', () => {
    localStorage.setItem(`trail-plan-others-${TRAIL}`, '{not json');
    expect(loadOtherPlans(TRAIL)).toEqual([]);
  });
});

describe('deleting a plan', () => {
  it('promotes the most recently edited of the others when the active plan goes', () => {
    savePlanDocument(TRAIL, plan('a', 'Fast', '2026-01-01T00:00:00.000Z'));
    saveOtherPlans(TRAIL, [
      plan('b', 'Slow', '2026-01-03T00:00:00.000Z'),
      plan('c', 'Section', '2026-01-02T00:00:00.000Z'),
    ]);

    const next = removePlan(TRAIL, 'a', true);
    expect(next?.id).toBe('b');
    expect(loadPlanDocument(TRAIL)?.id).toBe('b');
    expect(ids(loadOtherPlans(TRAIL))).toEqual(['c']);
    expect(pendingPlanDeletes(TRAIL)).toEqual(['a']);
  });

  it('removes one of the others without touching the active plan', () => {
    savePlanDocument(TRAIL, plan('a', 'Fast'));
    saveOtherPlans(TRAIL, [plan('b', 'Slow')]);

    expect(removePlan(TRAIL, 'b', true)?.id).toBe('a');
    expect(ids(loadPlanList(TRAIL))).toEqual(['a']);
    expect(localStorage.getItem(`trail-plan-others-${TRAIL}`)).toBeNull();
  });

  it('leaves no plan when the last one goes', () => {
    savePlanDocument(TRAIL, plan('a', 'Fast'));
    expect(removePlan(TRAIL, 'a', true)).toBeNull();
    expect(loadPlanList(TRAIL)).toEqual([]);
  });

  it('owes the server nothing for a delete it reported, or for an imported trail', () => {
    savePlanDocument(TRAIL, plan('a', 'Fast'));
    removePlan(TRAIL, 'a', false);
    expect(pendingPlanDeletes(TRAIL)).toEqual([]);

    const imported = 'u_abc123';
    savePlanDocument(imported, { ...plan('x', 'Mine'), trailId: imported });
    removePlan(imported, 'x', true);
    expect(pendingPlanDeletes(imported)).toEqual([]);
  });

  it('settles the deletes the server confirms', () => {
    savePlanDocument(TRAIL, plan('a', 'A'));
    saveOtherPlans(TRAIL, [plan('b', 'B')]);
    removePlan(TRAIL, 'b', true);
    removePlan(TRAIL, 'a', true);
    expect(pendingPlanDeletes(TRAIL)).toEqual(['b', 'a']);
    settlePlanDelete(TRAIL, 'b');
    expect(pendingPlanDeletes(TRAIL)).toEqual(['a']);
    settlePlanDelete(TRAIL, 'a');
    expect(localStorage.getItem(`trail-plan-deleted-${TRAIL}`)).toBeNull();
  });
});

describe('a plan from the server', () => {
  it('lands among the others, replacing this browser’s copy of it, never over the active plan', () => {
    savePlanDocument(TRAIL, plan('a', 'Fast'));
    upsertOtherPlan(TRAIL, plan('b', 'Slow'));
    upsertOtherPlan(TRAIL, plan('b', 'Slower'));
    expect(loadOtherPlans(TRAIL).map(p => p.name)).toEqual(['Slower']);

    expect(upsertOtherPlan(TRAIL, plan('a', 'Not like this'))).toBe(false);
    expect(loadPlanDocument(TRAIL)?.name).toBe('Fast');
  });
});

describe('storage keys', () => {
  it('names the others record to a page following another tab', () => {
    expect(planStorageKind(`trail-plan-others-${TRAIL}`, TRAIL)).toBe('others');
    expect(planStorageKind(`trail-plan-doc-${TRAIL}`, TRAIL)).toBe('document');
    expect(planStorageKind(`trail-plan-deleted-${TRAIL}`, TRAIL)).toBeNull();
  });

  it('clears every plan of an imported trail that is deleted', () => {
    const imported = 'u_abc123';
    savePlanDocument(imported, { ...plan('x', 'Mine'), trailId: imported });
    saveOtherPlans(imported, [{ ...plan('y', 'Other'), trailId: imported }]);
    clearPlanStorage(imported);
    expect(loadPlanList(imported)).toEqual([]);
    expect(localStorage.getItem(`trail-plan-others-${imported}`)).toBeNull();
  });
});

describe('a copy of the active plan among the others (#400 review)', () => {
  // A tab still running the bundle from before several plans writes only the
  // active key: it can put another plan there, and the plan that was active
  // must still be somewhere.
  it('keeps the active plan listed once something else overwrites the active key', () => {
    savePlanDocument(TRAIL, plan('a', 'Plan a'));
    expect(addPlan(TRAIL, plan('b', 'Plan b'))).toBe(true);
    savePlanDocument(TRAIL, { ...plan('b', 'Plan b'), name: 'B, edited' });

    // The old tab adopts plan A from the server into the active key.
    localStorage.setItem(`trail-plan-doc-${TRAIL}`, JSON.stringify(plan('a', 'Plan a')));

    expect(loadPlanList(TRAIL).map(p => p.id)).toEqual(['a', 'b']);
    expect(loadOtherPlans(TRAIL).find(p => p.id === 'b')?.name).toBe('B, edited');
  });

  it('adds no list for a trail with one plan', () => {
    savePlanDocument(TRAIL, plan('a', 'Plan a'));
    expect(localStorage.getItem(`trail-plan-others-${TRAIL}`)).toBeNull();
  });

  it('drops the copy with the plan when it is deleted', () => {
    savePlanDocument(TRAIL, plan('a', 'Plan a'));
    addPlan(TRAIL, plan('b', 'Plan b'));
    removePlan(TRAIL, 'b', true);
    expect(loadPlanList(TRAIL).map(p => p.id)).toEqual(['a']);
    removePlan(TRAIL, 'a', true);
    expect(loadPlanList(TRAIL)).toEqual([]);
    expect(localStorage.getItem(`trail-plan-others-${TRAIL}`)).toBeNull();
  });
});
