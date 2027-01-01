/**
 * Whether a pane is still where it was put to show one place ("Map" or
 * "Elevation" on a list row). While it is, going back to the pane that asked
 * leaves that one as it was; once the hiker has looked elsewhere, the stretch
 * on screen is handed over as usual (`GuideFocusContext`).
 */

import { isSameFocus, type FocusWindow } from './guide-focus';

export interface PlaceView {
  /** The pane has been asked for a place, and is on its way there. */
  show: () => void;
  /**
   * It has come to rest on this stretch. The last rest before the hiker moves it
   * counts: a map still finishing an earlier move reports that one first.
   */
  settle: (focus: FocusWindow | null) => void;
  /** The hiker has moved the pane themselves. */
  move: () => void;
  /** Whether the stretch now on screen is the one it came to rest on. */
  holds: (focus: FocusWindow | null) => boolean;
}

export function createPlaceView(): PlaceView {
  // `focus` is undefined until the pane rests, null where no trail is in view.
  let place: { focus?: FocusWindow | null; moved?: boolean } | null = null;
  return {
    show: () => {
      place = {};
    },
    settle: (focus) => {
      if (place && !place.moved) place.focus = focus;
    },
    // Once at rest, `holds` tells a move from a nudge; before that, a move is
    // all there is to go on (a camera already there reports no rest).
    move: () => {
      if (place?.focus === undefined) place = null;
      else place.moved = true;
    },
    holds: (focus) => {
      if (!place) return false;
      if (place.focus === undefined || place.focus === focus) return true;
      return isSameFocus(place.focus, focus);
    },
  };
}
