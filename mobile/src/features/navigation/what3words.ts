/**
 * what3words, through the official what3words API (`convert-to-3wa`).
 *
 * The what3words grid and word list are proprietary, and the open-source
 * reimplementations of them were taken down for copyright infringement, so the
 * app never computes an address itself: it asks the API, with a key of its own
 * (`EXPO_PUBLIC_W3W_API_KEY`). Without a key the option is not offered at all.
 *
 * Privacy: a position leaves the phone only when the hiker taps to show its
 * what3words address — never automatically, never in the background — and
 * only that one position (`docs/privacy-policy.md`, Location). Online only:
 * offline, the hiker is told so rather than shown a spinner that never ends.
 */

import * as Network from 'expo-network';

const API_URL = 'https://api.what3words.com/v3/convert-to-3wa';
const TIMEOUT_MS = 10_000;

/** The build's key; empty when unset, which hides the option. */
export function w3wApiKey(): string {
  return process.env.EXPO_PUBLIC_W3W_API_KEY ?? '';
}

export function isW3wEnabled(): boolean {
  return w3wApiKey().length > 0;
}

export type W3wResult =
  | { ok: true; words: string }
  | { ok: false; reason: 'disabled' | 'offline' | 'error'; message: string };

export const W3W_OFFLINE_MESSAGE =
  'what3words needs an internet connection. The other formats here work offline.';

/** Whether the phone can reach the internet now (unknown counts as yes: the fetch will say). */
async function isOnline(): Promise<boolean> {
  try {
    const state = await Network.getNetworkStateAsync();
    if (state.isConnected === false) return false;
    return state.isInternetReachable !== false;
  } catch {
    return true;
  }
}

/**
 * The what3words address of one position, e.g. "filled.count.soap".
 * Dependencies are injectable for tests.
 */
export async function fetchThreeWordAddress(
  lat: number,
  lon: number,
  deps: {
    fetchImpl?: typeof fetch;
    online?: () => Promise<boolean>;
    apiKey?: string;
    language?: string;
  } = {},
): Promise<W3wResult> {
  const key = deps.apiKey ?? w3wApiKey();
  if (!key) {
    return { ok: false, reason: 'disabled', message: 'what3words is not set up in this build.' };
  }
  if (!(await (deps.online ?? isOnline)())) {
    return { ok: false, reason: 'offline', message: W3W_OFFLINE_MESSAGE };
  }
  const fetchImpl = deps.fetchImpl ?? fetch;
  const url =
    `${API_URL}?coordinates=${encodeURIComponent(`${lat.toFixed(6)},${lon.toFixed(6)}`)}` +
    `&language=${encodeURIComponent(deps.language ?? 'en')}&format=json`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    // The key goes in a header, not the URL, so it is not written into
    // request logs along the way.
    const res = await fetchImpl(url, {
      headers: { 'X-Api-Key': key, Accept: 'application/json' },
      signal: controller.signal,
    });
    const body = (await res.json().catch(() => null)) as {
      words?: unknown;
      error?: { message?: unknown };
    } | null;
    if (res.ok && body && typeof body.words === 'string' && body.words.length > 0) {
      return { ok: true, words: body.words };
    }
    const apiMessage = typeof body?.error?.message === 'string' ? body.error.message : null;
    return {
      ok: false,
      reason: 'error',
      message: apiMessage
        ? `what3words: ${apiMessage}`
        : `what3words did not answer (HTTP ${res.status}).`,
    };
  } catch {
    // A dropped connection looks like this too; say what is most likely.
    return {
      ok: false,
      reason: (await (deps.online ?? isOnline)()) ? 'error' : 'offline',
      message: 'Couldn’t reach what3words. Check your connection and try again.',
    };
  } finally {
    clearTimeout(timer);
  }
}
