/**
 * Whether the device has a network, live: `true` or `false` from expo-network,
 * `null` until the first reading arrives.
 *
 * "Online" is a connected network whose internet is not known to be
 * unreachable (`isInternetReachable` is often `undefined` on Android, which
 * counts as reachable). It decides only display questions, such as whether the
 * online NZ Topo50 layer is worth drawing over a downloaded pack
 * (`effectiveBasemap` in `features/map/map-style`); sync has its own triggers
 * (`sync/connectivity`).
 */

import { useEffect, useState } from 'react';
import * as Network from 'expo-network';

/** The reading's verdict, exported for tests. */
export function isOnlineState(state: Network.NetworkState): boolean {
  return state.isConnected === true && state.isInternetReachable !== false;
}

/**
 * `settleMs`: after the first reading, a change is passed on only once it has
 * held this long, so a signal flickering at the edge of coverage does not
 * flip the answer (and whatever hangs off it, such as a map remount) each time.
 */
export function useIsOnline(settleMs = 0): boolean | null {
  const [online, setOnline] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    let known = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const take = (next: boolean) => {
      if (!live) return;
      if (timer) clearTimeout(timer);
      timer = null;
      if (!known || settleMs <= 0) {
        known = true;
        setOnline(next);
        return;
      }
      timer = setTimeout(() => {
        timer = null;
        if (live) setOnline(next);
      }, settleMs);
    };
    Network.getNetworkStateAsync()
      .then((state) => {
        // A listener event that beat this reading is newer: keep it.
        if (!known) take(isOnlineState(state));
      })
      .catch(() => {});
    const subscription = Network.addNetworkStateListener((state) => take(isOnlineState(state)));
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
      subscription?.remove();
    };
  }, [settleMs]);
  return online;
}
