/**
 * `useTrackFileStatus`: the status is read again when a track file is written
 * or deleted and when the catalog or the installed copy moves, and not on an
 * unrelated render.
 */

import React from 'react';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import { useTrackFileDownloading, useTrackFileStatus } from '../useTrackFileStatus';
import { trackFileStatus, type TrackFileStatus } from '../../services/track-file';
import { useTrackFileStore } from '../../state/track-file-store';
import { useTrailDataStore } from '../../state/trail-data-store';

jest.mock('../../services/track-file', () => ({ trackFileStatus: jest.fn() }));

const mockStatus = trackFileStatus as jest.Mock;

interface Seen {
  status: TrackFileStatus;
  downloading: boolean;
}
let seen: Seen;
const report = (next: Seen) => {
  seen = next;
};

function Probe({ trailId, trailMd5 }: { trailId: string; trailMd5?: string | null }) {
  report({
    status: useTrackFileStatus(trailId, trailMd5),
    downloading: useTrackFileDownloading(trailId),
  });
  return null;
}

beforeEach(() => {
  mockStatus.mockReset();
  mockStatus.mockReturnValue({ state: 'available', bytes: 10 });
  act(() => {
    useTrackFileStore.setState({ revision: 0, downloading: {} });
  });
});

describe('useTrackFileStatus', () => {
  it('asks for the copy it is given, and again only when something moved', () => {
    let tree!: ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(<Probe trailId="alpha" trailMd5="shown-md5" />);
    });
    expect(seen.status).toEqual({ state: 'available', bytes: 10 });
    expect(mockStatus).toHaveBeenCalledWith('alpha', 'shown-md5');
    expect(mockStatus).toHaveBeenCalledTimes(1);

    // A render that changes nothing reads nothing.
    act(() => tree.update(<Probe trailId="alpha" trailMd5="shown-md5" />));
    expect(mockStatus).toHaveBeenCalledTimes(1);

    // The file lands.
    mockStatus.mockReturnValue({ state: 'cached', bytes: 10 });
    act(() => useTrackFileStore.getState().bump());
    expect(seen.status).toEqual({ state: 'cached', bytes: 10 });

    // The catalog moves on: the cached file is no longer this trail's.
    mockStatus.mockReturnValue({ state: 'unavailable' });
    act(() => useTrailDataStore.getState().bump());
    expect(seen.status).toEqual({ state: 'unavailable' });

    // Another copy, another trail.
    act(() => tree.update(<Probe trailId="alpha" />));
    expect(mockStatus).toHaveBeenLastCalledWith('alpha', undefined);
    act(() => tree.update(<Probe trailId="beta" />));
    expect(mockStatus).toHaveBeenLastCalledWith('beta', undefined);
    act(() => tree.unmount());
  });

  it('says when a download of this trail is in flight', () => {
    let tree!: ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(<Probe trailId="alpha" />);
    });
    expect(seen.downloading).toBe(false);
    act(() => useTrackFileStore.getState().setDownloading('beta', true));
    expect(seen.downloading).toBe(false);
    act(() => useTrackFileStore.getState().setDownloading('alpha', true));
    expect(seen.downloading).toBe(true);
    act(() => tree.unmount());
  });
});
