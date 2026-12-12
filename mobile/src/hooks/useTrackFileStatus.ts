/**
 * A trail's full-resolution track, for a screen: whether the phone has it, can
 * fetch it, or cannot have it (`services/track-file` `trackFileStatus`), read
 * again whenever that can have changed — a track file written or deleted
 * (`useTrackFileStore.revision`), or the catalog or the installed copy of the
 * trail moving (`useTrailDataStore.revision`), which changes which file is the
 * trail's.
 */

import { useMemo } from 'react';
import { trackFileStatus, type TrackFileStatus } from '../services/track-file';
import { useTrackFileStore } from '../state/track-file-store';
import { useTrailDataStore } from '../state/trail-data-store';

/**
 * @param trailMd5 the copy of the trail to ask about (`useGuide().dataVersion`
 *   on a screen that exports what the guide shows); absent, the copy in use
 */
export function useTrackFileStatus(trailId: string, trailMd5?: string | null): TrackFileStatus {
  const files = useTrackFileStore((s) => s.revision);
  const data = useTrailDataStore((s) => s.revision);
  return useMemo(
    () => trackFileStatus(trailId, trailMd5),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the revisions stand for the disk and the catalog
    [trailId, trailMd5, files, data],
  );
}

/** Whether a download of the trail's track file is in flight. */
export function useTrackFileDownloading(trailId: string): boolean {
  return useTrackFileStore((s) => !!s.downloading[trailId]);
}
