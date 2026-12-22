/**
 * Using the planner by hand, in jsdom: what a redraw does to the click and the
 * focus, reaching every control from the keyboard, undoing a removed stop, and
 * what the page says when it cannot save or load. No Leaflet: none of it needs
 * the map.
 *
 * The trail is 70 km, one point every 10 km, flat, with places to sleep at
 * km 10 (Camp One), 30 (Salida), 45 (High Hut) and 60 (Camp Two).
 */

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BUNDLED_PLAN_FILLS, inlinePlanShell } from '../../../scripts/lib/plan-shell';

const DIR = path.resolve(__dirname);
const TRAIL_ID = 'use-fixture';
const DOC_KEY = `trail-plan-doc-${TRAIL_ID}`;

const $ = (id: string): HTMLElement => {
  const node = document.getElementById(id);
  if (!node) throw new Error(`missing #${id}`);
  return node;
};

function makeTrail() {
  const at = (km: number) => ({ lat: -34 - km / 1000, lon: 138 + km / 1000 });
  const wp = (id: string, name: string, type: string, km: number) => ({ id, name, type, totalDistance: km, ...at(km) });
  return {
    config: { id: TRAIL_ID, name: 'Use Fixture', direction: { default: 'Southbound', reversed: 'Northbound' } },
    track: {
      points: [0, 10, 20, 30, 40, 50, 60, 70].map(km => ({ ...at(km), ele: 100, dist: km })),
      totalDistance: 70,
      totalAscent: 0,
      totalDescent: 0,
    },
    waypoints: [
      wp('w_start', 'Trailhead', 'endpoint', 0),
      wp('w_camp1', 'Camp One', 'campsite', 10),
      wp('w_town', 'Salida', 'town', 30),
      wp('w_hut', 'High Hut', 'hut', 45),
      wp('w_camp2', 'Camp Two', 'campsite', 60),
      wp('w_end', 'Trail End', 'endpoint', 70),
    ],
  };
}

function mountPage(): void {
  const html = inlinePlanShell(
    fs.readFileSync(path.join(DIR, 'plan-template.html'), 'utf8'),
    fs.readFileSync(path.join(DIR, 'plan-shell.html'), 'utf8'),
    BUNDLED_PLAN_FILLS
  );
  document.documentElement.innerHTML = html.replace(/<!DOCTYPE html>/i, '').replace(/<\/?html[^>]*>/gi, '');
}

async function boot(tab: 'days' | 'stops' | 'resupply' = 'stops'): Promise<void> {
  mountPage();
  vi.resetModules();
  const { initPlanViewer } = await import('./plan-viewer');
  await initPlanViewer(TRAIL_ID, makeTrail() as never);
  if (tab !== 'days') document.querySelector<HTMLElement>(`.tab-btn[data-tab="${tab}"]`)!.click();
}

const stopItem = (name: string): HTMLElement => {
  const found = [...document.querySelectorAll<HTMLElement>('#stops-list .stop-item')].find(
    item => item.querySelector('.stop-name')?.textContent?.trim() === name
  );
  if (!found) throw new Error(`no stop row for ${name}`);
  return found;
};
const clickRow = (name: string): void => stopItem(name).querySelector<HTMLElement>('.stop-row')!.click();
const saved = () => JSON.parse(localStorage.getItem(DOC_KEY) ?? 'null');
const flushSave = (): void => void vi.advanceTimersByTime(900);
const press = (el: Element, key: string): boolean =>
  el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));

