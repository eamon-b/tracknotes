/**
 * The shared-plan page: someone else's plan, read-only, in this browser.
 *
 * Two things matter here. It must not offer to edit what it cannot save — the
 * Stops tab is the editor, and nothing about a plan being read belongs in this
 * browser's storage. And every string on the page came off the wire from an
 * account that is not this one, so the plan's name, its notes and the owner's
 * display name are treated as hostile: they reach the DOM as text, never as
 * markup.
 */

import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { SHARED_PLAN_FILLS, inlinePlanShell } from '../../scripts/lib/plan-shell';
import type { PlanDocument } from '@lib/plan-types';

const ROOT = path.resolve(__dirname, '../..');
const API = 'https://api.example.test';
const TRAIL_ID = 'shared-fixture';
const SHARE_ID = 'abc123';
const ROUTE_ID = 'c_AbCdEfGhIjKlMnOp';
const ROUTE_URL = 'https://photos.example.test/community/v1/route.json';

const $ = (id: string): HTMLElement => {
  const node = document.getElementById(id);
  if (!node) throw new Error(`missing #${id}`);
  return node;
};

const HOSTILE_NAME = '<img src=x onerror="alert(1)">Mallory';
const HOSTILE_NOTE = '<script>alert(2)</script> rang ahead';

function installLeafletStub(): void {
  const singleton: object = new Proxy({}, { get: () => () => singleton });
  (globalThis as unknown as { L: unknown }).L = {
    map: () => singleton,
    tileLayer: () => singleton,
    control: { scale: () => singleton, layers: () => singleton },
    layerGroup: () => singleton,
    polyline: () => singleton,
    divIcon: (opts: unknown) => opts,
    marker: () => singleton,
  };
}

function makeTrail() {
  const points = [0, 10, 20, 30, 40, 50, 60, 70].map(km => ({
    lat: -34 - km / 1000,
    lon: 138 + km / 1000,
    ele: 100,
    dist: km,
  }));
  const wp = (id: string, name: string, type: string, totalDistance: number) => ({
    id,
    name,
    type,
    totalDistance,
    lat: -34 - totalDistance / 1000,
    lon: 138 + totalDistance / 1000,
  });
  return {
    config: { id: TRAIL_ID, name: 'Shared Fixture', shortName: 'Fixture' },
    track: { points, totalDistance: 70, totalAscent: 0, totalDescent: 0 },
    waypoints: [
      wp('w_start', 'Trailhead', 'endpoint', 0),
      wp('w_town', 'Salida', 'town', 30),
      wp('w_end', 'Trail End', 'endpoint', 70),
    ],
  };
}

const sharedDoc = (over: Partial<PlanDocument> = {}): PlanDocument => ({
  id: 'plan-1',
  trailId: TRAIL_ID,
  name: 'Mallory’s walk',
  direction: 'NOBO',
  startDate: '2026-04-01',
  stops: [{ waypointId: 'w_town', km: 30, name: 'Salida', nights: 2, note: HOSTILE_NOTE }],
  updatedAt: '2026-03-01T00:00:00.000Z',
  version: 1,
  ...over,
});

/** What the server and the site answer with, per test. */
let sharedReply: { status: number; body?: unknown } = { status: 200 };
let trailFound = true;
let requests: string[] = [];
/** The plan the reader's own account holds for the trail, if any. */
let accountPlan: PlanDocument | null = null;
/** Methods of the requests to `/v1/plans…`, in order. */
let planCalls: string[] = [];

