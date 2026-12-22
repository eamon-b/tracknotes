/**
 * The planner's sync arm, driven through the real page in jsdom.
 *
 * The question these ask is not "does the client send the right JSON" —
 * `src/web/api/plans.test.ts` does that — but "does a plan being edited in a
 * browser end up on the server exactly once per settled edit, and does the
 * page tell the truth about what happened". So they boot the shipped plan
 * markup with `VITE_API_BASE_URL` stubbed and a scripted `fetch`, and then
 * press the buttons.
 *
 *   hand-checked track — 8 points, one every 10 km, flat
 *   waypoints: Trailhead 0, Camp One 10, Salida 30, High Hut 45, Trail End 70
 */

import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { BUNDLED_PLAN_FILLS, inlinePlanShell } from '../../../scripts/lib/plan-shell';
import type { PlanDocument } from '@lib/plan-types';

const ROOT = path.resolve(__dirname, '../../..');
const TRAIL_ID = 'sync-fixture';
const API = 'https://api.example.test';

const $ = (id: string): HTMLElement => {
  const node = document.getElementById(id);
  if (!node) throw new Error(`missing #${id}`);
  return node;
};

// ---------------------------------------------------------------------------
// The least Leaflet the viewer needs
// ---------------------------------------------------------------------------

function installLeafletStub(): void {
  const layer = (): object => new Proxy({}, { get: () => () => layerSingleton });
  const layerSingleton: object = new Proxy({}, { get: () => () => layerSingleton });
  const L = {
    map: () => layerSingleton,
    tileLayer: layer,
    control: { scale: layer, layers: layer },
    layerGroup: layer,
    polyline: layer,
    divIcon: (opts: unknown) => opts,
    marker: () => layerSingleton,
  };
  (globalThis as unknown as { L: unknown }).L = L;
}

// ---------------------------------------------------------------------------
// The scripted server
// ---------------------------------------------------------------------------

interface Recorded {
  method: string;
  path: string;
  body: unknown;
  authorization: string | undefined;
}

interface Reply {
  status: number;
  body?: unknown;
}

let requests: Recorded[] = [];
/** Answers one request; `null` means "throw, as a dead network does". */
let handler: (req: Recorded) => Reply | null;
/** Times the page asked to reload (to open another of the trail's plans). */
let reloads = 0;
/** Hold a `PUT` open this long, so a test can press Share while one is in the air. */
let putDelayMs = 0;

function installFetchStub(): void {
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const full = String(url);
    expect(full.startsWith(API)).toBe(true);
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const req: Recorded = {
      method: init?.method ?? 'GET',
      path: full.slice(API.length),
      body: init?.body === undefined || init?.body === null ? undefined : JSON.parse(String(init.body)),
      authorization: headers.Authorization,
    };
    requests.push(req);
    if (req.method === 'PUT' && putDelayMs > 0) {
      await new Promise(resolve => setTimeout(resolve, putDelayMs));
    }
    const reply = handler(req);
    if (!reply) throw new TypeError('Failed to fetch');
    return {
      ok: reply.status >= 200 && reply.status < 300,
      status: reply.status,
      statusText: '',
      text: async () => (reply.body === undefined ? '' : JSON.stringify(reply.body)),
    } as unknown as Response;
  }) as unknown as typeof fetch;
}

const putsOf = (): Recorded[] => requests.filter(r => r.method === 'PUT');

/** The plan entry the server would return for a document. */
const entryFor = (document: PlanDocument, updatedAt: string) => ({
  id: document.id,
  trailId: document.trailId,
  document: { ...document, updatedAt },
  shareId: null,
  updatedAt,
});

/**
 * A server holding `stored` (set it to what the phone has written), accepting
 * every PUT. The `let` is read on each request, so a test can change what the
 * account holds part-way through.
 */
function serverHolding(get: () => PlanDocument | null): (req: Recorded) => Reply {
  return req => {
    if (req.method === 'GET' && req.path.startsWith('/v1/plans?')) {
      const held = get();
      return {
        status: 200,
        body: {
          plans: held ? [entryFor(held, held.updatedAt)] : [],
          nextCursor: null,
          syncedAt: 'now',
        },
      };
    }
    if (req.method === 'PUT') {
      return { status: 200, body: entryFor(req.body as PlanDocument, '2026-07-01T10:00:00.000Z') };
    }
    throw new Error(`unscripted ${req.method} ${req.path}`);
  };
}

/** The default server: no plan stored, every PUT accepted. */
function plainServer(stamp = '2026-07-01T10:00:00.000Z'): (req: Recorded) => Reply {
  return req => {
    if (req.method === 'GET' && req.path.startsWith('/v1/plans?')) {
      return { status: 200, body: { plans: [], nextCursor: null, syncedAt: stamp } };
    }
    if (req.method === 'PUT') {
      return { status: 200, body: entryFor(req.body as PlanDocument, stamp) };
    }
    throw new Error(`unscripted ${req.method} ${req.path}`);
  };
}

// ---------------------------------------------------------------------------
// Fixture and boot
// ---------------------------------------------------------------------------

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
    config: { id: TRAIL_ID, name: 'Sync Fixture', shortName: 'Fixture' },
    track: { points, totalDistance: 70, totalAscent: 0, totalDescent: 0 },
    waypoints: [
      wp('w_start', 'Trailhead', 'endpoint', 0),
      wp('w_camp1', 'Camp One', 'campsite', 10),
      wp('w_town', 'Salida', 'town', 30),
      wp('w_hut', 'High Hut', 'hut', 45),
      wp('w_end', 'Trail End', 'endpoint', 70),
    ],
  };
}

/** A plan for the fixture trail as the server might hold it. */
const serverDoc = (over: Partial<PlanDocument> = {}): PlanDocument => ({
  id: 'plan-server',
  trailId: TRAIL_ID,
  name: 'From the phone',
  direction: 'NOBO',
  startDate: '2026-09-09',
  stops: [{ waypointId: 'w_hut', km: 45, name: 'High Hut', nights: 1 }],
  updatedAt: '2099-01-01T00:00:00.000Z',
  version: 1,
  ...over,
});

const linkedSession = (): void => {
  localStorage.setItem(
    'tracknotes.webSession',
    JSON.stringify({ userId: 'u1', token: 'tok_secret', displayName: 'Robin', expiresAt: null })
  );
};

