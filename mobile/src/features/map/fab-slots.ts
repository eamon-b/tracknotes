/**
 * The map's right-hand button stack, as slots counted up from the foot of the
 * screen (`fabBottom(slot)` in MapPane turns a slot into a `bottom`).
 *
 * The lower buttons never move: locate (1), centre on me (2), draw a route (3).
 * Above them the optional buttons stack in one fixed order with no gaps, so
 * adding a button here is the only way to give it a place, and two buttons can
 * never be handed the same slot.
 */

export interface FabStackInput {
  /** The map-layers button is shown. */
  showLayers: boolean;
  /** The plan-at-a-glance button is shown (there is a plan with stops). */
  hasPlan: boolean;
  /** The "record a breadcrumb from here" button is shown (not already recording). */
  showRecord: boolean;
}

export interface FabSlots {
  locate: number;
  centreOnMe: number;
  drawRoute: number;
  addWaypoint: number;
  /** `null` when the button is not shown. */
  layers: number | null;
  plan: number | null;
  record: number | null;
  navTools: number;
}

/** Fixed slots of the buttons that are always shown at the foot of the stack. */
export const FIXED_FAB_SLOTS = { locate: 1, centreOnMe: 2, drawRoute: 3 } as const;

export function fabSlots({ showLayers, hasPlan, showRecord }: FabStackInput): FabSlots {
  let next = FIXED_FAB_SLOTS.drawRoute + 1;
  const take = (): number => next++;
  const addWaypoint = take();
  const layers = showLayers ? take() : null;
  const plan = hasPlan ? take() : null;
  const record = showRecord ? take() : null;
  const navTools = take();
  return { ...FIXED_FAB_SLOTS, addWaypoint, layers, plan, record, navTools };
}