function installFetchStub(): void {
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const full = String(url);
    requests.push(full);
    if (full.startsWith(`${API}/v1/plans`)) {
      const method = init?.method ?? 'GET';
      planCalls.push(method);
      const body =
        method === 'GET'
          ? {
              plans: accountPlan
                ? [
                    {
                      id: accountPlan.id,
                      trailId: TRAIL_ID,
                      document: accountPlan,
                      shareId: null,
                      updatedAt: accountPlan.updatedAt,
                    },
                  ]
                : [],
              nextCursor: null,
              syncedAt: 'now',
            }
          : (() => {
              const doc = JSON.parse(String(init?.body)) as PlanDocument;
              return { id: doc.id, trailId: TRAIL_ID, document: doc, shareId: null, updatedAt: doc.updatedAt };
            })();
      return {
        ok: true,
        status: 200,
        statusText: '',
        text: async () => JSON.stringify(body),
      } as unknown as Response;
    }
    if (full.startsWith(`${API}/v1/shared/plans/`)) {
      return {
        ok: sharedReply.status >= 200 && sharedReply.status < 300,
        status: sharedReply.status,
        statusText: '',
        text: async () => (sharedReply.body === undefined ? '' : JSON.stringify(sharedReply.body)),
      } as unknown as Response;
    }
    if (full === `${API}/v1/community/routes/${ROUTE_ID}`) {
      return {
        ok: true,
        status: 200,
        statusText: '',
        text: async () =>
          JSON.stringify({ id: ROUTE_ID, name: 'Ridge loop', status: 'unverified', trailUrl: ROUTE_URL }),
      } as unknown as Response;
    }
    if (full === ROUTE_URL) {
      return { ok: true, status: 200, text: async () => JSON.stringify(makeTrail()) } as unknown as Response;
    }
    if (full.includes('/data/generated/')) {
      return {
        ok: trailFound,
        status: trailFound ? 200 : 404,
        json: async () => makeTrail(),
      } as unknown as Response;
    }
    throw new Error(`unexpected fetch ${full}`);
  }) as unknown as typeof fetch;
}

/** Boot the page as Vite assembles it, with `?s=` in the address bar. */
async function boot(search = `?s=${SHARE_ID}`, page = '/shared-plan.html'): Promise<void> {
  const html = inlinePlanShell(
    fs.readFileSync(path.join(ROOT, 'src/web/shared-plan.html'), 'utf8'),
    fs.readFileSync(path.join(ROOT, 'src/web/trails/plan-shell.html'), 'utf8'),
    SHARED_PLAN_FILLS
  );
  document.documentElement.innerHTML = html.replace(/<!DOCTYPE html>/i, '').replace(/<\/?html[^>]*>/gi, '');
  window.history.replaceState({}, '', `${page}${search}`);

  vi.resetModules();
  await import('./shared-plan');
  // The page fetches the plan, then the trail, then boots the viewer — all
  // microtasks here, since both responses are resolved doubles.
  for (let i = 0; i < 12; i++) await Promise.resolve();
}

beforeEach(() => {
  (HTMLCanvasElement.prototype as unknown as { getContext: () => unknown }).getContext = () =>
    new Proxy({}, { get: () => () => ({ addColorStop() {}, width: 0 }) });
  localStorage.clear();
  requests = [];
  trailFound = true;
  accountPlan = null;
  planCalls = [];
  sharedReply = {
    status: 200,
    body: { document: sharedDoc(), trailId: TRAIL_ID, ownerDisplayName: HOSTILE_NAME },
  };
  vi.stubEnv('VITE_API_BASE_URL', API);
  installLeafletStub();
  installFetchStub();
});

const originalConfirm = window.confirm;

afterEach(() => {
  window.confirm = originalConfirm;
  vi.unstubAllEnvs();
  delete (globalThis as { L?: unknown }).L;
});

const linkBrowser = (): void => {
  localStorage.setItem(
    'tracknotes.webSession',
    JSON.stringify({ userId: 'u1', token: 'tok', displayName: 'Robin', expiresAt: null })
  );
};