async function boot(trailId = TRAIL_ID): Promise<void> {
  const html = inlinePlanShell(
    fs.readFileSync(path.join(ROOT, 'src/web/trails/plan-template.html'), 'utf8'),
    fs.readFileSync(path.join(ROOT, 'src/web/trails/plan-shell.html'), 'utf8'),
    BUNDLED_PLAN_FILLS
  );
  document.documentElement.innerHTML = html.replace(/<!DOCTYPE html>/i, '').replace(/<\/?html[^>]*>/gi, '');

  vi.resetModules();
  // The page reloads to change plans (#400); jsdom cannot, so it is counted.
  const { planPage } = await import('./plan-reload');
  reloads = 0;
  planPage.reload = () => {
    reloads += 1;
  };
  const { initPlanViewer } = await import('./plan-viewer');
  await initPlanViewer(trailId, makeTrail() as never);
  // The boot read happens after the first render; let it and its follow-up land.
  await vi.advanceTimersByTimeAsync(0);
}

/** Tick a place on the Stops tab. */
function clickStop(name: string): void {
  const item = [...$('stops-list').querySelectorAll<HTMLElement>('.stop-item')].find(
    el => (el.querySelector('.stop-name')?.textContent ?? '').trim() === name
  );
  if (!item) throw new Error(`no stop row for ${name}`);
  item.querySelector<HTMLElement>('.stop-row')!.click();
}

const openStopsTab = (): void => {
  document.querySelector<HTMLButtonElement>('.tab-btn[data-tab="stops"]')!.click();
};

/** Let the 800 ms debounce fire and every request it starts settle. */
const settle = async (): Promise<void> => {
  await vi.advanceTimersByTimeAsync(900);
  await vi.advanceTimersByTimeAsync(0);
};

const storedPlan = (): PlanDocument =>
  JSON.parse(localStorage.getItem(`trail-plan-doc-${TRAIL_ID}`) ?? '{}') as PlanDocument;

beforeEach(() => {
  (HTMLCanvasElement.prototype as unknown as { getContext: () => unknown }).getContext = () =>
    new Proxy({}, { get: () => () => ({ addColorStop() {}, width: 0 }) });
  localStorage.clear();
  requests = [];
  handler = plainServer();
  putDelayMs = 0;
  vi.useFakeTimers();
  vi.stubEnv('VITE_API_BASE_URL', API);
  installLeafletStub();
  installFetchStub();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  delete (globalThis as { L?: unknown }).L;
});

// ---------------------------------------------------------------------------
// Linking
// ---------------------------------------------------------------------------

describe('a browser that is not linked', () => {
  it('shows the Sync button, opens the dialog and never talks to the server', async () => {
    await boot();
    const sync = $('sync-btn') as HTMLButtonElement;
    expect(sync.hidden).toBe(false);
    expect(sync.textContent).toBe('Sync');
    expect($('share-btn').hidden).toBe(true);
    expect(requests).toHaveLength(0);

    sync.click();
    expect(($('link-dialog') as HTMLDialogElement).hasAttribute('open')).toBe(true);
    expect($('link-unlinked').hidden).toBe(false);
    expect($('link-linked').hidden).toBe(true);
    // The label is offered, not demanded.
    expect(($('link-label') as HTMLInputElement).value).not.toBe('');
  });

  it('links on a good code and pushes the local plan straight away', async () => {
    handler = req => {
      if (req.method === 'POST' && req.path === '/v1/devices/link') {
        return {
          status: 201,
          body: { userId: 'u1', token: 'tok_linked', displayName: 'Robin', expiresAt: null },
        };
      }
      return plainServer()(req);
    };

    await boot();
    openStopsTab();
    clickStop('Salida');
    await settle();
    expect(requests).toHaveLength(0);

    $('sync-btn').click();
    ($('link-code') as HTMLInputElement).value = ' ab2d-3f4g ';
    $('link-form').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
    await vi.advanceTimersByTimeAsync(0);

    expect(requests[0]).toMatchObject({ method: 'POST', path: '/v1/devices/link' });
    expect((requests[0].body as { code: string }).code).toBe('AB2D3F4G');
    expect(requests[1]).toMatchObject({ method: 'GET' });
    expect(putsOf()).toHaveLength(1);
    expect((putsOf()[0].body as PlanDocument).stops).toHaveLength(1);
    expect(putsOf()[0].authorization).toBe('Bearer tok_linked');
    expect($('sync-btn').textContent).toBe('Robin');
    expect($('sync-status').textContent).toMatch(/^Synced \d\d:\d\d$/);
  });

  it('says why a code was refused and stays unlinked', async () => {
    handler = req => {
      if (req.path === '/v1/devices/link') {
        return { status: 404, body: { error: { code: 'code_invalid', message: 'nope' } } };
      }
      return plainServer()(req);
    };

    await boot();
    $('sync-btn').click();
    ($('link-code') as HTMLInputElement).value = 'AB2D3F4G';
    $('link-form').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
    await vi.advanceTimersByTimeAsync(0);

    expect($('link-error').hidden).toBe(false);
    expect($('link-error').textContent).toMatch(/not valid or has expired/);
    expect(localStorage.getItem('tracknotes.webSession')).toBeNull();
    expect($('sync-btn').textContent).toBe('Sync');
  });

  it('will not send a code that is not a code', async () => {
    await boot();
    $('sync-btn').click();
    ($('link-code') as HTMLInputElement).value = 'AB2';
    $('link-form').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
    await vi.advanceTimersByTimeAsync(0);

    expect(requests).toHaveLength(0);
    expect($('link-error').textContent).toMatch(/8-character code/);
  });
});

// ---------------------------------------------------------------------------
// Pushing edits
// ---------------------------------------------------------------------------

