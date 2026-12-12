import type { NetworkState } from 'expo-network';
import React from 'react';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import { isOnlineState, useIsOnline } from '../useIsOnline';

const state = (s: Partial<NetworkState>): NetworkState => s as NetworkState;

describe('isOnlineState', () => {
  it('is online on a connected network whose internet is reachable or unknown', () => {
    expect(isOnlineState(state({ isConnected: true, isInternetReachable: true }))).toBe(true);
    expect(isOnlineState(state({ isConnected: true, isInternetReachable: undefined }))).toBe(true);
  });

  it('is offline with no network, or a network known to lack the internet', () => {
    expect(isOnlineState(state({ isConnected: false, isInternetReachable: false }))).toBe(false);
    expect(isOnlineState(state({ isConnected: undefined }))).toBe(false);
    expect(isOnlineState(state({ isConnected: true, isInternetReachable: false }))).toBe(false);
  });
});

describe('useIsOnline', () => {
  // jest.setup.js mocks expo-network; each case wires its listener here.
  const Network = jest.requireMock('expo-network') as {
    getNetworkStateAsync: jest.Mock;
    addNetworkStateListener: jest.Mock;
  };
  let emit: (s: Partial<NetworkState>) => void;
  let seen: (boolean | null)[];

  function Probe({ settleMs }: { settleMs: number }) {
    seen.push(useIsOnline(settleMs));
    return null;
  }

  beforeEach(() => {
    jest.useFakeTimers();
    seen = [];
    Network.getNetworkStateAsync.mockResolvedValue({
      isConnected: true,
      isInternetReachable: true,
    });
    Network.addNetworkStateListener.mockImplementation((cb: (s: NetworkState) => void) => {
      emit = (s) => cb(s as NetworkState);
      return { remove: jest.fn() };
    });
  });
  afterEach(() => jest.useRealTimers());

  const last = () => seen[seen.length - 1];

  it('takes the first reading at once, then passes a change on only once it has held', async () => {
    act(() => {
      TestRenderer.create(React.createElement(Probe, { settleMs: 5000 }));
    });
    expect(last()).toBeNull();
    await act(async () => {});
    expect(last()).toBe(true);

    act(() => emit({ isConnected: false }));
    act(() => jest.advanceTimersByTime(4000));
    expect(last()).toBe(true);
    act(() => jest.advanceTimersByTime(1000));
    expect(last()).toBe(false);
  });

  it('ignores a signal that drops and returns within the settle time', async () => {
    act(() => {
      TestRenderer.create(React.createElement(Probe, { settleMs: 5000 }));
    });
    await act(async () => {});
    act(() => emit({ isConnected: false }));
    act(() => jest.advanceTimersByTime(3000));
    act(() => emit({ isConnected: true, isInternetReachable: true }));
    act(() => jest.advanceTimersByTime(10000));
    expect(seen.filter((v) => v === false)).toEqual([]);
  });

  it('stops listening when unmounted', async () => {
    let tree!: ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(React.createElement(Probe, { settleMs: 0 }));
    });
    await act(async () => {});
    const results = Network.addNetworkStateListener.mock.results;
    const sub = results[results.length - 1].value as { remove: jest.Mock };
    act(() => tree.unmount());
    expect(sub.remove).toHaveBeenCalled();
  });
});