describe('the shared plan page', () => {
  it('draws the plan it was given, read-only', async () => {
    await boot();

    // The days come from the shared document, not from anything stored here.
    expect($('days-list').textContent).toContain('Salida');
    expect($('days-list').textContent).toContain('+1 rest day at Salida');

    // The editor is gone, not merely inert.
    expect(document.querySelector('.tab-btn[data-tab="stops"]')?.hasAttribute('hidden')).toBe(true);
    expect($('tab-stops').hasAttribute('hidden')).toBe(true);
    // And the class `plan-page.css` hides the Resupply tab's All/None buttons
    // with — the last two controls that would edit a plan this page cannot save.
    expect($('plan-shell').classList.contains('is-readonly')).toBe(true);

    // The header is text, not fields.
    expect(document.getElementById('plan-name-input')).toBeNull();
    expect(document.querySelector('.plan-name-static')?.textContent).toBe('Mallory’s walk');
    expect($('plan-date-group').textContent).toContain('Start:');
    expect(document.getElementById('plan-start-date')).toBeNull();
  });

  it('is not turned away on a narrow screen, and names the trail', async () => {
    // `plan-page.css` stacks the panels under this class; the planner's
    // "needs 900px" notice is not on the page at all.
    expect(fs.readFileSync(path.join(ROOT, 'src/web/shared-plan.html'), 'utf8')).toContain('class="shared-plan-page"');
    await boot();
    expect(document.getElementById('small-screen-msg')).toBeNull();
    expect($('plan-loading').hidden).toBe(true);
    expect($('trail-title').textContent).toBe('Shared Fixture');
  });

  it('shows the zero days before day 1 in the header and above the days', async () => {
    sharedReply = {
      status: 200,
      body: { document: sharedDoc({ startZeroDays: 1.5 }), trailId: TRAIL_ID, ownerDisplayName: HOSTILE_NAME },
    };
    await boot();
    expect($('plan-date-group').textContent).toContain('1.5 zero days before day 1');
    expect(document.getElementById('plan-start-zero-days')).toBeNull();
    expect(document.querySelector('.days-start-zero')?.textContent).toBe('1.5 zero days before day 1');
    // Day 1 is a day after the 1 April start: the half day is spent on its own date.
    expect(document.querySelector('.day-card-date')?.textContent).toContain('2 Apr');
  });

  it('says whose plan it is, and offers the app link', async () => {
    await boot();

    expect($('shared-by').textContent).toBe(`Shared by ${HOSTILE_NAME}`);
    expect(($('open-in-app') as HTMLAnchorElement).hidden).toBe(false);
    expect(($('open-in-app') as HTMLAnchorElement).getAttribute('href')).toBe(`tracknotes://plan/${SHARE_ID}`);
    // Not linked, so there is nowhere to copy it to.
    expect($('copy-to-plans').hidden).toBe(true);
  });

  it('treats the owner’s name and notes as text, never as markup', async () => {
    await boot();

    // The name went in as text: the tag is shown, not run.
    expect(document.querySelector('img')).toBeNull();
    expect($('shared-by').textContent).toContain('<img src=x');

    expect($('days-list').querySelector('script')).toBeNull();
    expect($('days-list').innerHTML).toContain('&lt;script&gt;');
    expect($('days-list').textContent).toContain('rang ahead');
  });

  it('writes nothing to this browser', async () => {
    await boot();

    // The pace and hours stay live (another pace is a way of reading a plan),
    // but using them must not save anything either.
    const pace = $('plan-pace') as HTMLSelectElement;
    pace.value = 'slow';
    pace.dispatchEvent(new Event('change'));
    const hours = $('plan-daily-hours') as HTMLInputElement;
    hours.value = '11';
    hours.dispatchEvent(new Event('change'));
    expect(hours.value).toBe('11');

    expect(localStorage.getItem(`trail-plan-doc-${TRAIL_ID}`)).toBeNull();
    expect(localStorage.length).toBe(0);
    // Not even the view preference the editable planner keeps per trail.
    expect(localStorage.getItem(`trail-plan-ui-${TRAIL_ID}`)).toBeNull();
  });

  it('reads the reader’s own pace and hours, and leaves them as they were', async () => {
    // The reader's prefs for their own plan of the same trail.
    const own = JSON.stringify({ showAllWaypoints: true, pace: 'fast', dailyHours: 6 });
    localStorage.setItem(`trail-plan-ui-${TRAIL_ID}`, own);
    await boot();

    const pace = $('plan-pace') as HTMLSelectElement;
    const hours = $('plan-daily-hours') as HTMLInputElement;
    expect(pace.value).toBe('fast');
    expect(hours.value).toBe('6');

    pace.value = 'slow';
    pace.dispatchEvent(new Event('change'));
    hours.value = '12';
    hours.dispatchEvent(new Event('change'));

    expect(localStorage.getItem(`trail-plan-ui-${TRAIL_ID}`)).toBe(own);
  });

  it('has no sync arm of its own', async () => {
    await boot();

    // `initPlanSync` never runs in read-only mode, so the controls it would
    // have claimed are still sitting there hidden and unwired.
    expect(($('sync-btn') as HTMLButtonElement).hidden).toBe(true);
    expect(($('share-btn') as HTMLButtonElement).hidden).toBe(true);
    expect(requests.filter(url => url.includes('/v1/plans'))).toHaveLength(0);
  });

  it('offers to copy the plan once this browser is linked', async () => {
    localStorage.setItem(
      'tracknotes.webSession',
      JSON.stringify({ userId: 'u1', token: 'tok', displayName: 'Robin', expiresAt: null })
    );
    await boot();

    expect($('copy-to-plans').hidden).toBe(false);
  });

  it('copies the plan as a new plan of the reader’s, beside one kept only in this browser (#400)', async () => {
    linkBrowser();
    // Made before this browser was linked: the account has never seen it.
    const local = sharedDoc({ id: 'mine', name: 'My own walk', updatedAt: '2026-05-01T00:00:00.000Z' });
    localStorage.setItem(`trail-plan-doc-${TRAIL_ID}`, JSON.stringify(local));
    const asked: string[] = [];
    window.confirm = (message?: string) => {
      asked.push(String(message));
      return false;
    };
    await boot();

    const button = $('copy-to-plans') as HTMLButtonElement;
    button.click();
    for (let i = 0; i < 12; i++) await Promise.resolve();

    // Nothing is replaced, so there is nothing to ask.
    expect(asked).toHaveLength(0);
    expect(planCalls).toEqual(['GET', 'PUT']);
    const active = JSON.parse(localStorage.getItem(`trail-plan-doc-${TRAIL_ID}`)!) as PlanDocument;
    expect(active.id).not.toBe('mine');
    expect(active.id).not.toBe('plan-1');
    expect(active.name).toBe('Mallory’s walk');
    expect(active.stops.map(stop => stop.name)).toEqual(['Salida']);
    const others = JSON.parse(localStorage.getItem(`trail-plan-others-${TRAIL_ID}`)!) as PlanDocument[];
    // The active plan keeps a copy among the others too (#400 review).
    expect(others.filter(plan => plan.id !== active.id)).toEqual([local]);
  });

  it('keeps a plan from before the day planner, listed beside the copy, rather than hiding it', async () => {
    linkBrowser();
    localStorage.setItem(
      `trail-plan-${TRAIL_ID}`,
      JSON.stringify({ name: 'My old walk', startDate: null, stops: [{ km: 45, name: 'High Hut', nights: 1 }] })
    );
    await boot();

    ($('copy-to-plans') as HTMLButtonElement).click();
    for (let i = 0; i < 12; i++) await Promise.resolve();

    const active = JSON.parse(localStorage.getItem(`trail-plan-doc-${TRAIL_ID}`)!) as PlanDocument;
    expect(active.name).toBe('Mallory’s walk');
    const others = (JSON.parse(localStorage.getItem(`trail-plan-others-${TRAIL_ID}`) ?? '[]') as PlanDocument[]).filter(
      plan => plan.id !== active.id
    );
    expect(others.map(plan => plan.name)).toEqual(['My old walk']);
    expect(others[0].stops.map(stop => stop.km)).toEqual([45]);
  });

  it('names the copy apart from a plan of the same name, and leaves the account’s plan alone', async () => {
    linkBrowser();
    accountPlan = sharedDoc({ id: 'theirs-already', name: 'Mallory’s walk' });
    await boot();

    const button = $('copy-to-plans') as HTMLButtonElement;
    button.click();
    for (let i = 0; i < 12; i++) await Promise.resolve();

    expect(planCalls).toEqual(['GET', 'PUT']);
    expect(requests.some(url => url.endsWith('/v1/plans/theirs-already'))).toBe(false);
    const active = JSON.parse(localStorage.getItem(`trail-plan-doc-${TRAIL_ID}`)!) as PlanDocument;
    expect(active.name).toBe('Mallory’s walk 2');
  });

  it('fetches the trail relative to the page, so a sub-path deployment works', async () => {
    await boot(`?s=${SHARE_ID}`, '/tracknotes/shared-plan.html');
    expect(requests).toContain(`${window.location.origin}/tracknotes/data/generated/${TRAIL_ID}.json`);
  });

  it('says so when the link is no longer shared', async () => {
    sharedReply = { status: 404, body: { error: { code: 'not_found', message: 'nope' } } };
    await boot();

    expect($('plan-missing').hidden).toBe(false);
    expect($('plan-missing-detail').textContent).toMatch(/no longer shared/);
    expect($('plan-shell').hidden).toBe(true);
  });

  it('refuses a document it cannot read, rather than drawing it', async () => {
    sharedReply = {
      status: 200,
      body: {
        // `stops` is the plan; a string where the array should be would sort
        // into nonsense several renders away from the cause.
        document: { ...sharedDoc(), stops: 'Salida, High Hut' },
        trailId: TRAIL_ID,
        ownerDisplayName: HOSTILE_NAME,
      },
    };
    await boot();

    expect($('plan-missing').hidden).toBe(false);
    expect($('plan-missing-detail').textContent).toMatch(/cannot read|can read/);
    expect($('plan-shell').hidden).toBe(true);
    // Nothing of it reached the page, the trail fetch included.
    expect($('days-list').textContent).not.toContain('Salida');
    expect(requests.some(url => url.includes('/data/generated/'))).toBe(false);
  });

  it('draws a plan on a community route from the route’s public copy, with no copy button', async () => {
    linkBrowser();
    sharedReply = {
      status: 200,
      body: { document: sharedDoc({ trailId: ROUTE_ID }), trailId: ROUTE_ID, ownerDisplayName: 'Robin' },
    };
    await boot();

    expect($('plan-missing').hidden).toBe(true);
    expect(requests).toContain(ROUTE_URL);
    expect(requests.some(url => url.includes('/data/generated/'))).toBe(false);
    expect($('days-list').textContent).toContain('Salida');
    // This site has no plan page for a route to copy the plan onto.
    expect($('copy-to-plans').hidden).toBe(true);
  });

  it('says so when this site does not carry the trail', async () => {
    trailFound = false;
    await boot();

    expect($('plan-missing').hidden).toBe(false);
    expect($('plan-missing-detail').textContent).toBe('This plan is for a trail this site does not have.');
  });

  it('does not blame the plan for a trail that failed to download', async () => {
    const working = globalThis.fetch;
    globalThis.fetch = (async (url: string) => {
      if (String(url).includes('/data/generated/')) throw new TypeError('Failed to fetch');
      return working(url);
    }) as unknown as typeof fetch;
    await boot();

    expect($('plan-missing').hidden).toBe(false);
    expect($('plan-missing-title').textContent).toBe('Could not load this plan');
    expect($('plan-missing-detail').textContent).toContain('Check your connection');
  });

  it('asks for a link when there is none', async () => {
    await boot('');

    expect($('plan-missing').hidden).toBe(false);
    expect($('plan-missing-title').textContent).toBe('No plan link');
    expect(requests).toHaveLength(0);
  });
});
