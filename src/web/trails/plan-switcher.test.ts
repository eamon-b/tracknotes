/**
 * The plan page's Plans menu (#400), driven through the real page in jsdom:
 * make, switch, rename, duplicate and delete a trail's named plans.
 *
 * Every change ends in a reload of the page; jsdom cannot reload, so a test
 * counts the request and then boots the page again, as the browser would.
 * No API here: the menu works the same with or without a linked browser, and
 * `plan-sync.test.ts` covers what goes to the server.
 */

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BUNDLED_PLAN_FILLS, inlinePlanShell } from '../../../scripts/lib/plan-shell';
import type { PlanDocument } from '@lib/plan-types';
import { PLAN_LIMITS } from '@lib/plan-types';

const ROOT = path.resolve(__dirname, '../../..');
const TRAIL_ID = 'switch-fixture';
const DOC_KEY = `trail-plan-doc-${TRAIL_ID}`;
const OTHERS_KEY = `trail-plan-others-${TRAIL_ID}`;

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => {
  const node = document.getElementById(id);
  if (!node) throw new Error(`missing #${id}`);
  return node as T;
};

function installLeafletStub(): void {
  const layerSingleton: object = new Proxy({}, { get: () => () => layerSingleton });
  const layer = (): object => layerSingleton;
  (globalThis as unknown as { L: unknown }).L = {
    map: () => layerSingleton,
    tileLayer: layer,
    control: { scale: layer, layers: layer },
    layerGroup: layer,
    polyline: layer,
    divIcon: (opts: unknown) => opts,
    marker: () => layerSingleton,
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
    config: { id: TRAIL_ID, name: 'Switch Fixture', shortName: 'Fixture' },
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

function plan(id: string, name: string, over: Partial<PlanDocument> = {}): PlanDocument {
  return {
    id,
    trailId: TRAIL_ID,
    name,
    direction: 'NOBO',
    startDate: null,
    stops: [],
    updatedAt: '2026-01-01T00:00:00.000Z',
    version: 1,
    ...over,
  };
}

let reloads = 0;
let confirmAnswer = true;
let confirmMessages: string[] = [];

async function boot(): Promise<void> {
  const html = inlinePlanShell(
    fs.readFileSync(path.join(ROOT, 'src/web/trails/plan-template.html'), 'utf8'),
    fs.readFileSync(path.join(ROOT, 'src/web/trails/plan-shell.html'), 'utf8'),
    BUNDLED_PLAN_FILLS
  );
  document.documentElement.innerHTML = html.replace(/<!DOCTYPE html>/i, '').replace(/<\/?html[^>]*>/gi, '');
  vi.resetModules();
  const { planPage } = await import('./plan-reload');
  reloads = 0;
  planPage.reload = () => {
    reloads += 1;
  };
  const { initPlanViewer } = await import('./plan-viewer');
  await initPlanViewer(TRAIL_ID, makeTrail() as never);
  await vi.advanceTimersByTimeAsync(0);
}

/** Press a menu button and let the change (it is async: it stores first) land. */
async function press(id: string): Promise<void> {
  $<HTMLButtonElement>(id).click();
  await vi.advanceTimersByTimeAsync(0);
}

const listed = (): string[] => [...$('plan-switcher-list').querySelectorAll('button')].map(b => b.textContent ?? '');
const currentListed = (): string | null =>
  $('plan-switcher-list').querySelector('button[aria-current="true"]')?.textContent ?? null;
const stored = (): PlanDocument => JSON.parse(localStorage.getItem(DOC_KEY) ?? 'null') as PlanDocument;
/** The other plans as the page reads them: the active plan keeps a copy in the same record. */
const others = (): PlanDocument[] =>
  (JSON.parse(localStorage.getItem(OTHERS_KEY) ?? '[]') as PlanDocument[]).filter(
    p => p.id !== (JSON.parse(localStorage.getItem(DOC_KEY) ?? 'null') as PlanDocument | null)?.id
  );

beforeEach(() => {
  (HTMLCanvasElement.prototype as unknown as { getContext: () => unknown }).getContext = () =>
    new Proxy({}, { get: () => () => ({ addColorStop() {}, width: 0 }) });
  localStorage.clear();
  vi.useFakeTimers();
  vi.stubEnv('VITE_API_BASE_URL', '');
  installLeafletStub();
  confirmAnswer = true;
  confirmMessages = [];
  window.confirm = (message?: string) => {
    confirmMessages.push(String(message));
    return confirmAnswer;
  };
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  delete (globalThis as { L?: unknown }).L;
});

describe('the Plans menu', () => {
  it('lists the one plan of a browser from before several plans, as the plan on the page', async () => {
    localStorage.setItem(DOC_KEY, JSON.stringify(plan('only', 'My Fixture plan')));
    await boot();

    expect(listed()).toEqual(['My Fixture plan']);
    expect(currentListed()).toBe('My Fixture plan');
    expect($('plan-switcher-summary').textContent).toBe('Plans');
  });

  it('makes a new, empty plan, numbered after the first, and opens it', async () => {
    localStorage.setItem(
      DOC_KEY,
      JSON.stringify(
        plan('first', 'My Fixture plan', { stops: [{ km: 30, name: 'Salida', nights: 1, waypointId: 'w_town' }] })
      )
    );
    await boot();

    await press('plan-new');

    expect(reloads).toBe(1);
    expect(stored().name).toBe('My Fixture plan 2');
    expect(stored().stops).toEqual([]);
    expect(others().map(p => p.id)).toEqual(['first']);

    // The page, started again, is on the new plan and lists both.
    await boot();
    expect(($('plan-name-input') as HTMLInputElement).value).toBe('My Fixture plan 2');
    expect(listed()).toEqual(['My Fixture plan', 'My Fixture plan 2']);
    expect(currentListed()).toBe('My Fixture plan 2');
    expect($('plan-switcher-summary').textContent).toBe('Plans (2)');
  });

  it('stores a fresh plan nobody edited before making another, so the list keeps what it showed', async () => {
    await boot();
    expect(localStorage.getItem(DOC_KEY)).toBeNull();

    await press('plan-new');

    expect(stored().name).toBe('My Fixture plan 2');
    expect(others().map(p => p.name)).toEqual(['My Fixture plan']);
  });

  it('switches to another plan', async () => {
    localStorage.setItem(DOC_KEY, JSON.stringify(plan('a', 'Fast')));
    localStorage.setItem(
      OTHERS_KEY,
      JSON.stringify([plan('b', 'Slow', { stops: [{ km: 45, name: 'High Hut', nights: 1, waypointId: 'w_hut' }] })])
    );
    await boot();
    expect(listed()).toEqual(['Fast', 'Slow']);

    $('plan-switcher-list').querySelector<HTMLButtonElement>('button[data-plan-id="b"]')!.click();
    await vi.advanceTimersByTimeAsync(0);

    expect(reloads).toBe(1);
    expect(stored().id).toBe('b');
    expect(others().map(p => p.id)).toEqual(['a']);

    await boot();
    expect(($('plan-name-input') as HTMLInputElement).value).toBe('Slow');
    expect($('days-list').textContent).toContain('High Hut');
  });

  it('saves an edit still inside the save debounce into the plan it was made on, before switching', async () => {
    localStorage.setItem(DOC_KEY, JSON.stringify(plan('a', 'Fast')));
    localStorage.setItem(OTHERS_KEY, JSON.stringify([plan('b', 'Slow')]));
    await boot();

    const name = $<HTMLInputElement>('plan-name-input');
    name.value = 'Fast and light';
    name.dispatchEvent(new Event('input'));
    $('plan-switcher-list').querySelector<HTMLButtonElement>('button[data-plan-id="b"]')!.click();
    await vi.advanceTimersByTimeAsync(0);

    expect(stored().id).toBe('b');
    expect(others().find(p => p.id === 'a')?.name).toBe('Fast and light');
  });

  describe('an edit made while the change is under way (#400 review)', () => {
    /** The browser's reload fires `pagehide` on the page it leaves. */
    function reloadFiresPageHide(): void {
      void import('./plan-reload').then(({ planPage }) => {
        planPage.reload = () => {
          reloads += 1;
          window.dispatchEvent(new Event('pagehide'));
        };
      });
    }

    /** Type into the name box while the change waits on the network. */
    function typeName(value: string): void {
      const name = $<HTMLInputElement>('plan-name-input');
      name.value = value;
      name.dispatchEvent(new Event('input'));
    }

    it('lands on the plan it was made on, not on the plan switched to', async () => {
      localStorage.setItem(DOC_KEY, JSON.stringify(plan('a', 'Fast')));
      localStorage.setItem(OTHERS_KEY, JSON.stringify([plan('b', 'Slow')]));
      await boot();
      reloadFiresPageHide();
      await vi.advanceTimersByTimeAsync(0);

      $('plan-switcher-list').querySelector<HTMLButtonElement>('button[data-plan-id="b"]')!.click();
      typeName('Fast and light');
      await vi.advanceTimersByTimeAsync(0);

      expect(reloads).toBe(1);
      expect(stored().id).toBe('b');
      expect(stored().name).toBe('Slow');
      expect(others().find(p => p.id === 'a')?.name).toBe('Fast and light');
    });

    it('never writes back the only plan it just deleted', async () => {
      localStorage.setItem(DOC_KEY, JSON.stringify(plan('a', 'Fast')));
      await boot();
      reloadFiresPageHide();
      await vi.advanceTimersByTimeAsync(0);

      $<HTMLButtonElement>('plan-delete').click();
      typeName('Fast and light');
      await vi.advanceTimersByTimeAsync(1000);

      expect(reloads).toBe(1);
      expect(localStorage.getItem(DOC_KEY)).toBeNull();
    });
  });

  it('stops saving once another tab deleted the only plan, and starts again', async () => {
    localStorage.setItem(DOC_KEY, JSON.stringify(plan('a', 'Fast')));
    await boot();

    localStorage.removeItem(DOC_KEY);
    window.dispatchEvent(new StorageEvent('storage', { key: DOC_KEY, newValue: null }));
    const name = $<HTMLInputElement>('plan-name-input');
    name.value = 'Fast and light';
    name.dispatchEvent(new Event('input'));
    await vi.advanceTimersByTimeAsync(1000);

    expect(reloads).toBe(1);
    expect(localStorage.getItem(DOC_KEY)).toBeNull();
  });

  describe("a save that lands before another tab's storage event (#400 re-review)", () => {
    it('never writes back a plan another tab deleted', async () => {
      localStorage.setItem(DOC_KEY, JSON.stringify(plan('a', 'Fast')));
      await boot();

      const name = $<HTMLInputElement>('plan-name-input');
      name.value = 'Fast and light';
      name.dispatchEvent(new Event('input'));
      // The other tab deletes the trail's only plan; its event has not arrived.
      localStorage.removeItem(DOC_KEY);
      await vi.advanceTimersByTimeAsync(1000);

      expect(reloads).toBe(1);
      expect(localStorage.getItem(DOC_KEY)).toBeNull();
    });

    it('keeps the edit with its own plan, not on the plan another tab switched to', async () => {
      localStorage.setItem(DOC_KEY, JSON.stringify(plan('a', 'Fast')));
      localStorage.setItem(OTHERS_KEY, JSON.stringify([plan('b', 'Slow')]));
      await boot();

      const name = $<HTMLInputElement>('plan-name-input');
      name.value = 'Fast and light';
      name.dispatchEvent(new Event('input'));
      // The other tab switches to b; its event has not arrived.
      localStorage.setItem(OTHERS_KEY, JSON.stringify([plan('a', 'Fast'), plan('b', 'Slow')]));
      localStorage.setItem(DOC_KEY, JSON.stringify(plan('b', 'Slow')));
      await vi.advanceTimersByTimeAsync(1000);

      expect(reloads).toBe(1);
      expect(stored().id).toBe('b');
      expect(stored().name).toBe('Slow');
      expect(others().find(p => p.id === 'a')?.name).toBe('Fast and light');
    });
  });

  it('renames the plan on the page through the name field, and lists it by its new name', async () => {
    localStorage.setItem(DOC_KEY, JSON.stringify(plan('a', 'Fast')));
    localStorage.setItem(OTHERS_KEY, JSON.stringify([plan('b', 'Slow')]));
    await boot();

    const name = $<HTMLInputElement>('plan-name-input');
    name.value = 'Zippy';
    name.dispatchEvent(new Event('input'));
    await vi.advanceTimersByTimeAsync(900);

    expect(stored().name).toBe('Zippy');
    // Read again when the menu opens.
    const menu = $<HTMLDetailsElement>('plan-switcher');
    menu.open = true;
    menu.dispatchEvent(new Event('toggle'));
    expect(listed()).toEqual(['Slow', 'Zippy']);
  });

  it('duplicates the plan on the page, stops and all, and opens the copy', async () => {
    localStorage.setItem(
      DOC_KEY,
      JSON.stringify(
        plan('a', 'Fast', {
          startDate: '2026-10-01',
          stops: [{ km: 30, name: 'Salida', nights: 2, waypointId: 'w_town' }],
          resupplyStops: ['w_town'],
        })
      )
    );
    await boot();

    await press('plan-duplicate');

    expect(reloads).toBe(1);
    const copy = stored();
    expect(copy.id).not.toBe('a');
    expect(copy.name).toBe('Fast (copy)');
    expect(copy.startDate).toBe('2026-10-01');
    expect(copy.stops).toEqual([{ km: 30, name: 'Salida', nights: 2, waypointId: 'w_town' }]);
    expect(copy.resupplyStops).toEqual(['w_town']);
    expect(others().map(p => p.id)).toEqual(['a']);
  });

  it('deletes the plan on the page after asking, and opens the most recently edited of the rest', async () => {
    localStorage.setItem(DOC_KEY, JSON.stringify(plan('a', 'Fast')));
    localStorage.setItem(
      OTHERS_KEY,
      JSON.stringify([
        plan('b', 'Slow', { updatedAt: '2026-03-01T00:00:00.000Z' }),
        plan('c', 'Section', { updatedAt: '2026-02-01T00:00:00.000Z' }),
      ])
    );
    await boot();

    await press('plan-delete');

    expect(confirmMessages[0]).toContain('“Fast”');
    expect(reloads).toBe(1);
    expect(stored().id).toBe('b');
    expect(others().map(p => p.id)).toEqual(['c']);
  });

  it('leaves everything alone when the delete is not confirmed', async () => {
    localStorage.setItem(DOC_KEY, JSON.stringify(plan('a', 'Fast')));
    await boot();
    confirmAnswer = false;

    await press('plan-delete');

    expect(reloads).toBe(0);
    expect(stored().id).toBe('a');
  });

  it('deletes the last plan, and the page starts a new, empty one', async () => {
    localStorage.setItem(DOC_KEY, JSON.stringify(plan('a', 'Fast')));
    await boot();

    await press('plan-delete');

    expect(confirmMessages[0]).toContain('only plan');
    expect(localStorage.getItem(DOC_KEY)).toBeNull();
    await boot();
    expect(($('plan-name-input') as HTMLInputElement).value).toBe('My Fixture plan');
    expect(listed()).toEqual(['My Fixture plan']);
  });

  it('says a plan deleted elsewhere is gone, and redraws, rather than reloading onto nothing', async () => {
    localStorage.setItem(DOC_KEY, JSON.stringify(plan('a', 'Fast')));
    localStorage.setItem(OTHERS_KEY, JSON.stringify([plan('b', 'Slow')]));
    await boot();
    // Deleted on another device and dropped by a pull this list has not seen.
    localStorage.removeItem(OTHERS_KEY);

    $('plan-switcher-list').querySelector<HTMLButtonElement>('button[data-plan-id="b"]')!.click();
    await vi.advanceTimersByTimeAsync(0);

    expect(reloads).toBe(0);
    expect(stored().id).toBe('a');
    expect(listed()).toEqual(['Fast']);
    expect($('plan-switcher-note').textContent).toMatch(/no longer/);
  });

  it('words the delete for an imported trail, which is on this browser only', async () => {
    vi.resetModules();
    const { initPlanSwitcher } = await import('./plan-switcher');
    document.body.innerHTML = `<details id="plan-switcher"><summary id="plan-switcher-summary"></summary>
      <ul id="plan-switcher-list"></ul><button id="plan-new"></button><button id="plan-duplicate"></button>
      <button id="plan-delete"></button><p id="plan-switcher-note" hidden></p></details>`;
    const asked: string[] = [];
    const current = plan('a', 'Fast', { trailId: 'u_mine' });
    localStorage.setItem('trail-plan-doc-u_mine', JSON.stringify(current));
    localStorage.setItem('trail-plan-others-u_mine', JSON.stringify([plan('b', 'Slow', { trailId: 'u_mine' })]));
    initPlanSwitcher({
      trailId: 'u_mine',
      fallbackName: 'Mine',
      newPlanBase: 'My plan',
      current: () => current,
      persist: async () => {},
      leave: () => {},
      resume: () => {},
      confirm: message => {
        asked.push(message);
        return false;
      },
    });

    $<HTMLButtonElement>('plan-delete').click();

    expect(asked[0]).not.toMatch(/synced/);
    expect(asked[0]).toMatch(/this browser/);
  });

  it('lists names as text, never markup', async () => {
    localStorage.setItem(DOC_KEY, JSON.stringify(plan('a', '<img src=x onerror=alert(1)>')));
    await boot();
    expect($('plan-switcher-list').querySelector('img')).toBeNull();
    expect(listed()).toEqual(['<img src=x onerror=alert(1)>']);
  });

  it(`offers no new plan past ${PLAN_LIMITS.plansPerTrailMax}`, async () => {
    localStorage.setItem(DOC_KEY, JSON.stringify(plan('p0', 'Plan 0')));
    localStorage.setItem(
      OTHERS_KEY,
      JSON.stringify(
        Array.from({ length: PLAN_LIMITS.plansPerTrailMax - 1 }, (_, i) => plan(`p${i + 1}`, `Plan ${i + 1}`))
      )
    );
    await boot();

    expect($<HTMLButtonElement>('plan-new').disabled).toBe(true);
    expect($<HTMLButtonElement>('plan-duplicate').disabled).toBe(true);
    expect($('plan-switcher-note').textContent).toMatch(/at most 20 plans/);
  });

  it('follows another tab switching plans by starting again on the new one', async () => {
    localStorage.setItem(DOC_KEY, JSON.stringify(plan('a', 'Fast')));
    localStorage.setItem(OTHERS_KEY, JSON.stringify([plan('b', 'Slow')]));
    await boot();

    // The other tab's switch, as this tab sees it.
    localStorage.setItem(DOC_KEY, JSON.stringify(plan('b', 'Slow')));
    localStorage.setItem(OTHERS_KEY, JSON.stringify([plan('a', 'Fast')]));
    window.dispatchEvent(new StorageEvent('storage', { key: DOC_KEY }));

    expect(reloads).toBe(1);
  });
});