describe('a linked browser', () => {
  it('sends one PUT for a burst of toggles, not one each', async () => {
    linkedSession();
    await boot();
    // The boot push of the empty plan; the burst is what is being counted.
    expect(putsOf()).toHaveLength(1);
    requests = [];

    openStopsTab();
    clickStop('Camp One');
    clickStop('Salida');
    clickStop('High Hut');
    clickStop('Salida');
    await settle();

    expect(putsOf()).toHaveLength(1);
    const sent = putsOf()[0].body as PlanDocument;
    expect(sent.stops.map(s => s.name)).toEqual(['Camp One', 'High Hut']);
    // The server's clock, not ours, on the document afterwards.
    expect(storedPlan().updatedAt).toBe('2026-07-01T10:00:00.000Z');
    expect($('sync-status').textContent).toMatch(/^Synced /);
  });

  it('sends nothing more when nothing changed', async () => {
    linkedSession();
    await boot();
    requests = [];
    await settle();
    expect(putsOf()).toHaveLength(0);
  });

  it('takes a server copy that is newer than the local one, header and all', async () => {
    linkedSession();
    handler = req => {
      if (req.method === 'GET') {
        return {
          status: 200,
          body: {
            plans: [entryFor(serverDoc(), '2099-01-01T00:00:00.000Z')],
            nextCursor: null,
            syncedAt: '2099-01-01T00:00:00.000Z',
          },
        };
      }
      throw new Error('the newer copy must not be pushed back');
    };

    await boot();

    expect(($('plan-name-input') as HTMLInputElement).value).toBe('From the phone');
    expect(($('plan-start-date') as HTMLInputElement).value).toBe('2026-09-09');
    expect($('days-list').textContent).toContain('High Hut');
    expect(storedPlan().id).toBe('plan-server');
    expect(putsOf()).toHaveLength(0);
  });

  it('keeps the local plan when it is the newer one', async () => {
    linkedSession();
    // This browser holds the plan too, edited since the server's copy.
    localStorage.setItem(
      `trail-plan-doc-${TRAIL_ID}`,
      JSON.stringify(serverDoc({ name: 'My Fixture plan', stops: [], updatedAt: '2026-06-01T00:00:00.000Z' }))
    );
    handler = req => {
      if (req.method === 'GET') {
        return {
          status: 200,
          body: {
            plans: [entryFor(serverDoc({ updatedAt: '2000-01-01T00:00:00.000Z' }), '2000-01-01T00:00:00.000Z')],
            nextCursor: null,
            syncedAt: 'now',
          },
        };
      }
      return { status: 200, body: entryFor(req.body as PlanDocument, '2026-07-01T10:00:00.000Z') };
    };

    await boot();

    expect(($('plan-name-input') as HTMLInputElement).value).toBe('My Fixture plan');
    expect(putsOf()).toHaveLength(1);
  });

  it('adopts the id the server already holds for this trail, and re-PUTs once', async () => {
    linkedSession();
    let firstPut = true;
    handler = req => {
      if (req.method === 'GET') {
        return { status: 200, body: { plans: [], nextCursor: null, syncedAt: 'now' } };
      }
      if (req.method === 'PUT' && firstPut) {
        firstPut = false;
        return {
          status: 409,
          body: {
            error: { code: 'plan_exists', message: 'This trail already has a plan' },
            existingId: 'plan-server',
          },
        };
      }
      return { status: 200, body: entryFor(req.body as PlanDocument, '2026-07-01T10:00:00.000Z') };
    };

    await boot();

    const puts = putsOf();
    expect(puts).toHaveLength(2);
    expect(puts[1].path).toBe('/v1/plans/plan-server');
    expect((puts[1].body as PlanDocument).id).toBe('plan-server');
    expect(storedPlan().id).toBe('plan-server');
    expect($('sync-status').textContent).toMatch(/^Synced /);
  });

  it('waits for the network to come back rather than losing the edit', async () => {
    linkedSession();
    handler = req =>
      req.method === 'GET' ? { status: 200, body: { plans: [], nextCursor: null, syncedAt: 'now' } } : null;

    await boot();
    expect($('sync-status').textContent).toBe('Offline, will retry');
    expect($('sync-status').className).toBe('sync-warn');

    openStopsTab();
    clickStop('Salida');
    await settle();
    // The local save is unaffected: the plan is on this device either way.
    expect(storedPlan().stops.map(stop => stop.name)).toEqual(['Salida']);
    expect($('sync-status').textContent).toBe('Offline, will retry');

    handler = plainServer();
    requests = [];
    window.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(0);

    expect(putsOf()).toHaveLength(1);
    expect((putsOf()[0].body as PlanDocument).stops).toHaveLength(1);
    expect($('sync-status').textContent).toMatch(/^Synced /);
  });

  it('forgets a token the server no longer accepts', async () => {
    linkedSession();
    handler = req =>
      req.method === 'GET'
        ? { status: 200, body: { plans: [], nextCursor: null, syncedAt: 'now' } }
        : { status: 401, body: { error: { code: 'unauthorized', message: 'no' } } };

    await boot();

    expect(localStorage.getItem('tracknotes.webSession')).toBeNull();
    expect($('sync-status').textContent).toBe('Browser unlinked \u2014 link again');
    expect($('sync-btn').textContent).toBe('Sync');
    expect($('share-btn').hidden).toBe(true);
  });

  it('reports any other refusal by its code, and does not hammer the server', async () => {
    linkedSession();
    handler = req =>
      req.method === 'GET'
        ? { status: 200, body: { plans: [], nextCursor: null, syncedAt: 'now' } }
        : { status: 429, body: { error: { code: 'rate_limited', message: 'slow down' } } };

    await boot();

    expect($('sync-status').textContent).toBe('Sync failed: rate_limited');
    expect(putsOf()).toHaveLength(1);
  });

  it('shares the plan and shows the link the server minted', async () => {
    linkedSession();
    handler = req => {
      if (req.path.endsWith('/share') && req.method === 'POST') {
        return {
          status: 200,
          body: { shareId: 'abc123', url: 'https://site.test/shared-plan.html?s=abc123' },
        };
      }
      if (req.path.endsWith('/share') && req.method === 'DELETE') return { status: 204 };
      return plainServer()(req);
    };

    await boot();
    expect($('share-btn').hidden).toBe(false);

    $('share-btn').click();
    await vi.advanceTimersByTimeAsync(0);

    expect($('share-panel').hidden).toBe(false);
    expect(($('share-url') as HTMLInputElement).value).toBe('https://site.test/shared-plan.html?s=abc123');

    $('share-unshare').click();
    await vi.advanceTimersByTimeAsync(0);
    expect($('share-panel').hidden).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Coming back: the network, the tab, and what the phone did meanwhile
// ---------------------------------------------------------------------------

describe('a page that was away', () => {
  it('re-reads the server when the network returns, rather than pushing over it', async () => {
    linkedSession();
    // Boot with nothing reachable: the read fails, so this page has never seen
    // what the account holds.
    handler = () => null;
    await boot();
    expect($('sync-status').textContent).toBe('Offline, will retry');
    expect(putsOf()).toHaveLength(0);

    // Meanwhile the phone wrote a plan for this trail.
    let held: PlanDocument | null = serverDoc();
    handler = serverHolding(() => held);
    requests = [];
    window.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(0);

    // The copy from the phone is adopted; the stale local one is never sent.
    expect(($('plan-name-input') as HTMLInputElement).value).toBe('From the phone');
    expect(storedPlan().id).toBe('plan-server');
    expect(putsOf()).toHaveLength(0);
    held = null;
  });

  it('re-reads the server when the tab is looked at again', async () => {
    linkedSession();
    let held: PlanDocument | null = null;
    handler = serverHolding(() => held);
    await boot();
    expect(putsOf()).toHaveLength(1);

    // The phone edits the plan while this tab sits in the background.
    const id = storedPlan().id;
    held = serverDoc({ id, updatedAt: '2026-07-02T09:00:00.000Z' });
    requests = [];
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(0);

    expect($('days-list').textContent).toContain('High Hut');
    expect(storedPlan().id).toBe(id);
    expect(putsOf()).toHaveLength(0);
  });

  it('takes the server copy whatever the two clocks say, when nothing here is unsynced', async () => {
    linkedSession();
    let held: PlanDocument | null = null;
    handler = serverHolding(() => held);
    await boot();

    // A stamp from the year 2000: older than anything this browser holds, and
    // adopted all the same — nothing here is at stake, so the server's copy is
    // simply what the account holds.
    held = serverDoc({ id: storedPlan().id, updatedAt: '2000-01-01T00:00:00.000Z' });
    requests = [];
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(0);

    expect(($('plan-name-input') as HTMLInputElement).value).toBe('From the phone');
    expect(putsOf()).toHaveLength(0);
  });

  it('treats the stamp it last stored as no news at all', async () => {
    linkedSession();
    let held: PlanDocument | null = null;
    handler = serverHolding(() => held);
    await boot();
    const before = storedPlan();

    // The feed's cursor is inclusive, so a pull can hand back the very row the
    // boot push stored. Same stamp, same copy: nothing to adopt, nothing to send.
    held = { ...before, updatedAt: before.updatedAt };
    requests = [];
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(0);

    expect(storedPlan()).toEqual(before);
    expect(putsOf()).toHaveLength(0);
    expect($('sync-status').textContent).toMatch(/^Synced /);
  });
});

// ---------------------------------------------------------------------------
// Two people, one plan
// ---------------------------------------------------------------------------

describe('an edit made here while the phone was writing too', () => {
  /** Boot synced, then let five minutes pass so the next edit reads first. */
  async function bootThenIdle(held: () => PlanDocument | null): Promise<void> {
    linkedSession();
    handler = serverHolding(held);
    await boot();
    await vi.advanceTimersByTimeAsync(6 * 60_000);
    requests = [];
  }

  it('says so when the copy from the phone wins', async () => {
    let held: PlanDocument | null = null;
    await bootThenIdle(() => held);
    // The phone wrote while this tab was idle, and its stamp is the newer one.
    held = serverDoc({ id: storedPlan().id, updatedAt: '2099-01-01T00:00:00.000Z' });

    openStopsTab();
    clickStop('Salida');
    await settle();

    // The edit read before it wrote, so the newer copy was never overwritten.
    expect(putsOf()).toHaveLength(0);
    expect(($('plan-name-input') as HTMLInputElement).value).toBe('From the phone');
    expect($('sync-status').textContent).toMatch(/^Replaced by the copy from your phone/);
    expect($('sync-status').className).toBe('sync-warn');
  });

  it('says so when the edit made here wins', async () => {
    let held: PlanDocument | null = null;
    await bootThenIdle(() => held);
    held = serverDoc({ id: storedPlan().id, updatedAt: '2000-01-01T00:00:00.000Z' });

    openStopsTab();
    clickStop('Salida');
    await settle();

    expect(putsOf()).toHaveLength(1);
    expect((putsOf()[0].body as PlanDocument).stops.map(stop => stop.name)).toEqual(['Salida']);
    expect(($('plan-name-input') as HTMLInputElement).value).toBe('My Fixture plan');
    expect($('sync-status').textContent).toMatch(/^Kept your edits/);
    expect($('sync-status').className).toBe('sync-warn');
  });
});

// ---------------------------------------------------------------------------
// One request at a time
// ---------------------------------------------------------------------------

describe('an edit on top of a push that has not landed', () => {
  it('still sends an edit made while a slow PUT was in the air', async () => {
    linkedSession();
    handler = serverHolding(() => null);
    await boot();

    // A PUT that hangs about, and an edit made on top of it long enough later
    // that the page would otherwise stop to read the server first.
    putDelayMs = 10 * 60_000;
    requests = [];
    openStopsTab();
    clickStop('Camp One');
    await settle();
    expect(putsOf()).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(6 * 60_000);
    clickStop('Salida');
    await settle();

    putDelayMs = 0;
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    const puts = putsOf();
    expect((puts[puts.length - 1].body as PlanDocument).stops.map(stop => stop.name)).toEqual(['Camp One', 'Salida']);
  });
});

// ---------------------------------------------------------------------------
// The page's own writes, and edits it has not saved yet
// ---------------------------------------------------------------------------

/**
 * A server that stamps every PUT with a later stamp than the last, as a real
 * one does, and hands the latest document back on a read.
 */
function mintingServer(): { handler: (req: Recorded) => Reply; held: () => PlanDocument | null } {
  let held: PlanDocument | null = null;
  let n = 0;
  return {
    held: () => held,
    handler: req => {
      if (req.method === 'GET' && req.path.startsWith('/v1/plans?')) {
        return {
          status: 200,
          body: { plans: held ? [entryFor(held, held.updatedAt)] : [], nextCursor: null, syncedAt: 'now' },
        };
      }
      if (req.method === 'PUT') {
        n += 1;
        const stamp = `2099-01-${String(n).padStart(2, '0')}T00:00:00.000Z`;
        held = { ...(req.body as PlanDocument), updatedAt: stamp };
        return { status: 200, body: entryFor(held, stamp) };
      }
      if (req.path === '/v1/me/devices') return { status: 200, body: { devices: [] } };
      throw new Error(`unscripted ${req.method} ${req.path}`);
    },
  };
}

describe('a page reading back what it wrote', () => {
  it('does not re-send an unchanged plan at boot', async () => {
    // This browser and the server hold the very same version — the stamp the
    // last PUT wrote back. Re-sending it would give the server a new stamp that
    // beats whatever the phone has queued offline.
    linkedSession();
    const same = serverDoc({ updatedAt: '2026-07-01T10:00:00.000Z' });
    localStorage.setItem(`trail-plan-doc-${TRAIL_ID}`, JSON.stringify(same));
    handler = serverHolding(() => same);

    await boot();

    expect(putsOf()).toHaveLength(0);
    expect($('sync-status').textContent).toMatch(/^Synced \d\d:\d\d$/);
    expect(storedPlan()).toEqual(same);

    // And a later read of the same copy is still no news.
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(0);
    expect(putsOf()).toHaveLength(0);
  });

  it('never mistakes its own PUT for the phone’s, when an edit landed under it', async () => {
    linkedSession();
    const server = mintingServer();
    handler = server.handler;
    await boot();
    expect(putsOf()).toHaveLength(1);

    putDelayMs = 5_000;
    openStopsTab();
    clickStop('Camp One');
    await vi.advanceTimersByTimeAsync(900);
    expect(putsOf()).toHaveLength(2);

    // Another edit while that PUT is in the air, still inside its debounce
    // when the PUT lands and when the tab is looked at again.
    await vi.advanceTimersByTimeAsync(4_600);
    clickStop('Salida');
    await vi.advanceTimersByTimeAsync(500);
    putDelayMs = 0;
    // The server's copy is now the page's own Camp One PUT, stamped later than
    // anything this browser's clock wrote.
    expect(server.held()!.stops.map(stop => stop.name)).toEqual(['Camp One']);
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(0);
    await settle();

    const puts = putsOf();
    expect((puts[puts.length - 1].body as PlanDocument).stops.map(stop => stop.name)).toEqual(['Camp One', 'Salida']);
    expect(storedPlan().stops.map(stop => stop.name)).toEqual(['Camp One', 'Salida']);
    expect($('sync-status').textContent).toMatch(/^Synced /);
  });
});

describe('an edit another tab saved and never sent', () => {
  /** The resupply page (say) saves a stop, and is closed before its PUT lands. */
  function saveFromAnotherTab(updatedAt: string): void {
    const doc = storedPlan();
    const stop = { waypointId: 'w_town', km: 30, name: 'Salida', nights: 1 };
    const key = `trail-plan-doc-${TRAIL_ID}`;
    localStorage.setItem(key, JSON.stringify({ ...doc, stops: [stop, ...doc.stops], updatedAt }));
    window.dispatchEvent(new StorageEvent('storage', { key }));
  }
  const lookAgain = async (): Promise<void> => {
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(0);
  };

  it('goes up from this one, instead of being called synced', async () => {
    linkedSession();
    const held = serverDoc({ updatedAt: '2026-06-01T00:00:00.000Z' });
    localStorage.setItem(`trail-plan-doc-${TRAIL_ID}`, JSON.stringify(held));
    handler = serverHolding(() => held);
    await boot();
    expect(putsOf()).toHaveLength(0);

    saveFromAnotherTab('2026-06-02T00:00:00.000Z');
    await lookAgain();
    expect(putsOf()).toHaveLength(1);
    expect((putsOf()[0].body as PlanDocument).stops.map(stop => stop.name)).toEqual(['Salida', 'High Hut']);
    expect($('sync-status').textContent).toMatch(/^Synced/);

    await lookAgain();
    expect(putsOf()).toHaveLength(1);
  });

  it('is not replaced without a word by what the phone wrote before it', async () => {
    linkedSession();
    let held = serverDoc({ updatedAt: '2026-06-01T00:00:00.000Z' });
    localStorage.setItem(`trail-plan-doc-${TRAIL_ID}`, JSON.stringify(held));
    handler = serverHolding(() => held);
    await boot();

    saveFromAnotherTab('2026-06-03T00:00:00.000Z');
    held = { ...held, name: 'Phone edit', updatedAt: '2026-06-02T00:00:00.000Z' };
    await lookAgain();
    expect(storedPlan().stops).toHaveLength(2);
    expect(putsOf()).toHaveLength(1);
    expect($('sync-status').textContent).toContain('Kept your edits');
  });
});

describe('an edit still inside the save debounce when the server is read', () => {
  /** Boot synced, edit, and read the server before the 800 ms save fires. */
  async function editThenPull(phone: Partial<PlanDocument>): Promise<string> {
    linkedSession();
    let held: PlanDocument | null = null;
    handler = serverHolding(() => held);
    await boot();
    requests = [];
    const id = storedPlan().id;

    openStopsTab();
    clickStop('Salida');
    await vi.advanceTimersByTimeAsync(300);
    // The phone wrote meanwhile; the tab comes back into view.
    held = serverDoc({ ...phone, id });
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(0);
    // Whatever the debounce would have done afterwards has had its chance.
    await settle();
    return id;
  }

  it('counts as an edit, and goes up when it is the newer copy', async () => {
    await editThenPull({ updatedAt: '2000-01-01T00:00:00.000Z' });

    expect(putsOf()).toHaveLength(1);
    expect((putsOf()[0].body as PlanDocument).stops.map(stop => stop.name)).toEqual(['Salida']);
    expect($('sync-status').textContent).toMatch(/^Kept your edits/);
    expect(storedPlan().stops.map(stop => stop.name)).toEqual(['Salida']);
  });

  it('is replaced out loud, and not written back, when the phone’s copy is newer', async () => {
    const id = await editThenPull({ updatedAt: '2099-01-01T00:00:00.000Z' });

    expect(putsOf()).toHaveLength(0);
    expect($('sync-status').textContent).toMatch(/^Replaced by the copy from your phone/);
    // The debounce did not fire afterwards and save the page's stale copy over it.
    expect(storedPlan().id).toBe(id);
    expect(storedPlan().stops.map(stop => stop.name)).toEqual(['High Hut']);
  });
});

describe('unlinking with a PUT in the air', () => {
  it('ignores the reply: no stamp, and no "Synced" on an unlinked page', async () => {
    linkedSession();
    const server = mintingServer();
    handler = server.handler;
    await boot();
    const bootStamp = storedPlan().updatedAt;

    putDelayMs = 5_000;
    openStopsTab();
    clickStop('Salida');
    await vi.advanceTimersByTimeAsync(900);
    expect(putsOf()).toHaveLength(2);

    $('sync-btn').click();
    $('link-unlink').click();
    await vi.advanceTimersByTimeAsync(6_000);

    expect($('sync-btn').textContent).toBe('Sync');
    expect($('sync-status').textContent).toBe('');
    // The local edit stands, under this browser's own stamp, not the server's.
    expect(storedPlan().stops.map(stop => stop.name)).toEqual(['Salida']);
    expect(storedPlan().updatedAt).not.toBe(server.held()!.updatedAt);
    expect(storedPlan().updatedAt).not.toBe(bootStamp);
  });
});

// ---------------------------------------------------------------------------
// What comes off the wire
// ---------------------------------------------------------------------------

describe('a server document this page cannot read', () => {
  it('is ignored whole, and said so', async () => {
    linkedSession();
    localStorage.setItem(
      `trail-plan-doc-${TRAIL_ID}`,
      JSON.stringify(serverDoc({ name: 'My Fixture plan', stops: [], updatedAt: '2026-06-01T00:00:00.000Z' }))
    );
    const broken = { ...serverDoc(), stops: 'all of them' };
    handler = req => {
      if (req.method === 'GET') {
        return {
          status: 200,
          body: {
            plans: [
              {
                id: 'plan-server',
                trailId: TRAIL_ID,
                document: broken,
                shareId: null,
                updatedAt: '2099-01-01T00:00:00.000Z',
              },
            ],
            nextCursor: null,
            syncedAt: 'now',
          },
        };
      }
      throw new Error('nothing should be pushed over a reply we could not read');
    };

    await boot();

    expect(($('plan-name-input') as HTMLInputElement).value).toBe('My Fixture plan');
    expect($('days-list').textContent).not.toContain('High Hut');
    expect($('sync-status').textContent).toMatch(/cannot read/);
    expect($('sync-status').className).toBe('sync-warn');
    expect(putsOf()).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Refusals
// ---------------------------------------------------------------------------

describe('a refusal the server might take back', () => {
  it('is tried again on a backoff, and then let go', async () => {
    linkedSession();
    let failing = true;
    handler = req => {
      if (req.method === 'GET') {
        return { status: 200, body: { plans: [], nextCursor: null, syncedAt: 'now' } };
      }
      return failing
        ? { status: 503, body: { error: { code: 'unavailable', message: 'later' } } }
        : { status: 200, body: entryFor(req.body as PlanDocument, '2026-07-01T10:00:00.000Z') };
    };

    await boot();
    expect(putsOf()).toHaveLength(1);
    expect($('sync-status').textContent).toBe('Sync failed: unavailable');

    // Nothing at all for the first half minute: no retry storm.
    await vi.advanceTimersByTimeAsync(29_000);
    expect(putsOf()).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(2_000);
    expect(putsOf()).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(putsOf()).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(putsOf()).toHaveLength(4);
    expect($('sync-status').textContent).toBe('Sync failed: unavailable');

    // Four attempts is the lot: a page left open overnight stops knocking.
    failing = false;
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(putsOf()).toHaveLength(4);
  });

  it('gives a new edit its own backoff, after an earlier one ran out', async () => {
    linkedSession();
    handler = req =>
      req.method === 'GET'
        ? { status: 200, body: { plans: [], nextCursor: null, syncedAt: 'now' } }
        : { status: 503, body: { error: { code: 'unavailable', message: 'later' } } };

    await boot();
    await vi.advanceTimersByTimeAsync(8 * 60_000);
    expect(putsOf()).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(putsOf()).toHaveLength(4);

    openStopsTab();
    clickStop('Salida');
    await settle();
    expect(putsOf()).toHaveLength(5);
    // The same transient refusal, so the same patient retry — not silence.
    await vi.advanceTimersByTimeAsync(31_000);
    expect(putsOf()).toHaveLength(6);
  });

  it('stops for a refusal that will never change its mind', async () => {
    linkedSession();
    handler = req =>
      req.method === 'GET'
        ? { status: 200, body: { plans: [], nextCursor: null, syncedAt: 'now' } }
        : { status: 400, body: { error: { code: 'duplicate_stop_km', message: 'twice' } } };

    await boot();
    expect($('sync-status').textContent).toBe('Sync failed: duplicate_stop_km');
    expect(putsOf()).toHaveLength(1);

    // A 400 is about this document, not this moment: asking again is noise.
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(putsOf()).toHaveLength(1);
  });

  it('points a banned account at nothing it can press', async () => {
    linkedSession();
    handler = req =>
      req.method === 'GET'
        ? { status: 200, body: { plans: [], nextCursor: null, syncedAt: 'now' } }
        : { status: 403, body: { error: { code: 'banned', message: 'no' } } };

    await boot();
    expect($('sync-status').textContent).toBe('Sync failed: banned');
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(putsOf()).toHaveLength(1);
  });

  it('sends the reader to their phone for what only the phone may do', async () => {
    linkedSession();
    handler = req =>
      req.method === 'GET'
        ? { status: 200, body: { plans: [], nextCursor: null, syncedAt: 'now' } }
        : {
            status: 403,
            body: { error: { code: 'primary_token_required', message: 'phone only' } },
          };

    await boot();
    expect($('sync-status').textContent).toMatch(/phone/i);
    expect($('sync-status').className).toBe('sync-warn');
  });

  it('lets the next 409 adopt an id too, when the first re-PUT never landed', async () => {
    linkedSession();
    let networkDown = true;
    handler = req => {
      if (req.method === 'GET') {
        return { status: 200, body: { plans: [], nextCursor: null, syncedAt: 'now' } };
      }
      const exists = (existingId: string): Reply => ({
        status: 409,
        body: { error: { code: 'plan_exists', message: 'taken' }, existingId },
      });
      if (req.path === '/v1/plans/plan-other') {
        return { status: 200, body: entryFor(req.body as PlanDocument, '2026-07-01T10:00:00.000Z') };
      }
      // The id adopted on the first go is refused in turn, once the plan it
      // named has itself been replaced on the phone.
      if (req.path === '/v1/plans/plan-server') return networkDown ? null : exists('plan-other');
      return exists('plan-server');
    };

    await boot();
    expect($('sync-status').textContent).toBe('Offline, will retry');

    networkDown = false;
    window.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(0);

    const puts = putsOf();
    expect(puts[puts.length - 1].path).toBe('/v1/plans/plan-other');
    expect(storedPlan().id).toBe('plan-other');
    expect($('sync-status').textContent).toMatch(/^Synced /);
  });
});

// ---------------------------------------------------------------------------
// Sharing
// ---------------------------------------------------------------------------

describe('the Share button', () => {
  it('waits for the plan in the air to land before asking for a link', async () => {
    linkedSession();
    handler = req => {
      if (req.path.endsWith('/share') && req.method === 'POST') {
        return {
          status: 200,
          body: { shareId: 'abc123', url: 'https://site.test/shared-plan.html?s=abc123' },
        };
      }
      return plainServer()(req);
    };

    await boot();
    // A PUT that takes its time: the edit is in the air when Share is pressed.
    putDelayMs = 5_000;
    requests = [];
    openStopsTab();
    clickStop('Salida');
    await vi.advanceTimersByTimeAsync(900);
    expect(putsOf()).toHaveLength(1);
    expect(requests.some(req => req.path.endsWith('/share'))).toBe(false);

    $('share-btn').click();
    await vi.advanceTimersByTimeAsync(0);
    // Still nothing: the server has not stored this plan yet.
    expect(requests.some(req => req.path.endsWith('/share'))).toBe(false);

    await vi.advanceTimersByTimeAsync(6_000);
    expect(requests[requests.length - 1]).toMatchObject({ method: 'POST' });
    expect(requests[requests.length - 1].path).toMatch(/\/share$/);
    expect(($('share-url') as HTMLInputElement).value).toBe('https://site.test/shared-plan.html?s=abc123');
  });
});

// ---------------------------------------------------------------------------
// Imported trails
// ---------------------------------------------------------------------------

describe('an imported trail', () => {
  it('says its plan stays here, and has no machinery behind the button', async () => {
    linkedSession();
    await boot('u_abc123');

    const sync = $('sync-btn') as HTMLButtonElement;
    expect(sync.textContent).toBe('Imported trails stay on this device');
    expect(sync.disabled).toBe(true);
    expect(document.getElementById('share-btn')).toBeNull();
    expect(document.getElementById('link-dialog')).toBeNull();
    expect(requests).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// No API configured
// ---------------------------------------------------------------------------

describe('a build with no API base url', () => {
  it('has no sync controls at all', async () => {
    vi.stubEnv('VITE_API_BASE_URL', '');
    linkedSession();
    await boot();

    expect(document.getElementById('sync-btn')).toBeNull();
    expect(document.getElementById('share-btn')).toBeNull();
    expect(document.getElementById('link-dialog')).toBeNull();
    expect(requests).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Several plans per trail (#400)
// ---------------------------------------------------------------------------

describe('a trail with several plans', () => {
  const OTHERS_KEY = `trail-plan-others-${TRAIL_ID}`;
  const DELETED_KEY = `trail-plan-deleted-${TRAIL_ID}`;
  /** The names the Plans menu lists, as drawn. */
  const listedPlans = (): string[] =>
    [...$('plan-switcher-list').querySelectorAll('button')].map(b => b.textContent ?? '');
  /** The other plans as the page reads them: the active plan keeps a copy in the same record. */
  const others = (): PlanDocument[] =>
    (JSON.parse(localStorage.getItem(OTHERS_KEY) ?? '[]') as PlanDocument[]).filter(
      p =>
        p.id !== (JSON.parse(localStorage.getItem(`trail-plan-doc-${TRAIL_ID}`) ?? 'null') as PlanDocument | null)?.id
    );
  const tombstone = (id: string, updatedAt: string) => ({ id, trailId: TRAIL_ID, deleted: true, updatedAt });

  /** A server holding these feed rows; PUTs and DELETEs accepted and recorded. */
  function feedServer(rows: () => unknown[]): (req: Recorded) => Reply {
    return req => {
      if (req.method === 'GET' && req.path.startsWith('/v1/plans?')) {
        return { status: 200, body: { plans: rows(), nextCursor: null, syncedAt: 'now' } };
      }
      if (req.method === 'PUT') {
        return { status: 200, body: entryFor(req.body as PlanDocument, '2026-07-01T10:00:00.000Z') };
      }
      if (req.method === 'DELETE') return { status: 204 };
      throw new Error(`unscripted ${req.method} ${req.path}`);
    };
  }

  const active = serverDoc({ id: 'plan-active', name: 'Fast', updatedAt: '2026-06-01T00:00:00.000Z' });

  it('reads the whole feed, tombstones and all', async () => {
    linkedSession();
    localStorage.setItem(`trail-plan-doc-${TRAIL_ID}`, JSON.stringify(active));
    handler = feedServer(() => [entryFor(active, active.updatedAt)]);
    await boot();
    expect(requests[0].path).toContain('since=1970-01-01');
  });

  it('opens the account’s newest plan on a page this browser never planned, and lists the rest', async () => {
    linkedSession();
    const older = serverDoc({ id: 'plan-old', name: 'Older', updatedAt: '2026-01-01T00:00:00.000Z' });
    const newer = serverDoc({ id: 'plan-new', name: 'Newer', updatedAt: '2026-02-01T00:00:00.000Z' });
    handler = feedServer(() => [entryFor(older, older.updatedAt), entryFor(newer, newer.updatedAt)]);

    await boot();

    expect(storedPlan().id).toBe('plan-new');
    expect(($('plan-name-input') as HTMLInputElement).value).toBe('Newer');
    expect(others().map(p => p.id)).toEqual(['plan-old']);
    // The Plans menu says so without being opened (the pull ran after it was drawn).
    expect($('plan-switcher-summary').textContent).toBe('Plans (2)');
    expect(listedPlans()).toEqual(['Newer', 'Older']);
    // The empty plan the page opened with never went up beside them.
    expect(putsOf()).toHaveLength(0);
  });

  it('lists a plan made on the phone without touching the one on the page', async () => {
    linkedSession();
    localStorage.setItem(`trail-plan-doc-${TRAIL_ID}`, JSON.stringify(active));
    const phone = serverDoc({ id: 'plan-phone', name: 'Slow', updatedAt: '2026-06-02T00:00:00.000Z' });
    handler = feedServer(() => [entryFor(active, active.updatedAt), entryFor(phone, phone.updatedAt)]);

    await boot();

    expect(storedPlan().id).toBe('plan-active');
    expect(($('plan-name-input') as HTMLInputElement).value).toBe('Fast');
    expect(others().map(p => p.name)).toEqual(['Slow']);
    expect(listedPlans()).toEqual(['Fast', 'Slow']);
    expect(putsOf()).toHaveLength(0);
  });

  it('sends a plan made here that the server has not seen, and stamps it', async () => {
    linkedSession();
    localStorage.setItem(`trail-plan-doc-${TRAIL_ID}`, JSON.stringify(active));
    const madeHere = serverDoc({ id: 'plan-here', name: 'Copy', updatedAt: '2026-06-03T00:00:00.000Z' });
    localStorage.setItem(OTHERS_KEY, JSON.stringify([madeHere]));
    handler = feedServer(() => [entryFor(active, active.updatedAt)]);

    await boot();

    expect(putsOf().map(r => r.path)).toEqual(['/v1/plans/plan-here']);
    expect(others()[0].updatedAt).toBe('2026-07-01T10:00:00.000Z');
  });

  it('drops a listed plan the phone deleted after it last changed', async () => {
    linkedSession();
    localStorage.setItem(`trail-plan-doc-${TRAIL_ID}`, JSON.stringify(active));
    const gone = serverDoc({ id: 'plan-gone', name: 'Gone', updatedAt: '2026-06-03T00:00:00.000Z' });
    localStorage.setItem(OTHERS_KEY, JSON.stringify([gone]));
    handler = feedServer(() => [
      entryFor(active, active.updatedAt),
      tombstone('plan-gone', '2026-06-04T00:00:00.000Z'),
    ]);

    await boot();

    expect(others()).toEqual([]);
    expect(listedPlans()).toEqual(['Fast']);
    expect($('plan-switcher-summary').textContent).toBe('Plans');
    expect(putsOf()).toHaveLength(0);
  });

  it('sends the deletes made here, and stops owing them', async () => {
    linkedSession();
    localStorage.setItem(`trail-plan-doc-${TRAIL_ID}`, JSON.stringify(active));
    localStorage.setItem(DELETED_KEY, JSON.stringify(['plan-deleted', 'plan-never-sent']));
    const deleted = serverDoc({ id: 'plan-deleted', name: 'Deleted here' });
    handler = feedServer(() => [entryFor(active, active.updatedAt), entryFor(deleted, deleted.updatedAt)]);

    await boot();

    const deletes = requests.filter(r => r.method === 'DELETE');
    // Only the one the server holds: the other never went up.
    expect(deletes.map(r => r.path)).toEqual(['/v1/plans/plan-deleted']);
    expect(localStorage.getItem(DELETED_KEY)).toBeNull();
    // And it is not listed again from the read that predates the delete.
    expect(others()).toEqual([]);
  });

  it('moves to another plan when the one on the page was deleted on the phone', async () => {
    linkedSession();
    localStorage.setItem(`trail-plan-doc-${TRAIL_ID}`, JSON.stringify(active));
    const other = serverDoc({ id: 'plan-other', name: 'Slow', updatedAt: '2026-06-02T00:00:00.000Z' });
    handler = feedServer(() => [
      entryFor(other, other.updatedAt),
      tombstone('plan-active', '2026-06-05T00:00:00.000Z'),
    ]);

    await boot();

    expect(reloads).toBe(1);
    expect(storedPlan().id).toBe('plan-other');
    // The server told this page of the delete; it owes it nothing.
    expect(localStorage.getItem(DELETED_KEY)).toBeNull();
    expect(putsOf()).toHaveLength(0);
  });

  it('keeps and re-sends the plan on the page when it changed after the phone deleted it', async () => {
    linkedSession();
    const edited = { ...active, updatedAt: '2026-06-09T00:00:00.000Z' };
    localStorage.setItem(`trail-plan-doc-${TRAIL_ID}`, JSON.stringify(edited));
    handler = feedServer(() => [tombstone('plan-active', '2026-06-05T00:00:00.000Z')]);

    await boot();

    expect(reloads).toBe(0);
    expect(putsOf().map(r => r.path)).toEqual(['/v1/plans/plan-active']);
  });

  it('never adopts the id of a server still keeping one plan per trail while it holds others', async () => {
    linkedSession();
    localStorage.setItem(`trail-plan-doc-${TRAIL_ID}`, JSON.stringify(active));
    const second = serverDoc({ id: 'plan-second', name: 'Second', updatedAt: '2026-06-02T00:00:00.000Z' });
    localStorage.setItem(OTHERS_KEY, JSON.stringify([second]));
    handler = req => {
      if (req.method === 'GET') return { status: 200, body: { plans: [], nextCursor: null, syncedAt: 'now' } };
      if (req.method === 'PUT') {
        return {
          status: 409,
          body: { error: { code: 'plan_exists', message: 'This trail already has a plan' }, existingId: 'plan-second' },
        };
      }
      throw new Error(`unscripted ${req.method} ${req.path}`);
    };

    await boot();

    // Each plan tried once under its own id; none re-sent under another's.
    for (const put of putsOf()) expect((put.body as PlanDocument).id).toBe(put.path.slice('/v1/plans/'.length));
    expect(putsOf().some(r => r.path === '/v1/plans/plan-second' && (r.body as PlanDocument).name === 'Fast')).toBe(
      false
    );
    expect(storedPlan().id).toBe('plan-active');
    expect($('sync-status').textContent).toMatch(/plan_exists/);
  });
});