beforeEach(() => {
  (HTMLCanvasElement.prototype as unknown as { getContext: () => unknown }).getContext = () => null;
  localStorage.clear();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('a redraw under the hiker', () => {
  it('waits for the click when leaving a changed field caused it', async () => {
    await boot('days');
    const suggest = document.querySelector<HTMLElement>('[data-nd-action="suggest"]')!;
    const days = document.querySelector<HTMLInputElement>('[data-nd="days"]')!;
    days.value = '2';
    // What a browser does when the button is pressed with the field still focused.
    suggest.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    days.dispatchEvent(new Event('change', { bubbles: true }));
    expect(suggest.isConnected).toBe(true);
    suggest.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    suggest.click();
    vi.advanceTimersByTime(1);
    expect(document.querySelectorAll('.nd-option').length).toBeGreaterThan(0);
    expect(document.querySelector<HTMLInputElement>('[data-nd="days"]')!.value).toBe('2');
  });

  it('is only held back for so long by a mouse button the page never sees released', async () => {
    await boot('days');
    $('plan-pace').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    const hours = $('plan-daily-hours') as HTMLInputElement;
    hours.value = '6';
    hours.dispatchEvent(new Event('change'));
    expect($('next-days-body').textContent).toContain('about 8 h');
    vi.advanceTimersByTime(1000);
    expect($('next-days-body').textContent).toContain('about 6 h');
  });

  it('keeps the focus on the control that caused it, and on its neighbour once it is used up', async () => {
    await boot();
    clickRow('Salida');
    const nights = (delta: string) =>
      stopItem('Salida').querySelector<HTMLButtonElement>(`.nights-btn[data-nights-delta="${delta}"]`)!;
    nights('1').focus();
    nights('1').click();
    expect(document.activeElement).toBe(nights('1'));
    nights('-1').focus();
    nights('-1').click();
    expect(nights('-1').disabled).toBe(true);
    expect(document.activeElement).toBe(nights('1'));
  });

  it('keeps the caret in a note another tab saved around', async () => {
    await boot();
    clickRow('Salida');
    flushSave();
    const note = stopItem('Salida').querySelector<HTMLInputElement>('.stop-note')!;
    note.focus();
    note.value = 'ring first';
    note.dispatchEvent(new Event('input', { bubbles: true }));
    note.setSelectionRange(4, 4);
    localStorage.setItem(DOC_KEY, JSON.stringify({ ...saved(), name: 'Renamed elsewhere' }));
    window.dispatchEvent(new StorageEvent('storage', { key: DOC_KEY }));
    const after = document.activeElement as HTMLInputElement;
    expect(after.isConnected && after.classList.contains('stop-note')).toBe(true);
    expect([after.value, after.selectionStart]).toEqual(['ring first', 4]);
  });
});

describe('the planner from the keyboard', () => {
  it('ticks and unticks a stop with Space or Enter, and says which it is', async () => {
    await boot();
    const row = () => stopItem('High Hut').querySelector<HTMLElement>('.stop-row')!;
    expect([row().tabIndex, row().getAttribute('role'), row().getAttribute('aria-checked')]).toEqual([
      0,
      'checkbox',
      'false',
    ]);
    expect(row().getAttribute('aria-label')).toBe('High Hut, Hut / shelter, 45.0 km');
    row().focus();
    // Handled, so Space does not also scroll the list.
    expect(press(row(), ' ')).toBe(false);
    expect(row().getAttribute('aria-checked')).toBe('true');
    expect(document.activeElement).toBe(row());
    press(row(), 'Enter');
    expect(row().getAttribute('aria-checked')).toBe('false');
  });

  it('leaves a space typed into a note alone', async () => {
    await boot();
    clickRow('High Hut');
    const note = stopItem('High Hut').querySelector<HTMLElement>('.stop-note')!;
    expect(press(note, ' ')).toBe(true);
    expect(note.getAttribute('aria-label')).toBe('Note for High Hut');
    expect(stopItem('High Hut').classList.contains('is-stop')).toBe(true);
  });

  it('selects a day with the button on its card', async () => {
    await boot();
    clickRow('Salida');
    document.querySelector<HTMLElement>('.tab-btn[data-tab="days"]')!.click();
    const button = () => document.querySelectorAll<HTMLButtonElement>('button.day-card-number')[1];
    expect(button().getAttribute('aria-pressed')).toBe('false');
    button().focus();
    button().click();
    expect($('datasheet-title').textContent).toBe('Day 2');
    expect(button().getAttribute('aria-pressed')).toBe('true');
    expect(document.activeElement).toBe(button());
  });

  it('folds a section from its button and moves between the tabs with the arrows', async () => {
    await boot('days');
    const header = document.querySelector<HTMLElement>('[data-collapse="next-days"]')!;
    expect(header.tagName).toBe('BUTTON');
    header.click();
    expect(header.getAttribute('aria-expanded')).toBe('false');

    const tab = (name: string) => $(`tab-btn-${name}`);
    tab('days').focus();
    press(tab('days'), 'ArrowLeft');
    expect(document.activeElement).toBe(tab('resupply'));
    expect(tab('resupply').getAttribute('aria-selected')).toBe('true');
    expect(tab('days').tabIndex).toBe(-1);
    expect($('tab-resupply').classList.contains('active')).toBe(true);
  });
});

describe('the printed plan', () => {
  it('names the direction as the trail does, not by how it is stored', async () => {
    await boot();
    clickRow('Salida');
    window.dispatchEvent(new Event('beforeprint'));
    expect($('plan-print').textContent).toContain('Use Fixture · Southbound ·');
    expect($('plan-print').textContent).not.toContain('NOBO');
    $('direction-toggle').click();
    window.dispatchEvent(new Event('beforeprint'));
    expect($('plan-print').textContent).toContain('Use Fixture · Northbound ·');
  });
});

describe('a planner whose trail did not load', () => {
  it('says the plan is safe and offers to try again', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    localStorage.setItem(DOC_KEY, '{"kept":true}');
    mountPage();
    vi.resetModules();
    const { planPage } = await import('./plan-reload');
    const reload = vi.spyOn(planPage, 'reload').mockImplementation(() => {});
    const { initPlanViewer } = await import('./plan-viewer');
    await initPlanViewer(TRAIL_ID);
    vi.unstubAllGlobals();

    expect(document.body.textContent).toContain('Plans saved in this browser are still here');
    expect(localStorage.getItem(DOC_KEY)).toBe('{"kept":true}');
    $('plan-retry').click();
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe('undoing a removed stop', () => {
  const undoButton = () => $('undo-bar').querySelector('button');

  it('puts the stop back with its nights, note and booked tick', async () => {
    await boot();
    clickRow('High Hut');
    expect(undoButton()).toBeNull();
    stopItem('High Hut').querySelector<HTMLElement>('.nights-btn[data-nights-delta="1"]')!.click();
    stopItem('High Hut').querySelector<HTMLElement>('.stop-booked-check')!.click();
    const note = stopItem('High Hut').querySelector<HTMLInputElement>('.stop-note')!;
    note.value = 'ref ABC123';
    note.dispatchEvent(new Event('input', { bubbles: true }));
    flushSave();
    const before = saved().stops;

    clickRow('High Hut');
    flushSave();
    expect(saved().stops).toEqual([]);
    expect($('undo-bar').textContent).toContain('Removed High Hut');
    undoButton()!.click();
    flushSave();
    expect(saved().stops).toEqual(before);
    expect($('undo-bar').textContent).toBe('');
  });

  it('keeps what another tab changed in between, and goes with the next edit', async () => {
    await boot();
    clickRow('High Hut');
    clickRow('High Hut');
    flushSave();
    const other = { waypointId: 'w_camp1', km: 10, name: 'Camp One', nights: 3 };
    localStorage.setItem(DOC_KEY, JSON.stringify({ ...saved(), stops: [other] }));
    undoButton()!.click();
    flushSave();
    expect(saved().stops.map((stop: { name: string }) => stop.name)).toEqual(['Camp One', 'High Hut']);

    clickRow('High Hut');
    expect(undoButton()).not.toBeNull();
    clickRow('Salida');
    expect(undoButton()).toBeNull();
  });

  it('covers using a suggested plan', async () => {
    await boot('days');
    document.querySelector<HTMLElement>('[data-nd-action="suggest"]')!.click();
    document.querySelector<HTMLElement>('[data-nd-action="apply"]')!.click();
    flushSave();
    expect(saved().stops.length).toBeGreaterThan(0);
    expect($('undo-bar').textContent).toMatch(/^Added \d stops?Undo$/);
    undoButton()!.click();
    flushSave();
    expect(saved().stops).toEqual([]);
  });
});

describe('a save the browser refuses', () => {
  const leavingAsks = (): boolean => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));

  it('says why and what to do, and asks before the page goes', async () => {
    await boot();
    clickRow('Salida');
    flushSave();
    expect(leavingAsks()).toBe(false);

    const refuse = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    clickRow('High Hut');
    flushSave();
    expect($('save-status').textContent).toMatch(/storage is full or blocked. Export or print/);
    expect($('save-status').getAttribute('role')).toBe('alert');
    expect(leavingAsks()).toBe(true);

    refuse.mockRestore();
    clickRow('Camp Two');
    flushSave();
    expect($('save-status').textContent).toBe('Saved');
    expect(saved().stops).toHaveLength(3);
    expect(leavingAsks()).toBe(false);
  });
});

describe('planning from a location', () => {
  it('can go back to the trail start before there is any stop', async () => {
    vi.stubGlobal('navigator', {
      geolocation: {
        // Level with km 40 of the fixture.
        getCurrentPosition: (ok: (p: unknown) => void) => ok({ coords: { latitude: -34.04, longitude: 138.04 } }),
      },
    });
    await boot('days');
    const from = () => document.querySelector('.nd-from-name')!.textContent;
    const toggle = () => document.querySelector<HTMLElement>('[data-nd-action="toggle-from"]');
    expect(toggle()).toBeNull();
    document.querySelector<HTMLElement>('[data-nd-action="locate"]')!.click();
    expect(from()).toBe('Your location · 40.0 km');
    expect(toggle()!.textContent).toBe('From the trail start');
    toggle()!.click();
    expect(from()).toBe('Trailhead · 0.0 km');
    toggle()!.click();
    expect(from()).toBe('Your location · 40.0 km');
    vi.unstubAllGlobals();
  });
});

describe('the plan in one line', () => {
  const summary = () => document.querySelector('.days-summary')?.textContent?.replace(/\s+/g, ' ').trim();
  const setStart = (iso: string) => {
    ($('plan-start-date') as HTMLInputElement).value = iso;
    $('plan-start-date').dispatchEvent(new Event('change'));
  };

  it('counts the days and says where and when the plan ends, rest days included', async () => {
    await boot();
    expect(summary()).toBeUndefined();
    clickRow('Camp One');
    // 60 km after it is over a day at 8 h: not planned yet.
    expect(summary()).toBe('1 walking day · 10.0 km Planned as far as Camp One');
    clickRow('Camp One');
    clickRow('Salida');
    clickRow('High Hut');
    stopItem('Salida').querySelector<HTMLElement>('.nights-btn[data-nights-delta="1"]')!.click();
    setStart('2027-02-27');
    expect(summary()).toBe('3 walking days · 1 rest day · 70.0 km Reaches Trail End on Tue, 2 Mar 2027');
  });
});
