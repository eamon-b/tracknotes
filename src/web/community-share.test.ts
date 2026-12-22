/**
 * The upload page's "Share with the community" step, driven through jsdom on
 * the real upload.html: hidden without an API, the link form for an unlinked
 * browser, live checks gating the button, and a submit that sends the trail
 * (plus the GPX as base64) and links to the new route's page.
 */

import 'fake-indexeddb/auto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { importGpx } from '@lib/gpx-import';
import type { ProcessedTrail } from '@lib/trail-types';
import { closeImportedTrailsDb } from './imported-trails-db';

const ROOT = path.resolve(__dirname, '../..');
const GPX = fs.readFileSync(path.join(ROOT, 'data/trails/cape_to_cape/Cape_to_Cape_Track.gpx'), 'utf8');

function loadUploadPage(): void {
  const html = fs.readFileSync(path.join(ROOT, 'src/web/upload.html'), 'utf8');
  document.documentElement.innerHTML = html.replace(/<!DOCTYPE html>/i, '').replace(/<\/?html[^>]*>/gi, '');
  window.history.replaceState({}, '', '/upload.html');
}

function chooseFile(name: string, text: string): void {
  const input = document.getElementById('file-input') as HTMLInputElement;
  Object.defineProperty(input, 'files', {
    value: [new File([text], name, { type: 'application/gpx+xml' })],
    configurable: true,
  });
  input.dispatchEvent(new Event('change'));
}

async function flush(): Promise<void> {
  for (let round = 0; round < 8; round++) {
    for (let i = 0; i < 60; i++) await Promise.resolve();
    await new Promise(resolve => setTimeout(resolve, 0));
  }
}

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => {
  const node = document.getElementById(id);
  if (!node) throw new Error(`missing #${id}`);
  return node as T;
};

async function importAndSave(): Promise<void> {
  await import('./upload');
  chooseFile('Cape_to_Cape_Track.gpx', GPX);
  await flush();
  $('save-btn').click();
  await flush();
}

/**
 * The share module is imported lazily; wait for it to open the panel.
 *
 * Bounded by wall-clock time, not a number of polls: on a loaded machine the
 * import alone can take longer than 2 s, and a wait that gave up then failed the
 * test and left the import to land in the next one, binding a second controller
 * to that test's page (#251).
 */
