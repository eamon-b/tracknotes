/**
 * Undo for the edits that take stops out of a plan.
 *
 * A stop carries what the hiker typed on it — a booking reference, the nights,
 * the Booked tick — and one click on its row, taking an alternate, or using a
 * suggested plan removes it with all of that. `undoStopEdit` builds the edit
 * that puts those stops back as they were.
 *
 * Like every edit on this page it is a function of the document, because it may
 * be replayed on a copy another tab saved (`plan-edit-queue.ts`): it names the
 * stops to restore and to take out, and leaves the rest of that copy alone.
 */

import type { PlanDocument, PlanStop } from '@lib/plan-types';
import { stamp } from '@lib/plan-editor';
import { sortPlanStops } from '@lib/plan-alternates';
import { KM_EPSILON } from '@lib/plan-direction';
import type { PlanEdit } from './plan-edit-queue';

export interface StopUndo {
  /** What the edit did, for the line the Undo button is on. */
  text: string;
  undo: PlanEdit;
}

const sameKm = (a: PlanStop, b: PlanStop): boolean =>
  (a.alternate ?? '') === (b.alternate ?? '') && Math.abs(a.km - b.km) < KM_EPSILON;

/** The same place: one waypoint, or one km of the same line. */
function samePlace(a: PlanStop, b: PlanStop): boolean {
  return a.waypointId && b.waypointId ? a.waypointId === b.waypointId : sameKm(a, b);
}

const has = (stops: readonly PlanStop[], stop: PlanStop): boolean => stops.some(other => samePlace(other, stop));

const line = (doc: PlanDocument): string => JSON.stringify(doc.alternates ?? []);

const counted = (n: number): string => `${n} stop${n === 1 ? '' : 's'}`;

/** How to undo the step from `before` to `after`, or null when it changed no stop. */
export function undoStopEdit(before: PlanDocument, after: PlanDocument): StopUndo | null {
  const unchanged = (stop: PlanStop, stops: readonly PlanStop[]) =>
    stops.some(other => JSON.stringify(other) === JSON.stringify(stop));
  // A stop at a place both lines share moves with an alternate: it is in both lists.
  const restore = before.stops.filter(stop => !unchanged(stop, after.stops));
  const takeOut = after.stops.filter(stop => !unchanged(stop, before.stops));
  if (restore.length === 0 && takeOut.length === 0) return null;

  const removed = before.stops.filter(stop => !has(after.stops, stop));
  const added = after.stops.filter(stop => !has(before.stops, stop));
  const parts = [
    ...(removed.length > 0 ? [`Removed ${removed.length === 1 ? removed[0].name : counted(removed.length)}`] : []),
    ...(added.length > 0 ? [`${removed.length > 0 ? 'added' : 'Added'} ${counted(added.length)}`] : []),
  ];

  return {
    text: parts.join(', ') || 'Moved a stop',
    undo: doc => {
      // Another tab has since taken other alternates: these stops may be on a line that plan does not walk.
      if (line(doc) !== line(after)) return doc;
      const kept = doc.stops.filter(stop => !has(takeOut, stop));
      // Nor beside a stop another tab has since put at that km: the server refuses two at one km.
      const back = restore.filter(stop => !kept.some(other => samePlace(other, stop) || sameKm(other, stop)));
      if (back.length === 0 && kept.length === doc.stops.length) return doc;
      const next: PlanDocument = {
        ...doc,
        stops: sortPlanStops([...kept, ...back]),
        updatedAt: stamp(undefined, doc.updatedAt),
      };
      if (before.alternates) next.alternates = before.alternates;
      else delete next.alternates;
      return next;
    },
  };
}
