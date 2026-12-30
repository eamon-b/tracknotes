/**
 * The km range of the rows on screen, held outside React state: the list
 * reports it on every scroll and only the profile strip listens, so a scroll
 * moves the strip's band without re-rendering the pane or its rows.
 */

import type { KmWindow } from '../elevation/geometry';

export interface VisibleRange {
  get: () => KmWindow | null;
  set: (range: KmWindow | null) => void;
  subscribe: (listener: () => void) => () => void;
}

export function createVisibleRange(): VisibleRange {
  let current: KmWindow | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => current,
    set: (range) => {
      if (range?.startKm === current?.startKm && range?.endKm === current?.endKm) return;
      current = range;
      listeners.forEach((listener) => listener());
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