async function waitForPanel(): Promise<void> {
  const deadline = Date.now() + 15_000;
  while ($('community-share').hidden && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

beforeEach(async () => {
  vi.resetModules();
  await closeImportedTrailsDb();
  window.requestAnimationFrame = (cb: FrameRequestCallback) => {
    cb(0);
    return 0;
  };
  Element.prototype.scrollIntoView = () => {};
  if (typeof Blob.prototype.text !== 'function') {
    Blob.prototype.text = function (this: Blob) {
      return new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error);
        reader.readAsText(this);
      });
    };
  }
  window.localStorage.clear();
  loadUploadPage();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('upload.html community share', () => {
  it('stays hidden in a build without an API', async () => {
    vi.stubEnv('VITE_API_BASE_URL', '');
    await importAndSave();
    expect($('saved').hidden).toBe(false);
    expect($('community-share').hidden).toBe(true);
  });

  it('asks an unlinked browser to link first', async () => {
    vi.stubEnv('VITE_API_BASE_URL', 'https://api.example.test');
    await importAndSave();
    await waitForPanel();
    expect($('community-share').hidden).toBe(false);
    expect($('community-form').hidden).toBe(true);
    expect($('community-link').textContent).toContain('Link this browser');
  });

  it('gates submit on the checks and the rights box, then submits', async () => {
    vi.stubEnv('VITE_API_BASE_URL', 'https://api.example.test');
    window.localStorage.setItem(
      'tracknotes.webSession',
      JSON.stringify({ userId: 'u1', token: 'tok', displayName: 'Robin', expiresAt: null })
    );
    const calls: Array<{ url: string; init: RequestInit }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        calls.push({ url, init });
        return {
          ok: true,
          status: 201,
          statusText: '',
          text: async () => JSON.stringify({ id: 'c_abcdefghijklmnop' }),
        };
      })
    );

    await importAndSave();
    await waitForPanel();
    expect($('community-form').hidden).toBe(false);
    expect($('community-identity').textContent).toContain('Robin');
    expect($<HTMLInputElement>('community-name').value).toBe('Cape to Cape Track');

    const submit = $<HTMLButtonElement>('community-submit');
    // Empty description: the metadata check fails.
    expect(submit.disabled).toBe(true);
    expect($('community-checks').textContent).toMatch(/Fail/);

    const desc = $<HTMLTextAreaElement>('community-description');
    desc.value = 'Coastal walk from Cape Naturaliste to Cape Leeuwin along the Leeuwin-Naturaliste ridge.';
    desc.dispatchEvent(new Event('input'));
    const country = $<HTMLSelectElement>('community-country');
    country.value = 'AU';
    country.dispatchEvent(new Event('change'));
    const state = $<HTMLSelectElement>('community-state');
    state.value = 'WA';
    state.dispatchEvent(new Event('change'));
    await new Promise(resolve => setTimeout(resolve, 300));
    expect(submit.disabled).toBe(true); // rights not confirmed

    const rights = $<HTMLInputElement>('community-rights');
    rights.checked = true;
    rights.dispatchEvent(new Event('change'));
    expect($('community-checks').textContent ?? '', 'checks').not.toMatch(/^Fail/);
    expect(submit.disabled).toBe(false);

    $<HTMLFormElement>('community-form').dispatchEvent(new Event('submit', { cancelable: true }));
    await flush();

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://api.example.test/v1/community/routes');
    const body = JSON.parse(String(calls[0].init.body));
    expect(body).toMatchObject({ country: 'AU', state: 'WA', rightsConfirmed: true, credit: null });
    expect(typeof body.gpxBase64).toBe('string');
    expect(body.trail.track.points.length).toBeGreaterThan(20);
    expect($('community-done').hidden).toBe(false);
    expect($<HTMLAnchorElement>('community-done-link').getAttribute('href')).toBe(
      './community-route.html?id=c_abcdefghijklmnop'
    );
  });

  it('shows the server checks on a 422', async () => {
    vi.stubEnv('VITE_API_BASE_URL', 'https://api.example.test');
    window.localStorage.setItem(
      'tracknotes.webSession',
      JSON.stringify({ userId: 'u1', token: 'tok', displayName: 'Robin', expiresAt: null })
    );
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: false,
        status: 422,
        statusText: '',
        text: async () =>
          JSON.stringify({
            error: { code: 'checks_failed', message: 'Checks failed' },
            checks: [{ id: 'duplicate', level: 'fail', message: 'Server says duplicate-ish' }],
          }),
      }))
    );
    await importAndSave();
    await waitForPanel();
    const desc = $<HTMLTextAreaElement>('community-description');
    desc.value = 'Coastal walk from Cape Naturaliste to Cape Leeuwin along the ridge.';
    desc.dispatchEvent(new Event('input'));
    const country = $<HTMLSelectElement>('community-country');
    country.value = 'AU';
    country.dispatchEvent(new Event('change'));
    const rights = $<HTMLInputElement>('community-rights');
    rights.checked = true;
    rights.dispatchEvent(new Event('change'));

    // Submitted inside the description's check debounce: the run still pending
    // from typing must not land after the 422 and replace the server's list.
    $<HTMLFormElement>('community-form').dispatchEvent(new Event('submit', { cancelable: true }));
    await flush();
    const { CHECK_DEBOUNCE_MS } = await import('./community-share');
    await new Promise(resolve => setTimeout(resolve, CHECK_DEBOUNCE_MS + 50));
    expect($('community-checks').textContent).toContain('Server says duplicate-ish');
    expect($('community-error').hidden).toBe(false);
    expect($('community-done').hidden).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// The panel driven directly (no upload flow): resets, linking, the GPX choice
