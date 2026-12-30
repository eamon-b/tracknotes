/**
 * Undo for the Plan screen's edits that take stops out.
 *
 * A stop holds what the hiker typed about a night — how many, a note, whether
 * it is booked — and one tap on its row, "Use this plan", an alternate or a
 * Remove button drops it. A second tap brings the place back, not those. So an
 * edit that lost something can be taken back, until the stops are edited again:
 * undoing over a later edit would drop that one instead.
 *
 * Works on the stored (NOBO-absolute) document, and restores only what such an
 * edit changes: the stops, and the alternates they are measured along.
 *
 * Pure and React-free; the bar is `PlanUndoBar.tsx`.
 */

import { omitKey, stamp } from '@lib/plan-editor';
import type { PlanDocument, PlanStop } from '@lib/plan-types';

export interface PlanUndo {
  before: PlanDocument;
  after: PlanDocument;
  /** What the edit took out, for the bar. */
  text: string;
}

function samePlace(a: PlanStop, b: PlanStop): boolean {
  if (a.waypointId || b.waypointId) return a.waypointId === b.waypointId;
  return a.km === b.km && a.alternate === b.alternate;
}

/** The stops as compared: field by field, so a synced copy's key order is no difference. */
function stopsKey(doc: PlanDocument): string {
  return JSON.stringify([
    doc.alternates ?? [],
    doc.stops.map((s) => [
      s.waypointId ?? '',
      s.alternate ?? '',
      s.km,
      s.name,
      s.nights,
      s.note ?? '',
      s.booked === true,
    ]),
  ]);
}

/** "3 nights, booked, its note" — what ticking the place again would not bring back. */
function heldByStop(stop: PlanStop): string {
  return [
    stop.nights > 1 ? `${stop.nights} nights` : '',
    stop.booked ? 'booked' : '',
    stop.note ? 'its note' : '',
  ]
    .filter((part) => part !== '')
    .join(', ');
}

/**
 * The undo to offer for an edit, or null when it took no stop out. With
 * `ifHeld`, also null when the stops it took out held nothing beyond the place
 * (a row's own tick, which a second tap puts back exactly).
 */
export function undoFor(
  before: PlanDocument,
  after: PlanDocument,
  { ifHeld = false }: { ifHeld?: boolean } = {},
): PlanUndo | null {
  if (before.id !== after.id) return null;
  const lost = before.stops.filter((stop) => !after.stops.some((kept) => samePlace(stop, kept)));
  if (lost.length === 0) return null;
  if (ifHeld && lost.every((stop) => heldByStop(stop) === '')) return null;
  if (lost.length > 1) return { before, after, text: `Took out ${lost.length} stops` };
  const held = heldByStop(lost[0]);
  return { before, after, text: `Took out ${lost[0].name}${held ? `: ${held}` : ''}` };
}

/**
 * Apply an edit and work out its undo: null when it took nothing out (see
 * `undoFor`), undefined when it changed nothing at all, so a refused tick
 * leaves the last undo standing.
 */
export async function applyUndoable(
  apply: (edit: (plan: PlanDocument) => PlanDocument) => Promise<PlanDocument | null>,
  edit: (plan: PlanDocument) => PlanDocument,
  opts?: { ifHeld?: boolean },
): Promise<PlanUndo | null | undefined> {
  // The store runs the edit again when a sync changed the plan under it, so the
  // last plan it was given is the one that was edited.
  const seen: PlanDocument[] = [];
  const after = await apply((plan) => {
    seen.push(plan);
    return edit(plan);
  });
  const before = seen[seen.length - 1];
  return !before || !after || after === before ? undefined : undoFor(before, after, opts);
}

/** Whether `undo` still applies: the plan shown is the edited one, its stops untouched since. */
export function canUndo(plan: PlanDocument | undefined, undo: PlanUndo | null): undo is PlanUndo {
  return !!plan && !!undo && plan.id === undo.after.id && stopsKey(plan) === stopsKey(undo.after);
}

/** The editor that takes the edit back; a no-op once it no longer applies. */
export function undoEditor(undo: PlanUndo): (plan: PlanDocument) => PlanDocument {
  return (plan) => {
    if (!canUndo(plan, undo)) return plan;
    const { stops, alternates } = undo.before;
    const next = { ...plan, stops, updatedAt: stamp(undefined, plan.updatedAt) };
    return alternates === undefined ? omitKey(next, 'alternates') : { ...next, alternates };
  };
}
