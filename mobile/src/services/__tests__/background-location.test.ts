import { Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import * as Location from 'expo-location';
import { ensureRecordingNoticeAllowed, startBackgroundLocation } from '../background-location';

const getPerms = Notifications.getPermissionsAsync as jest.Mock;
const requestPerms = Notifications.requestPermissionsAsync as jest.Mock;

describe('ensureRecordingNoticeAllowed', () => {
  let restoreOS: () => void;
  beforeEach(() => {
    getPerms.mockReset();
    requestPerms.mockReset().mockResolvedValue({ granted: true, status: 'granted' });
    const original = Platform.OS;
    Object.defineProperty(Platform, 'OS', { value: 'android', configurable: true });
    restoreOS = () =>
      Object.defineProperty(Platform, 'OS', { value: original, configurable: true });
  });
  afterEach(() => restoreOS());

  it('asks on Android when notifications have not been answered', async () => {
    getPerms.mockResolvedValue({ granted: false, canAskAgain: true, status: 'undetermined' });
    await ensureRecordingNoticeAllowed();
    expect(requestPerms).toHaveBeenCalledTimes(1);
  });

  it('does not ask again once granted or refused for good', async () => {
    getPerms.mockResolvedValue({ granted: true, canAskAgain: true, status: 'granted' });
    await ensureRecordingNoticeAllowed();
    getPerms.mockResolvedValue({ granted: false, canAskAgain: false, status: 'denied' });
    await ensureRecordingNoticeAllowed();
    expect(requestPerms).not.toHaveBeenCalled();
  });

  it('never asks on iOS, where the blue indicator shows the recording', async () => {
    Object.defineProperty(Platform, 'OS', { value: 'ios', configurable: true });
    getPerms.mockResolvedValue({ granted: false, canAskAgain: true, status: 'undetermined' });
    await ensureRecordingNoticeAllowed();
    expect(requestPerms).not.toHaveBeenCalled();
  });

  it('is asked before the background updates start', async () => {
    getPerms.mockResolvedValue({ granted: false, canAskAgain: true, status: 'undetermined' });
    const start = Location.startLocationUpdatesAsync as jest.Mock;
    start.mockClear();
    await startBackgroundLocation({ title: 't', body: 'b' });
    expect(requestPerms.mock.invocationCallOrder[0]).toBeLessThan(
      start.mock.invocationCallOrder[0],
    );
  });
});
