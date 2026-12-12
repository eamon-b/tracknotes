/**
 * what3words goes through the official API only, only with a key, never
 * offline, and the key travels in a header rather than the URL.
 */

import { fetchThreeWordAddress, isW3wEnabled, W3W_OFFLINE_MESSAGE } from '../what3words';

const okResponse = (body: unknown, status = 200) =>
  ({ ok: status < 400, status, json: () => Promise.resolve(body) }) as unknown as Response;

describe('fetchThreeWordAddress', () => {
  const online = () => Promise.resolve(true);

  it('is off without a key and asks nothing', async () => {
    const fetchImpl = jest.fn();
    const r = await fetchThreeWordAddress(1, 2, { apiKey: '', fetchImpl, online });
    expect(r).toMatchObject({ ok: false, reason: 'disabled' });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(isW3wEnabled()).toBe(false); // the test environment sets no key
  });

  it('says so offline, without trying', async () => {
    const fetchImpl = jest.fn();
    const r = await fetchThreeWordAddress(1, 2, {
      apiKey: 'k',
      fetchImpl,
      online: () => Promise.resolve(false),
    });
    expect(r).toEqual({ ok: false, reason: 'offline', message: W3W_OFFLINE_MESSAGE });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('asks convert-to-3wa for this one position, the key in a header', async () => {
    const fetchImpl = jest.fn(() => Promise.resolve(okResponse({ words: 'filled.count.soap' })));
    const r = await fetchThreeWordAddress(-41.2865, 174.7762, {
      apiKey: 'secret',
      fetchImpl,
      online,
    });
    expect(r).toEqual({ ok: true, words: 'filled.count.soap' });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/^https:\/\/api\.what3words\.com\/v3\/convert-to-3wa\?/);
    expect(decodeURIComponent(url)).toContain('coordinates=-41.286500,174.776200');
    expect(url).not.toContain('secret');
    expect((init.headers as Record<string, string>)['X-Api-Key']).toBe('secret');
  });

  it('passes on the API’s own error message', async () => {
    const fetchImpl = jest.fn(() =>
      Promise.resolve(okResponse({ error: { code: 'InvalidKey', message: 'Bad key' } }, 401)),
    );
    const r = await fetchThreeWordAddress(1, 2, { apiKey: 'k', fetchImpl, online });
    expect(r).toEqual({ ok: false, reason: 'error', message: 'what3words: Bad key' });
  });

  it('reports a failed request as offline when the connection is gone', async () => {
    let calls = 0;
    const r = await fetchThreeWordAddress(1, 2, {
      apiKey: 'k',
      fetchImpl: jest.fn(() => Promise.reject(new Error('Network request failed'))),
      online: () => Promise.resolve(calls++ === 0),
    });
    expect(r).toMatchObject({ ok: false, reason: 'offline' });
  });
});
