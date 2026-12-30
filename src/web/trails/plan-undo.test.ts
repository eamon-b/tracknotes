import { describe, expect, it } from 'vitest';
import type { PlanDocument, PlanStop } from '@lib/plan-types';
import { undoStopEdit } from './plan-undo';

const doc = (stops: PlanStop[], alternates?: string[]): PlanDocument => ({
  id: 'p',
  trailId: 't',
  name: 'Plan',
  direction: 'NOBO',
  startDate: null,
  stops,
  updatedAt: '2026-01-01T00:00:00.000Z',
  version: 1,
  ...(alternates ? { alternates } : {}),
});
const stop = (waypointId: string, km: number, extra: Partial<PlanStop> = {}): PlanStop => ({
  waypointId,
  km,
  name: waypointId,
  nights: 1,
  ...extra,
});

describe('undoStopEdit', () => {
  it('goes back to the main route with the stops the alternate dropped or moved', () => {
    const before = doc([stop('w_shared', 10, { note: 'key under mat' }), stop('w_main', 20, { booked: true })]);
    const after = doc([stop('w_shared', 2, { note: 'key under mat', alternate: 'High' })], ['High']);
    const offer = undoStopEdit(before, after)!;
    expect(offer.text).toBe('Removed w_main');
    const back = offer.undo(after);
    expect(back.stops).toEqual(before.stops);
    expect('alternates' in back).toBe(false);
    expect(back.updatedAt > after.updatedAt).toBe(true);
  });

  it('leaves alone a copy that has since taken another alternate', () => {
    const offer = undoStopEdit(doc([stop('a', 1)]), doc([]))!;
    const elsewhere = doc([], ['High']);
    expect(offer.undo(elsewhere)).toBe(elsewhere);
  });

  it('does not put a stop back beside another one at the same km', () => {
    // Another tab has since picked the other camp there: two stops at one km
    // is a plan the server refuses (`duplicate_stop_km`).
    const offer = undoStopEdit(doc([stop('hut', 10)]), doc([]))!;
    const elsewhere = doc([stop('camp', 10)]);
    expect(offer.undo(elsewhere)).toBe(elsewhere);
  });

  it('is a no-op on a copy that already has the stop, and null when no stop changed', () => {
    const offer = undoStopEdit(doc([stop('a', 1)]), doc([]))!;
    const restored = doc([stop('a', 1, { nights: 2 })]);
    expect(offer.undo(restored)).toBe(restored);
    expect(undoStopEdit(doc([stop('a', 1)]), doc([stop('a', 1)]))).toBeNull();
  });
});
