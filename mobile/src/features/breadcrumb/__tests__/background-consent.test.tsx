/**
 * The consent hook is where the notification permission is asked for (from
 * the hiker's tap), and a denial points to the phone's settings, since the
 * background permission is asked for only once.
 */

import React from 'react';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import { Alert, AppState, Linking, Platform, Text } from 'react-native';
import * as Location from 'expo-location';
import * as Notifications from 'expo-notifications';
import { OFF_ROUTE_ALERT_NOTE, useBackgroundConsent } from '../BackgroundLocationExplainer';
import { RecordingBanner } from '../RecordingBanner';
import { useBreadcrumbStore } from '../breadcrumb-recorder';
import { useBreadcrumbSettingsStore } from '../../../state/breadcrumb-settings-store';

jest.mock('../../../theme', () => ({
  useTheme: () => ({ colors: new Proxy({}, { get: () => '#123456' }) }),
}));

const loc = Location as jest.Mocked<typeof Location>;
const getNotif = Notifications.getPermissionsAsync as jest.Mock;
const requestNotif = Notifications.requestPermissionsAsync as jest.Mock;

let mounted: ReactTestRenderer[] = [];
function mount(el: React.ReactElement): ReactTestRenderer {
  const r = TestRenderer.create(el);
  mounted.push(r);
  return r;
}

let restoreOS: () => void;
beforeEach(() => {
  jest.clearAllMocks();
  const original = Platform.OS;
  Object.defineProperty(Platform, 'OS', { value: 'android', configurable: true });
  Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true });
  restoreOS = () => Object.defineProperty(Platform, 'OS', { value: original, configurable: true });
  getNotif.mockResolvedValue({ granted: false, canAskAgain: true, status: 'undetermined' });
  useBreadcrumbSettingsStore.setState({ backgroundExplained: true });
});
afterEach(() => {
  act(() => {
    for (const r of mounted) r.unmount();
  });
  mounted = [];
  restoreOS();
});

describe('useBackgroundConsent', () => {
  let ensure!: () => Promise<boolean>;
  function Harness() {
    const consent = useBackgroundConsent();
    ensure = consent.ensure;
    return consent.element;
  }

  it('asks to post the recording notification from the tap, once background is allowed', async () => {
    loc.getBackgroundPermissionsAsync.mockResolvedValue({ status: 'granted' } as never);
    await act(async () => {
      mount(<Harness />);
    });
    await act(async () => {
      expect(await ensure()).toBe(true);
    });
    expect(requestNotif).toHaveBeenCalledTimes(1);
  });

  it('without background location, asks nothing more once explained', async () => {
    loc.getBackgroundPermissionsAsync.mockResolvedValue({ status: 'denied' } as never);
    await act(async () => {
      mount(<Harness />);
    });
    await act(async () => {
      expect(await ensure()).toBe(true);
    });
    expect(loc.requestBackgroundPermissionsAsync).not.toHaveBeenCalled();
    expect(requestNotif).not.toHaveBeenCalled();
  });

  it('a denial at the system prompt offers the phone settings', async () => {
    useBreadcrumbSettingsStore.setState({ backgroundExplained: false });
    loc.getBackgroundPermissionsAsync.mockResolvedValue({ status: 'undetermined' } as never);
    loc.requestBackgroundPermissionsAsync.mockResolvedValue({ status: 'denied' } as never);
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    const open = jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined);
    let root!: ReactTestRenderer;
    await act(async () => {
      root = mount(<Harness />);
    });
    let done!: Promise<boolean>;
    await act(async () => {
      done = ensure();
    });
    // Every use of background location is listed before the system asks.
    expect(
      root.root.findAllByType(Text).some((n) => n.props.children === OFF_ROUTE_ALERT_NOTE),
    ).toBe(true);
    const allow = root.root.findAll(
      (n) => n.props.accessibilityRole === 'button' && typeof n.props.onPress === 'function',
    );
    await act(async () => {
      (allow[allow.length - 1].props.onPress as () => void)();
      await done;
    });
    expect(alert).toHaveBeenCalledTimes(1);
    const buttons = alert.mock.calls[0][2] as { text?: string; onPress?: () => void }[];
    buttons.find((b) => b.text === 'Open settings')!.onPress!();
    expect(open).toHaveBeenCalledTimes(1);
    alert.mockRestore();
    open.mockRestore();
  });
});

describe('RecordingBanner', () => {
  it('links to the phone settings when recording only while open', async () => {
    const open = jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined);
    useBreadcrumbStore.setState({
      armed: true,
      background: 'foreground-only',
      recording: {
        trackId: 't',
        trailId: null,
        trigger: 'manual',
        autoStop: { kind: 'manual' },
        autoStopDisplayKm: null,
        startedAt: 0,
        pointCount: 0,
        distanceM: 0,
      },
    });
    let root!: ReactTestRenderer;
    await act(async () => {
      root = mount(<RecordingBanner />);
    });
    const link = root.root.findAllByType(Text).find((n) => n.props.accessibilityRole === 'link')!;
    (link.props.onPress as () => void)();
    expect(open).toHaveBeenCalledTimes(1);

    await act(async () => {
      useBreadcrumbStore.setState({ background: 'on' });
    });
    expect(root.root.findAll((n) => n.props.accessibilityRole === 'link')).toHaveLength(0);
    open.mockRestore();
  });
});
