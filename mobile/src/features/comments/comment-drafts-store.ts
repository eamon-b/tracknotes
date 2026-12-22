/**
 * Comments being written, kept on this phone until they are posted.
 *
 * A note is often written over a stop: the hiker checks the map, puts the phone
 * away, or opens the camera, and Android may end the app behind any of those. A
 * first post also needs signal to register, so its text can have to wait for
 * the next town. The composer writes every change here, one draft per place,
 * and clears it once the comment is in the outbox.
 *
 * Never synced and never in a plan; account deletion clears it.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import type { WaterStatus } from '@lib/comments-api-types';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import type { SelectedPhoto } from './photo-upload';

export interface CommentDraft {
  text: string;
  waterStatus: WaterStatus | null;
  /** When the hiker chose `waterStatus`, ISO: a draft posted days later is still that day's report. */
  waterStatusAt: string | null;
  photo: SelectedPhoto | null;
  /** When the draft was last changed, ISO. */
  savedAt: string;
}

interface CommentDraftsState {
  drafts: Record<string, CommentDraft>;
  /** Change a place's draft; one with nothing left in it is dropped. */
  update: (key: string, change: Partial<Omit<CommentDraft, 'savedAt'>>) => void;
  clear: (key: string) => void;
  clearAll: () => void;
}

export function commentDraftKey(trailId: string, waypointId: string): string {
  return `${trailId}/${waypointId}`;
}

const EMPTY = { text: '', waterStatus: null, waterStatusAt: null, photo: null };

export const useCommentDraftsStore = create<CommentDraftsState>()(
  persist(
    (set) => ({
      drafts: {},
      update: (key, change) =>
        set((s) => {
          const next: CommentDraft = {
            ...(s.drafts[key] ?? EMPTY),
            ...change,
            savedAt: new Date().toISOString(),
          };
          const drafts = { ...s.drafts };
          if (next.text === '' && next.waterStatus === null && next.photo === null) {
            delete drafts[key];
          } else {
            drafts[key] = next;
          }
          return { drafts };
        }),
      clear: (key) =>
        set((s) => {
          if (!s.drafts[key]) return s;
          const drafts = { ...s.drafts };
          delete drafts[key];
          return { drafts };
        }),
      clearAll: () => set({ drafts: {} }),
    }),
    {
      name: 'comment-drafts',
      storage: createJSONStorage(() => AsyncStorage),
      partialize: (s) => ({ drafts: s.drafts }),
      // Storage is read after launch: what was typed before it answered wins.
      merge: (stored, current) => ({
        ...current,
        drafts: { ...(stored as Partial<CommentDraftsState>)?.drafts, ...current.drafts },
      }),
    },
  ),
);
