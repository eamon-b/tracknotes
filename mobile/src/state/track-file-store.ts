/**
 * UI-facing status of the full-resolution track files (`services/track-file`).
 *
 * The truth is on disk and the service owns it; this only tells React that it
 * moved: `revision` bumps when a track file lands or is deleted, and
 * `downloading` drives a spinner.
 */

import { create } from 'zustand';

export interface TrackFileUiState {
  /** Bumped whenever a track file is written or deleted. */
  revision: number;
  /** Trail ids with a track download in flight. */
  downloading: Record<string, boolean>;
  bump: () => void;
  setDownloading: (trailId: string, downloading: boolean) => void;
}

export const useTrackFileStore = create<TrackFileUiState>((set) => ({
  revision: 0,
  downloading: {},
  bump: () => set((s) => ({ revision: s.revision + 1 })),
  setDownloading: (trailId, downloading) =>
    set((s) => {
      const next = { ...s.downloading };
      if (downloading) next[trailId] = true;
      else delete next[trailId];
      return { downloading: next };
    }),
}));