// and the server's error wording.
// ---------------------------------------------------------------------------

describe('initCommunityShare', () => {
  const SESSION = { userId: 'u1', token: 'tok', displayName: 'Robin', expiresAt: null };

  // Importing the 4,935-point Cape to Cape GPX is most of a test's CPU time, so
  // it is done once and each test gets its own copy (#251).
  let imported: ProcessedTrail;
  beforeAll(() => {
    imported = importGpx(GPX).trail;
  });

  async function openPanel(gpxText: string | null = GPX) {
    vi.stubEnv('VITE_API_BASE_URL', 'https://api.example.test');
    const checks = await import('@lib/community-checks');
    const spy = vi.spyOn(checks, 'runCommunityChecks');
    const { initCommunityShare } = await import('./community-share');
    const share = initCommunityShare();
    const trail = structuredClone(imported);
    share.open({ trail, name: 'Route A', gpxText });
    return { share, trail, spy };
  }

  function fillIn(): void {
    const desc = $<HTMLTextAreaElement>('community-description');
    desc.value = 'Coastal walk from Cape Naturaliste to Cape Leeuwin along the ridge.';
    desc.dispatchEvent(new Event('input'));
    $<HTMLInputElement>('community-credit').value = 'Recorded by me';
    const country = $<HTMLSelectElement>('community-country');
    country.value = 'AU';
    country.dispatchEvent(new Event('change'));
    const state = $<HTMLSelectElement>('community-state');
    state.value = 'WA';
    state.dispatchEvent(new Event('change'));
    const rights = $<HTMLInputElement>('community-rights');
    rights.checked = true;
    rights.dispatchEvent(new Event('change'));
  }

  function submitForm(): void {
    $<HTMLFormElement>('community-form').dispatchEvent(new Event('submit', { cancelable: true }));
  }

  function stubSubmit(status: number, body: unknown): Array<{ url: string; init: RequestInit }> {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        calls.push({ url, init });
        return {
          ok: status < 300,
          status,
          statusText: '',
          text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
        };
      })
    );
    return calls;
  }

  beforeEach(() => {
    window.localStorage.setItem('tracknotes.webSession', JSON.stringify(SESSION));
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("prefills the region from the coordinates and sends the hiker's choice", async () => {
    const calls = stubSubmit(201, { id: 'c_abcdefghijklmnop' });
    await openPanel();
    expect($<HTMLSelectElement>('community-country').value).toBe('AU');
    expect($<HTMLSelectElement>('community-state').value).toBe('WA');
    expect($('community-region-note').hidden).toBe(false);

    const desc = $<HTMLTextAreaElement>('community-description');
    desc.value = 'Coastal walk from Cape Naturaliste to Cape Leeuwin along the ridge.';
    desc.dispatchEvent(new Event('input'));
    const state = $<HTMLSelectElement>('community-state');
    state.value = 'SA';
    state.dispatchEvent(new Event('change'));
    // The hiker's own pick now: the note no longer says it came from the coordinates.
    expect($('community-region-note').hidden).toBe(true);
    const rights = $<HTMLInputElement>('community-rights');
    rights.checked = true;
    rights.dispatchEvent(new Event('change'));
    await new Promise(resolve => setTimeout(resolve, 300)); // the debounced checks
    submitForm();
    await flush();
    const sent = JSON.parse(String(calls[0].init.body)) as { country: string; state: string | null };
    expect(sent).toMatchObject({ country: 'AU', state: 'SA' });
  });

  it('opens blank for the next route after sharing one', async () => {
    stubSubmit(201, { id: 'c_abcdefghijklmnop' });
    const { share, trail } = await openPanel();
    fillIn();
    await new Promise(resolve => setTimeout(resolve, 300)); // the debounced checks
    expect($<HTMLButtonElement>('community-submit').disabled).toBe(false);
    submitForm();
    await flush();
    expect($('community-done').hidden).toBe(false);

    share.open({ trail, name: 'Route B', gpxText: GPX });
    expect($<HTMLInputElement>('community-name').value).toBe('Route B');
    expect($<HTMLTextAreaElement>('community-description').value).toBe('');
    expect($<HTMLInputElement>('community-credit').value).toBe('');
    expect($<HTMLInputElement>('community-rights').checked).toBe(false);
    // The region is the new route's, prefilled from its coordinates.
    expect($<HTMLSelectElement>('community-country').value).toBe('AU');
    expect($<HTMLSelectElement>('community-state').value).toBe('WA');
    expect($('community-region-note').hidden).toBe(false);
    expect($<HTMLInputElement>('community-include-gpx').checked).toBe(true);
    expect($('community-done').hidden).toBe(true);
    expect($('community-form').hidden).toBe(false);
    expect($<HTMLButtonElement>('community-submit').disabled).toBe(true);
    // The check list is the new route's (its description is empty again).
    expect($('community-checks').textContent).toMatch(/Fail/);
  });

  it('keeps what was typed when the same import is saved again under another name', async () => {
    const { share, trail } = await openPanel();
    fillIn();
    share.open({ trail, name: 'Route A, renamed', gpxText: GPX });
    expect($<HTMLInputElement>('community-name').value).toBe('Route A, renamed');
    expect($<HTMLTextAreaElement>('community-description').value).toMatch(/^Coastal walk/);
    expect($<HTMLInputElement>('community-credit').value).toBe('Recorded by me');
    expect($<HTMLInputElement>('community-rights').checked).toBe(true);
    expect($<HTMLButtonElement>('community-submit').disabled).toBe(false);

    // A route name of the hiker's own is left alone.
    $<HTMLInputElement>('community-name').value = 'My public name';
    share.open({ trail, name: 'Third', gpxText: GPX });
    expect($<HTMLInputElement>('community-name').value).toBe('My public name');
  });

  it('checks and sends the GPX text, and leaves it out when unticked', async () => {
    const calls = stubSubmit(201, { id: 'c_abcdefghijklmnop' });
    const { spy } = await openPanel();
    expect(spy.mock.calls.at(-1)![1].gpxText).toBe(GPX);

    fillIn();
    const include = $<HTMLInputElement>('community-include-gpx');
    include.checked = false;
    include.dispatchEvent(new Event('change'));
    expect(spy.mock.calls.at(-1)![1].gpxText).toBeUndefined();

    submitForm();
    await flush();
    const body = JSON.parse(String(calls[0].init.body));
    expect(body.gpxBase64).toBeUndefined();
    expect(spy.mock.calls.at(-1)![1].gpxText).toBeUndefined();
  });

  it('includes the GPX by default', async () => {
    const calls = stubSubmit(201, { id: 'c_abcdefghijklmnop' });
    const { spy } = await openPanel();
    fillIn();
    submitForm();
    await flush();
    expect(typeof JSON.parse(String(calls[0].init.body)).gpxBase64).toBe('string');
    expect(spy.mock.calls.at(-1)![1].gpxText).toBe(GPX);
  });

  it('hides the GPX choice when there is no file text', async () => {
    await openPanel(null);
    expect($('community-include-gpx-field').hidden).toBe(true);
  });

  it('shows the server’s wording for a 429, with a fallback', async () => {
    stubSubmit(429, {
      error: { code: 'rate_limited', message: 'Too many share attempts today (at most 30). Try again tomorrow.' },
    });
    await openPanel();
    fillIn();
    submitForm();
    await flush();
    expect($('community-error').textContent).toBe('Too many share attempts today (at most 30). Try again tomorrow.');

    stubSubmit(429, '');
    submitForm();
    await flush();
    expect($('community-error').textContent).toBe(
      'You have reached today’s limit for sharing routes. Try again tomorrow.'
    );
  });

  it('shows the server’s wording for a 409 and a 413', async () => {
    stubSubmit(409, { error: { code: 'duplicate', message: 'This exact track has been shared before' } });
    await openPanel();
    fillIn();
    submitForm();
    await flush();
    expect($('community-error').textContent).toBe('This exact track has been shared before');

    stubSubmit(413, { error: { code: 'gpx_too_large', message: 'The GPX file must be at most 5242880 bytes' } });
    submitForm();
    await flush();
    expect($('community-error').textContent).toBe('The GPX file must be at most 5242880 bytes');
  });

  it('links a 409 duplicate to the caller’s own route when the server names it', async () => {
    stubSubmit(409, {
      error: { code: 'duplicate', message: 'This exact track has been shared before' },
      existingId: 'c_abcdefghijklmnop',
    });
    await openPanel();
    fillIn();
    submitForm();
    await flush();
    const error = $('community-error');
    expect(error.hidden).toBe(false);
    expect(error.textContent).toContain('This exact track has been shared before.');
    const link = error.querySelector('a')!;
    expect(link.getAttribute('href')).toBe('./community-route.html?id=c_abcdefghijklmnop');
    expect(link.textContent).toBe('Open your route');

    // Without an id (someone else's route) it stays plain text.
    stubSubmit(409, { error: { code: 'duplicate', message: 'This exact track has been shared before' } });
    submitForm();
    await flush();
    expect(error.querySelector('a')).toBeNull();
  });

  it('uses the session the link form produced when storage refuses to keep it', async () => {
    window.localStorage.clear();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit = {}) => ({
        ok: true,
        status: 201,
        statusText: '',
        text: async () =>
          JSON.stringify(
            init.method === 'POST'
              ? { userId: 'u9', token: 'tok_linked', displayName: 'Sam', expiresAt: null }
              : { devices: [] }
          ),
      }))
    );
    await openPanel();
    expect($('community-form').hidden).toBe(true);
    // Storage accepts the write but never gives it back (as a partitioned or
    // ephemeral store can): the page must not re-read it.
    vi.spyOn(Storage.prototype, 'getItem').mockReturnValue(null);
    const link = $('community-link');
    link.querySelector<HTMLInputElement>('input[type="text"]')!.value = 'AB2D3F4G';
    link.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await flush();
    expect($('community-form').hidden).toBe(false);
    expect($('community-identity').textContent).toContain('Sam');
  });

  it('shows the storage error when the link cannot be kept', async () => {
    window.localStorage.clear();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit = {}) => ({
        ok: true,
        status: 201,
        statusText: '',
        text: async () =>
          JSON.stringify(
            init.method === 'POST'
              ? { userId: 'u9', token: 'tok_linked', displayName: 'Sam', expiresAt: null }
              : { devices: [] }
          ),
      }))
    );
    await openPanel();
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    const link = $('community-link');
    link.querySelector<HTMLInputElement>('input[type="text"]')!.value = 'AB2D3F4G';
    link.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await flush();
    expect($('community-form').hidden).toBe(true);
    expect(link.querySelector('[data-role="error"]')!.textContent).toContain('blocks site storage');
  });
});

describe('the licence lines under the rights tick', () => {
  it('link the terms and the privacy policy in the shared wording', async () => {
    const { renderContributionLicence } = await import('./community-ui');
    const el = $('community-licence');
    renderContributionLicence(el, 'sharing', 'this route');
    expect(el.textContent).toBe(
      'By sharing, you release this route into the public domain (CC0) and agree to the terms of service.' +
        ' The privacy policy says what is stored and who can see it.'
    );
    const links = [...el.querySelectorAll('a')].map(a => [a.textContent, a.getAttribute('href'), a.rel]);
    expect(links).toEqual([
      ['terms of service', 'https://tracknotes.info/terms.html', 'noopener'],
      ['privacy policy', 'https://tracknotes.info/privacy.html', 'noopener'],
    ]);
  });
});
