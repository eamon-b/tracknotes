import { describe, expect, it } from 'vitest';
import { canAddPlan, copyPlanName, newPlanName, nextActivePlan, planLabel, sortPlans } from './plan-list';
import { duplicatePlan, newPlan } from './plan-editor';
import { PLAN_LIMITS, type PlanDocument } from './plan-types';

const item = (id: string, name: string, updatedAt = '2026-01-01T00:00:00.000Z') => ({ id, name, updatedAt });

describe('planLabel', () => {
  it('is the name, or the fallback for an unnamed plan', () => {
    expect(planLabel({ name: ' Fast ' }, 'Heysen')).toBe('Fast');
    expect(planLabel({ name: '   ' }, 'Heysen')).toBe('Heysen');
  });
});

describe('sortPlans', () => {
  it('lists by name, folding case and reading numbers as numbers, then by id', () => {
    const sorted = sortPlans([item('d', 'Plan 10'), item('c', 'plan 9'), item('b', 'Alpha'), item('a', 'alpha')]);
    expect(sorted.map(p => p.id)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('places an unnamed plan by its fallback, and does not touch the input', () => {
    const input = [item('x', 'Zed'), item('y', '')];
    expect(sortPlans(input, 'Heysen').map(p => p.id)).toEqual(['y', 'x']);
    expect(input.map(p => p.id)).toEqual(['x', 'y']);
  });
});

describe('newPlanName', () => {
  it('is the base, then the first free number', () => {
    expect(newPlanName([], 'My Heysen plan')).toBe('My Heysen plan');
    expect(newPlanName([{ name: 'my heysen plan ' }], 'My Heysen plan')).toBe('My Heysen plan 2');
    expect(newPlanName([{ name: 'My Heysen plan' }, { name: 'My Heysen plan 2' }], 'My Heysen plan')).toBe(
      'My Heysen plan 3'
    );
  });

  it('keeps a long base inside the name limit, suffix and all', () => {
    const base = 'x'.repeat(200);
    const first = newPlanName([], base);
    const second = newPlanName([{ name: first }], base);
    expect(second.length).toBeLessThanOrEqual(PLAN_LIMITS.nameMax);
    expect(second.endsWith(' 2')).toBe(true);
  });
});

describe('copyPlanName', () => {
  it('appends (copy), numbering further copies', () => {
    expect(copyPlanName([{ name: 'Fast' }], { name: 'Fast' }, 'Heysen')).toBe('Fast (copy)');
    expect(copyPlanName([{ name: 'Fast' }, { name: 'Fast (copy)' }], { name: 'Fast' }, 'Heysen')).toBe('Fast (copy) 2');
    expect(copyPlanName([], { name: '' }, 'Heysen')).toBe('Heysen (copy)');
  });
});

describe('nextActivePlan', () => {
  it('is the most recently edited of the rest, or null when none is left', () => {
    const plans = [
      item('a', 'A', '2026-01-03T00:00:00.000Z'),
      item('b', 'B', '2026-01-05T00:00:00.000Z'),
      item('c', 'C', '2026-01-04T00:00:00.000Z'),
    ];
    expect(nextActivePlan(plans, 'b')?.id).toBe('c');
    expect(nextActivePlan(plans, 'a')?.id).toBe('b');
    expect(nextActivePlan([plans[0]], 'a')).toBeNull();
  });
});

describe('canAddPlan', () => {
  it('stops at the shared per-trail limit', () => {
    expect(canAddPlan(PLAN_LIMITS.plansPerTrailMax - 1)).toBe(true);
    expect(canAddPlan(PLAN_LIMITS.plansPerTrailMax)).toBe(false);
  });
});

describe('duplicatePlan', () => {
  it('copies everything the plan says under a new id, name and stamp, sharing no arrays', () => {
    const source: PlanDocument = {
      ...newPlan('heysen', 'Fast', 'SOBO', { idFactory: () => 'source-id', now: () => '2026-01-01T00:00:00.000Z' }),
      startDate: '2026-04-01',
      stops: [{ km: 12, name: 'Camp', nights: 2, waypointId: 'w_camp', note: 'water' }],
      resupplyStops: ['w_town'],
      resupplyZeroDays: { w_town: 1.5 },
      startZeroDays: 1,
      alternates: ['High route'],
      dataUpdatedAt: '2025-12-01T00:00:00.000Z',
    };
    const copy = duplicatePlan(source, '  Fast (copy) ', {
      idFactory: () => 'copy-id',
      now: () => '2026-02-01T00:00:00.000Z',
    });

    expect(copy).toEqual({
      ...source,
      id: 'copy-id',
      name: 'Fast (copy)',
      updatedAt: '2026-02-01T00:00:00.000Z',
    });
    expect(copy.stops).not.toBe(source.stops);
    expect(copy.stops[0]).not.toBe(source.stops[0]);
    expect(copy.resupplyStops).not.toBe(source.resupplyStops);
    expect(copy.resupplyZeroDays).not.toBe(source.resupplyZeroDays);
    expect(copy.alternates).not.toBe(source.alternates);
  });

  it('leaves out the optional fields the source does not have', () => {
    const source = newPlan('heysen', 'Bare', 'NOBO', { idFactory: () => 'a' });
    const copy = duplicatePlan(source, 'Bare (copy)', { idFactory: () => 'b' });
    expect('resupplyStops' in copy).toBe(false);
    expect('alternates' in copy).toBe(false);
    expect('resupplyZeroDays' in copy).toBe(false);
  });
});
