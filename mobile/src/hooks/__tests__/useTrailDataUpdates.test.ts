/**
 * The trail-data check and what follows from it: once the catalog pass has
 * installed what it will, the cached full-resolution track files are brought
 * in step with the copies now in use — in that order, and without a failure in
 * either ever surfacing as an unhandled rejection.
 */

import { checkTrailData } from '../useTrailDataUpdates';
import { checkForTrailDataUpdates } from '../../services/trail-data-updates';
import { syncTrackFiles } from '../../services/track-file';

jest.mock('../../services/trail-data-updates', () => ({
  checkForTrailDataUpdates: jest.fn(),
  initTrailData: jest.fn(),
}));
jest.mock('../../services/community-routes', () => ({
  initCommunityRoutes: jest.fn(),
  refreshCommunityRoutes: jest.fn(),
}));
jest.mock('../../services/track-file', () => ({ syncTrackFiles: jest.fn() }));

const mockCheck = checkForTrailDataUpdates as jest.Mock;
const mockSync = syncTrackFiles as jest.Mock;

beforeEach(() => {
  mockCheck.mockReset();
  mockSync.mockReset();
});

describe('checkTrailData', () => {
  it('syncs the track files once the catalog check has finished', async () => {
    const order: string[] = [];
    let finishCheck!: () => void;
    mockCheck.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finishCheck = () => {
            order.push('check');
            resolve();
          };
        }),
    );
    mockSync.mockImplementation(async () => {
      order.push('sync');
      return [];
    });

    const done = checkTrailData();
    await Promise.resolve();
    expect(mockSync).not.toHaveBeenCalled();
    finishCheck();
    await done;

    expect(order).toEqual(['check', 'sync']);
  });

  it('never rejects, whichever step fails', async () => {
    mockCheck.mockRejectedValue(new Error('offline'));
    await expect(checkTrailData()).resolves.toBeUndefined();
    expect(mockSync).not.toHaveBeenCalled();

    mockCheck.mockResolvedValue({ checked: true });
    mockSync.mockRejectedValue(new Error('disk'));
    await expect(checkTrailData()).resolves.toBeUndefined();
  });
});
