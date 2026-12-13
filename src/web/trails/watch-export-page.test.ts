/**
 * The "For your watch" dialog, driven through the real plan viewer in jsdom
 * (the Export menu, a day card, a read-only shared plan) and through a host
 * shaped like the trail page's (no plan, no pace). The files themselves are
 * `@lib/watch-export`'s tests; this checks the page hands the library what it
 * shows, keeps the hiker's fields, and escapes every name.
 *
 * Helpers are copied from `plan-export-page.test.ts` rather than shared.
 */

import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { BUNDLED_PLAN_FILLS, inlinePlanShell } from '../../../scripts/lib/plan-shell';
import { parseGpx } from '@lib/gpx-parser';
import type { PlanDocument } from '@lib/plan-types';
import { UNSUPPORTED_WATCHES, WATCH_BRANDS, WATCH_BRAND_ORDER, WATCH_NOT_TESTED_NOTE } from '@lib/watch-brands';
import { WATCH_FORMATS, WATCH_OFF_ROUTE_NOTE, WATCH_PACE_NOTE, WATCH_WAYPOINTS_NOTE } from '@lib/watch-export';
import { DEFAULT_EXCLUDED_WAYPOINT_TYPES, WATCH_PRESETS } from '@lib/watch-route';
import { loadWatchPrefs, usableWatchPrefs, webWatchPrefsForBrand, type WebWatchPrefs } from './watch-export-prefs';
import { WATCH_LEG_NOTE, WATCH_WHOLE_TRAIL_NOTE, bundledTrailLink, initWatchExport } from './watch-export-ui';

const ROOT = path.resolve(__dirname, '../../..');
const TRAIL_ID = 'watch-fixture';
const TOTAL_KM = 60;
const XSS = '<img src=x onerror=alert(1)>';

vi.mock('./plan-sync', () => ({
  initPlanSync: () => ({ onLocalSave() {} }),
}));

function bundledPlanPageHtml(): string {
  return inlinePlanShell(
    fs.readFileSync(path.join(ROOT, 'src/web/trails/plan-template.html'), 'utf8'),
    fs.readFileSync(path.join(ROOT, 'src/web/trails/plan-shell.html'), 'utf8'),
    BUNDLED_PLAN_FILLS
  );
}

function installLeafletStub(): void {
  const layer = (): object => {
    const obj: object = new Proxy({}, { get: () => () => obj });
    return obj;
  };
  const L = new Proxy({}, { get: (_t, prop) => (prop === 'control' ? { scale: layer, layers: layer } : layer) });
  (globalThis as unknown as { L: unknown }).L = L;
}

const latAt = (km: number): number => -34 - km / 1000;
const lonAt = (km: number): number => 138 + km / 1000;

/**
 * 60 km, a point every 100 m (zigzagging, so thinning it costs accuracy), a
 * route break at km 31, and a climb so a pace has something to time.
 */
function makeTrail() {
  const points = Array.from({ length: TOTAL_KM * 10 + 1 }, (_, i) => ({
    lat: latAt(i / 10),
    lon: lonAt(i / 10) + (i % 2) * 0.0003,
    ele: 100 + (i % 100) * 3,
    dist: i / 10,
  }));
  const wp = (id: string, name: string, type: string, totalDistance: number) => ({
    id,
    name,
    type,
    totalDistance,
    trackIndex: Math.round(totalDistance * 10),
    lat: latAt(totalDistance),
    lon: lonAt(totalDistance),
  });
  return {
    config: { id: TRAIL_ID, name: 'Watch Fixture', shortName: 'WF' },
    track: {
      points,
      totalDistance: TOTAL_KM,
      totalAscent: 0,
      totalDescent: 0,
      breaks: [{ index: 310, displayIndex: 310, km: 31, fromTrack: 'A', toTrack: 'B', straightLineKm: 0.1 }],
    },
    waypoints: [
      wp('w_start', 'Trailhead', 'endpoint', 0),
      wp('w_tank', XSS, 'water-tank', 5),
      wp('w_m10', '10 km', 'milestone', 10),
      wp('w_c20', 'Camp <20>', 'campsite', 20),
      wp('w_hut', 'Ōtaki Hut', 'hut', 35),
      wp('w_town', 'Town', 'town', 40),
      wp('w_end', 'Trail End', 'endpoint', TOTAL_KM),
    ],
  };
}

function storedPlan(): PlanDocument {
  return {
    id: 'plan-fixture',
    trailId: TRAIL_ID,
    name: 'Fixture plan',
    direction: 'NOBO',
    startDate: null,
    stops: [
      { waypointId: 'w_c20', km: 20, name: 'Camp <20>', nights: 1 },
      { waypointId: 'w_town', km: 40, name: 'Town', nights: 1 },
    ],
    resupplyStops: ['w_town'],
    updatedAt: '2026-10-01T00:00:00.000Z',
    version: 1,
  };
}

function blobBytes(blob: Blob): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });
}

let downloads: Array<{ name: string; type: string; bytes: Promise<Uint8Array> }> = [];
const textOf = async (i: number): Promise<string> => new TextDecoder().decode(await downloads[i].bytes);

async function bootPlanPage(options?: Record<string, unknown>): Promise<void> {
  if (!options) localStorage.setItem(`trail-plan-doc-${TRAIL_ID}`, JSON.stringify(storedPlan()));
  document.documentElement.innerHTML = bundledPlanPageHtml()
    .replace(/<!DOCTYPE html>/i, '')
    .replace(/<\/?html[^>]*>/gi, '');
  vi.resetModules();
  const { initPlanViewer } = await import('./plan-viewer');
  await initPlanViewer(TRAIL_ID, makeTrail() as never, options as never);
}

beforeEach(() => {
  localStorage.clear();
  installLeafletStub();
  downloads = [];
  let pending: Blob | null = null;
  URL.createObjectURL = vi.fn((blob: Blob) => {
    pending = blob;
    return 'blob:fixture';
  }) as never;
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    if (pending) downloads.push({ name: this.download, type: pending.type, bytes: blobBytes(pending) });
    pending = null;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  document.documentElement.innerHTML = '';
});

const el = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const dialog = (): HTMLDialogElement => el<HTMLDialogElement>('watch-dialog');
const isOpen = (): boolean => dialog().hasAttribute('open');

function choose(id: string, value: string): void {
  const select = el<HTMLSelectElement>(id);
  select.value = value;
  select.dispatchEvent(new Event('change', { bubbles: true }));
}

function type(id: string, value: string): void {
  const input = el<HTMLInputElement>(id);
  input.value = value;
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

function tick(box: HTMLInputElement, checked: boolean): void {
  box.checked = checked;
  box.dispatchEvent(new Event('change', { bubbles: true }));
}

const typeBox = (t: string): HTMLInputElement => dialog().querySelector(`[data-watch-type="${t}"]`) as HTMLInputElement;
const fileButtons = (): HTMLButtonElement[] => [...dialog().querySelectorAll<HTMLButtonElement>('[data-watch-file]')];
const resultText = (): string => el('watch-result').textContent ?? '';
const storedWatch = (): WebWatchPrefs | undefined => loadWatchPrefs();

describe('For your watch, on the plan page', () => {
  it('opens from the Export menu and waits for the hiker to pick a watch', async () => {
    await bootPlanPage();
    expect(isOpen()).toBe(false);
    el('plan-export').setAttribute('open', '');
    el('export-watch').click();

    expect(isOpen()).toBe(true);
    expect(el<HTMLDetailsElement>('plan-export').open).toBe(false);
    // Every brand is offered, none is chosen, and nothing is made until one is.
    const brands = [...el<HTMLSelectElement>('watch-brand').options].map(o => o.value);
    expect(brands).toEqual(['', ...WATCH_BRAND_ORDER]);
    expect(el<HTMLSelectElement>('watch-brand').value).toBe('');
    expect(el('watch-settings').hidden).toBe(true);
    expect(fileButtons()).toHaveLength(0);
    expect(storedWatch()).toBeUndefined();
  });

  it('seeds the editable budget from the brand, and keeps what the hiker changes', async () => {
    await bootPlanPage();
    el('export-watch').click();
    choose('watch-brand', 'polar');

    const preset = WATCH_PRESETS.polar;
    expect(el<HTMLInputElement>('watch-track-points').value).toBe(String(preset.maxTrackPoints));
    expect(el<HTMLInputElement>('watch-waypoints').value).toBe(String(preset.maxCoursePoints));
    expect(el<HTMLInputElement>('watch-course-name').value).toBe(String(preset.courseNameChars));
    expect(el<HTMLInputElement>('watch-point-name').value).toBe(String(preset.pointNameChars));
    expect(storedWatch()).toMatchObject({ brand: 'polar', format: 'gpx' });

    // Day 1 is 201 source points; a budget of 50 thins it and says by how much.
    expect(resultText()).toContain('All 201 points of the Tracknotes track');
    type('watch-track-points', '50');
    const kept = /(\d+) of 201 points, within (\d+) m of the Tracknotes track/.exec(resultText());
    expect(Number(kept?.[1])).toBeLessThanOrEqual(50);
    expect(Number(kept?.[2])).toBeGreaterThan(0);
    expect(storedWatch()?.budget.maxTrackPoints).toBe(50);

    // The older-model switch and the reset are buttons that fill the same field.
    (dialog().querySelector('[data-watch-budget="older"]') as HTMLButtonElement).click();
    expect(el<HTMLInputElement>('watch-track-points').value).toBe(String(preset.olderModels?.maxTrackPoints));
    (dialog().querySelector('[data-watch-budget="preset"]') as HTMLButtonElement).click();
    expect(el<HTMLInputElement>('watch-track-points').value).toBe(String(preset.maxTrackPoints));

    // A figure the file cannot be made with is said, not replaced, and not stored.
    type('watch-track-points', '');
    expect(resultText()).toContain('Track points must be a whole number from 2 to 100000.');
    expect(fileButtons()).toHaveLength(0);
    expect(storedWatch()?.budget.maxTrackPoints).toBe(preset.maxTrackPoints);

    // Nor is it stored by the next change to another control: the last good figure is kept.
    type('watch-track-points', '5000');
    type('watch-track-points', '999999');
    expect(resultText()).toContain('Track points must be a whole number from 2 to 100000.');
    const box = dialog().querySelector('[data-watch-type]') as HTMLInputElement;
    box.click();
    expect(storedWatch()?.budget.maxTrackPoints).toBe(5000);
    expect(el<HTMLInputElement>('watch-track-points').value).toBe('999999');
    expect(fileButtons()).toHaveLength(0);
    box.click();
    type('watch-track-points', '');
    box.click();
    expect(storedWatch()?.budget.maxTrackPoints).toBe(5000);
    box.click();
    (dialog().querySelector('[data-watch-budget="preset"]') as HTMLButtonElement).click();
    expect(el<HTMLInputElement>('watch-track-points').value).toBe(String(preset.maxTrackPoints));
    expect(fileButtons().length).toBeGreaterThan(0);

    // Reopened, the dialog is as it was left.
    el('watch-close').click();
    expect(isOpen()).toBe(false);
    el('export-watch').click();
    expect(el<HTMLSelectElement>('watch-brand').value).toBe('polar');
    expect(el('watch-settings').hidden).toBe(false);
  });

  it('downloads a day as one watch GPX, with the type checklist in view', async () => {
    await bootPlanPage();
    el('export-watch').click();
    choose('watch-brand', 'coros');

    expect(el<HTMLSelectElement>('watch-range').value).toBe('day');
    expect(el<HTMLSelectElement>('watch-day').value).toBe('0');
    // The types on day 1, with the initial exclusions unticked where the hiker can see them.
    expect(DEFAULT_EXCLUDED_WAYPOINT_TYPES).toContain('milestone');
    expect(typeBox('milestone').checked).toBe(false);
    expect(typeBox('water-tank').checked).toBe(true);
    expect(typeBox('campsite').checked).toBe(true);
    expect(typeBox('town')).toBeNull();
    expect(resultText()).toContain('3 of 4 waypoints. Left out: Mile marker × 1 (types not ticked)');
    expect(dialog().textContent).toContain(WATCH_WAYPOINTS_NOTE);

    tick(typeBox('milestone'), true);
    expect(resultText()).toContain('4 of 4 waypoints');
    expect(storedWatch()?.excludeTypes).not.toContain('milestone');

    expect(fileButtons()).toHaveLength(1);
    fileButtons()[0].click();
    expect(downloads).toHaveLength(1);
    expect(downloads[0].name).toBe('wf-d1-trailhead-camp-20-watch.gpx');
    expect(downloads[0].type).toContain('application/gpx+xml');
    const parsed = parseGpx(await textOf(0));
    expect(parsed.tracks).toHaveLength(1);
    expect(parsed.tracks[0].segments).toHaveLength(1);
    expect(parsed.waypoints.map(wp => wp.name)).toContain('10 km');
    // The night stop is the plan's, whatever the checklist says.
    expect(parsed.waypoints.map(wp => wp.name)).toContain('Camp <20>');
  });

  it('opens on the day whose card was pressed, and gives a file per stretch across a route break', async () => {
    await bootPlanPage();
    const dayButtons = [...document.querySelectorAll<HTMLButtonElement>('#days-list [data-watch-day]')];
    expect(dayButtons).toHaveLength(3);
    dayButtons[1].click();

    expect(isOpen()).toBe(true);
    // The card was not selected by the press.
    expect(document.querySelector('#days-list .day-card.selected')).toBeNull();
    choose('watch-brand', 'garmin');
    expect(el<HTMLSelectElement>('watch-range').value).toBe('day');
    expect(el<HTMLSelectElement>('watch-day').value).toBe('1');

    // Day 2 is km 20 to 40, cut by the break at km 31.
    expect(resultText()).toContain('2 files');
    const names = [...dialog().querySelectorAll('.watch-file-name')].map(n => n.textContent);
    // Each part is named by its own ends: no place sits at this break, so the first says where it starts.
    expect(names).toEqual(['WF D2a Camp <2→', 'WF D2b Town']);
    const buttons = fileButtons();
    expect(buttons.map(b => b.dataset.watchFile)).toEqual(['0', '1', 'all']);
    buttons[2].click();
    expect(downloads.map(d => d.name)).toEqual(['wf-d2a-camp-20-watch.gpx', 'wf-d2b-town-watch.gpx']);
    for (const i of [0, 1]) {
      const parsed = parseGpx(await textOf(i));
      expect(parsed.tracks).toHaveLength(1);
      expect(parsed.tracks[0].segments).toHaveLength(1);
    }
  });

  it('offers several days, two waypoints and the whole trail, the last with its measured error', async () => {
    await bootPlanPage();
    el('export-watch').click();
    choose('watch-brand', 'other');
    expect([...el<HTMLSelectElement>('watch-range').options].map(o => o.value)).toEqual([
      'day',
      'days',
      'leg',
      'waypoints',
      'whole',
    ]);

    choose('watch-range', 'days');
    expect(el('watch-range-days').hidden).toBe(false);
    expect(el('watch-range-day').hidden).toBe(true);
    choose('watch-day-from', '0');
    choose('watch-day-to', '1');
    expect([...dialog().querySelectorAll('.watch-file-name')].map(n => n.textContent)).toEqual([
      'WF D1-2a TH→',
      'WF D1-2b Town',
    ]);

    choose('watch-range', 'waypoints');
    choose('watch-wp-from', 'w_town');
    choose('watch-wp-to', 'w_hut');
    // Either order: the stretch runs the way the route is walked.
    expect(dialog().querySelector('.watch-file-facts')?.textContent).toContain('5.0 km');
    fileButtons()[0].click();
    expect(downloads[0].name).toBe('wf-otaki-hut-town-watch.gpx');

    choose('watch-range', 'whole');
    expect(el('watch-range-note').textContent).toBe(WATCH_WHOLE_TRAIL_NOTE);
    // Named from the places at the trail's two ends, each part by its own.
    expect([...dialog().querySelectorAll('.watch-file-name')].map(n => n.textContent)).toEqual([
      'WF a Trailhead→',
      'WF b →Trail End',
    ]);
    type('watch-track-points', '20');
    // One line per stretch either side of the break, each held to the budget.
    const first = /(\d+) of 310 points, within (\d+) m of the Tracknotes track/.exec(resultText());
    const second = /(\d+) of 291 points, within (\d+) m of the Tracknotes track/.exec(resultText());
    for (const kept of [first, second]) {
      expect(Number(kept?.[1])).toBeLessThanOrEqual(20);
      expect(Number(kept?.[2])).toBeGreaterThan(0);
    }
  });

  it('offers a resupply leg of the plan, from one ticked stop to the next', async () => {
    await bootPlanPage();
    el('export-watch').click();
    choose('watch-brand', 'coros');
    choose('watch-range', 'leg');
    expect(el('watch-range-leg').hidden).toBe(false);
    const legs = [...el<HTMLSelectElement>('watch-leg').options].map(o => o.textContent);
    expect(legs).toHaveLength(2);
    expect(legs[0]).toContain('→ Town (40.0 km)');
    expect(legs[1]).toMatch(/^Town → .+\(20\.0 km\)$/);

    // The second leg, km 40 to 60, is one stretch past the break.
    choose('watch-leg', '1');
    expect(fileButtons()).toHaveLength(1);
    expect(dialog().querySelector('.watch-file-facts')?.textContent).toContain('20.0 km');
    expect(el('watch-range-note').textContent).toBe(WATCH_LEG_NOTE);
  });

  it('offers FIT under Garmin only, timed from the pace in the plan page header', async () => {
    await bootPlanPage();
    el('export-watch').click();
    choose('watch-brand', 'coros');
    expect(dialog().querySelector('input[name="watch-format"]')).toBeNull();
    expect(el('watch-fit').hidden).toBe(true);

    choose('watch-brand', 'garmin');
    const formats = [...dialog().querySelectorAll<HTMLInputElement>('input[name="watch-format"]')];
    expect(formats.map(f => f.value)).toEqual(['gpx', 'fit']);
    expect(formats[1].closest('label')?.textContent).toContain('USB');
    expect(el<HTMLInputElement>('watch-ascii').checked).toBe(false);
    expect(el('watch-steps').textContent).toContain(WATCH_BRANDS.garmin.steps[0]);

    tick(formats[1], true);
    expect(el('watch-fit').hidden).toBe(false);
    // The pace is the header's (Average, 4 km/h), shown and editable; ASCII starts on for FIT.
    expect(el<HTMLSelectElement>('plan-pace').value).toBe('average');
    expect(el<HTMLInputElement>('watch-pace').value).toBe('4');
    expect(el<HTMLInputElement>('watch-ascii').checked).toBe(true);
    expect(dialog().textContent).toContain(WATCH_PACE_NOTE);
    // A plan day is timed over the climb; a stretch with no day card behind it is timed flat.
    expect(el('watch-pace-model').textContent).toContain('slower uphill');
    choose('watch-range', 'waypoints');
    expect(el('watch-pace-model').textContent).toContain('every kilometre');
    choose('watch-range', 'day');
    expect(el('watch-steps').textContent).toContain(WATCH_BRANDS.garmin.fitSteps?.[1]);
    // The same clock as the day card: its hours are the course's.
    const cardHours = document.querySelector('#days-list .day-card[data-day-index="0"]')?.textContent ?? '';
    const hours = Number(/([\d.]+) h at your pace/.exec(resultText())?.[1]);
    expect(cardHours).toContain(`~${Math.round(hours * 10) / 10}h`);

    type('watch-pace', '');
    expect(resultText()).toContain('Enter your pace');
    expect(fileButtons()).toHaveLength(0);
    // A figure under the field's floor is refused where it is typed, not written as a course of years.
    type('watch-pace', '0.0001');
    expect(resultText()).toContain('Enter your pace, from 0.1 to 200 km/h');
    expect(el('watch-pace').getAttribute('aria-invalid')).toBe('true');
    expect(fileButtons()).toHaveLength(0);
    type('watch-pace', '5');
    expect(el('watch-pace').hasAttribute('aria-invalid')).toBe(false);
    fileButtons()[0].click();
    expect(downloads[0].name).toBe('wf-d1-trailhead-camp-20-watch.fit');
    expect(downloads[0].type).toBe(WATCH_FORMATS.fit.mimeType);
    const bytes = await downloads[0].bytes;
    expect(String.fromCharCode(...bytes.slice(8, 12))).toBe('.FIT');
    // The plan page has a pace of its own, so the dialog's is not kept in its place.
    expect(storedWatch()?.paceKmh).toBeUndefined();
    expect(storedWatch()?.format).toBe('fit');
  });

  it('shows the brand’s steps, that they are untested, and the watches that cannot follow a route', async () => {
    await bootPlanPage();
    el('export-watch').click();
    choose('watch-brand', 'suunto');
    const steps = el('watch-steps');
    for (const step of WATCH_BRANDS.suunto.steps) expect(steps.textContent).toContain(step);
    expect(steps.textContent).toContain(WATCH_BRANDS.suunto.models);
    expect(steps.textContent).toContain(WATCH_NOT_TESTED_NOTE);
    for (const watch of UNSUPPORTED_WATCHES) expect(dialog().textContent).toContain(watch.label);
  });

  it('escapes every name it shows', async () => {
    await bootPlanPage();
    el('export-watch').click();
    choose('watch-brand', 'garmin');
    choose('watch-range', 'waypoints');
    expect(dialog().querySelector('img')).toBeNull();
    expect(el<HTMLSelectElement>('watch-wp-from').textContent).toContain(XSS);
    expect(el<HTMLSelectElement>('watch-day').textContent).toContain('Camp <20>');
    expect(document.querySelector('#days-list img')).toBeNull();
  });

  it('closes on a click on the backdrop, but not on a drag that ends or begins there', async () => {
    await bootPlanPage();
    el('export-watch').click();
    choose('watch-brand', 'garmin');
    const press = (target: HTMLElement): boolean =>
      target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    const release = (target: HTMLElement): boolean =>
      target.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    const click = (target: HTMLElement): boolean => target.dispatchEvent(new MouseEvent('click', { bubbles: true }));

    // Selecting a figure and letting go outside the dialog: the click lands on the dialog element.
    press(el('watch-track-points'));
    release(dialog());
    click(dialog());
    expect(isOpen()).toBe(true);

    // The reverse drag, from the backdrop into the dialog: the click lands on the dialog element too.
    press(dialog());
    release(el('watch-track-points'));
    click(dialog());
    expect(isOpen()).toBe(true);

    press(dialog());
    release(dialog());
    click(dialog());
    expect(isOpen()).toBe(false);
  });

  it('closes on Escape and hands focus back', async () => {
    await bootPlanPage();
    const dayButton = document.querySelector<HTMLButtonElement>('#days-list [data-watch-day="0"]')!;
    dayButton.click();
    expect(isOpen()).toBe(true);
    dialog().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(isOpen()).toBe(false);
    expect(document.activeElement).toBe(dayButton);
  });

  it('says so when a day ends off the route', async () => {
    const trail = makeTrail();
    Object.assign(trail.waypoints[3], { offTrailKm: 1.2, accessMode: 'foot' });
    localStorage.setItem(`trail-plan-doc-${TRAIL_ID}`, JSON.stringify(storedPlan()));
    document.documentElement.innerHTML = bundledPlanPageHtml()
      .replace(/<!DOCTYPE html>/i, '')
      .replace(/<\/?html[^>]*>/gi, '');
    vi.resetModules();
    const { initPlanViewer } = await import('./plan-viewer');
    await initPlanViewer(TRAIL_ID, trail as never);
    const offRoute = document.querySelector('#days-list .day-card[data-day-index="0"]')?.textContent ?? '';
    el('export-watch').click();
    choose('watch-brand', 'garmin');
    // The day card counts the walk to the camp; the watch's course stops at the turn-off.
    expect(offRoute).toContain('off route');
    expect(el('watch-range-note').textContent).toBe(WATCH_OFF_ROUTE_NOTE);
    expect(el('watch-range-note').hidden).toBe(false);
    choose('watch-day', '2');
    expect(el('watch-range-note').hidden).toBe(true);
  });

  it('exports a read-only shared plan, leaving the reader’s plan preferences for the trail alone', async () => {
    await bootPlanPage({ readOnly: true, preloadedPlan: storedPlan() });
    el('export-watch').click();
    choose('watch-brand', 'garmin');
    expect(fileButtons()).toHaveLength(1);
    fileButtons()[0].click();
    expect(downloads[0].name).toBe('wf-d1-trailhead-camp-20-watch.gpx');
    expect(localStorage.getItem(`trail-plan-ui-${TRAIL_ID}`)).toBeNull();
    // The watch is the reader's own and is not keyed by trail, so it is kept.
    expect(storedWatch()?.brand).toBe('garmin');
  });
});

describe('For your watch, on a page with no plan (the trail page)', () => {
  function bootHost(stored?: WebWatchPrefs) {
    let saved = stored;
    const controller = initWatchExport({
      trail: () => makeTrail(),
      link: () => 'https://tracknotes.info/trails/watch-fixture/',
      prefs: () => saved,
      savePrefs: prefs => {
        saved = prefs;
      },
      now: () => new Date(2027, 0, 2, 7, 30),
    });
    return { controller, saved: () => saved };
  }

  it('offers no days, and asks for a pace before it writes a FIT', async () => {
    const host = bootHost();
    host.controller.open();
    choose('watch-brand', 'garmin');
    expect([...el<HTMLSelectElement>('watch-range').options].map(o => o.value)).toEqual(['waypoints', 'whole']);
    expect(el('watch-range-day').hidden).toBe(true);
    // First to last waypoint: both stretches either side of the break.
    expect(fileButtons().map(b => b.dataset.watchFile)).toEqual(['0', '1', 'all']);
    fileButtons()[0].click();
    expect(await textOf(0)).toContain('https://tracknotes.info/trails/watch-fixture/');

    tick(dialog().querySelector('input[name="watch-format"][value="fit"]') as HTMLInputElement, true);
    expect(el<HTMLInputElement>('watch-pace').value).toBe('');
    expect(el<HTMLInputElement>('watch-pace').required).toBe(true);
    expect(el<HTMLInputElement>('watch-start').value).toBe('2027-01-02T07:30');
    expect(resultText()).toContain('Enter your pace');
    expect(fileButtons()).toHaveLength(0);

    type('watch-pace', '3.5');
    expect(fileButtons().length).toBeGreaterThan(0);
    expect(host.saved()).toMatchObject({ brand: 'garmin', format: 'fit', paceKmh: 3.5 });

    // The pace typed here is where the field starts next time.
    el('watch-close').click();
    host.controller.open();
    expect(el<HTMLInputElement>('watch-pace').value).toBe('3.5');
  });

  it('names the whole trail by the trail, not by a waypoint that sits near an end', () => {
    const names = (waypoints: unknown[], breaks: unknown[]): (string | null)[] => {
      const trail = makeTrail();
      trail.waypoints = waypoints as never;
      trail.track.breaks = breaks as never;
      initWatchExport({
        trail: () => trail,
        prefs: () => webWatchPrefsForBrand('garmin'),
        savePrefs: () => {},
      }).open();
      choose('watch-range', 'whole');
      return [...dialog().querySelectorAll('.watch-file-name')].map(n => n.textContent);
    };
    const all = makeTrail().waypoints;
    const breaks = makeTrail().track.breaks;

    // One file. A place at one end only, then at neither: the trail's name either way.
    expect(names(all.slice(0, 6), [])).toEqual(['WF']);
    expect(names(all.slice(1, 6), [])).toEqual(['WF']);
    fileButtons()[0].click();
    expect(downloads[0].name).toBe('wf-watch.gpx');

    // A route with a break: each lettered part by the ends the library finds for it, and the
    // arrow says which end that is. With a place at the start only, the last part has none.
    expect(names(all.slice(0, 6), breaks)).toEqual(['WF a Trailhead→', 'WF b']);
    expect(names(all.slice(1, 6), breaks)).toEqual(['WF a', 'WF b']);
  });

  it('says when a waypoint was moved off the first point, is still on it, or shares a point with another', () => {
    const { controller } = bootHost({ ...webWatchPrefsForBrand('garmin'), excludeTypes: [] });
    controller.open();
    choose('watch-range', 'whole');
    // The trailhead is at km 0: the library moves it in from the file's first point.
    expect(resultText()).toContain('moved a short way along the route, to a point the file keeps');
    expect(resultText()).not.toContain('on the first point of the route');
    expect(resultText()).not.toContain('a point of the route with another');

    // Two track points leave nowhere to move it to.
    type('watch-track-points', '2');
    expect(resultText()).toContain('on the first point of the route, where some watch apps do not show one');
    // And nowhere to keep the waypoints apart.
    expect(resultText()).toContain('a point of the route with another, where some watch apps show only one');
  });

  it('takes a trail whose waypoints are loosely filled, as an import’s can be', async () => {
    const trail = makeTrail();
    // No name and no type; and one with nowhere to put it.
    trail.waypoints.splice(1, 0, { id: 'w_loose', lat: latAt(2), lon: lonAt(2), totalDistance: 2 } as never);
    trail.waypoints.push({ id: 'w_nowhere', name: 'Nowhere' } as never);
    const controller = initWatchExport({
      trail: () => trail,
      prefs: () => ({ ...webWatchPrefsForBrand('garmin'), format: 'fit', excludeTypes: [], paceKmh: 4 }),
      savePrefs: () => {},
    });
    controller.open();
    choose('watch-range', 'waypoints');
    const ends = [...el<HTMLSelectElement>('watch-wp-from').options].map(o => o.value);
    expect(ends).toContain('w_loose');
    expect(ends).not.toContain('w_nowhere');
    // Unclassified, so it has a row in the checklist, and the FIT is written with it.
    expect(typeBox('waypoint')).not.toBeNull();
    expect(fileButtons().length).toBeGreaterThan(0);
    expect(resultText()).not.toContain('could not be made');
  });
});

describe('watch export preferences', () => {
  it('remembers the watch for the device, not for one trail', async () => {
    await bootPlanPage();
    el('export-watch').click();
    choose('watch-brand', 'suunto');
    type('watch-waypoints', '80');
    expect(JSON.parse(localStorage.getItem('tracknotes:watch-export') ?? '{}')).toMatchObject({
      brand: 'suunto',
      budget: { maxCoursePoints: 80 },
    });
    expect(localStorage.getItem(`trail-plan-ui-${TRAIL_ID}`) ?? '').not.toContain('suunto');

    // Another trail's page starts from the same watch.
    initWatchExport({ trail: () => makeTrail(), prefs: loadWatchPrefs, savePrefs: () => {} }).open();
    expect(el<HTMLSelectElement>('watch-brand').value).toBe('suunto');
    expect(el<HTMLInputElement>('watch-waypoints').value).toBe('80');
  });

  it('refuses a stored value the dialog could not have written', () => {
    expect(usableWatchPrefs(null)).toBeUndefined();
    expect(usableWatchPrefs({ brand: 'casio' })).toBeUndefined();
    // A brand without FIT never comes back with it; a broken figure falls back to the brand's.
    expect(
      usableWatchPrefs({ brand: 'coros', format: 'fit', budget: { maxTrackPoints: 'lots' }, paceKmh: 1e-9 })
    ).toEqual({
      brand: 'coros',
      format: 'gpx',
      budget: {
        maxTrackPoints: WATCH_PRESETS.coros.maxTrackPoints,
        maxCoursePoints: WATCH_PRESETS.coros.maxCoursePoints,
        courseNameChars: WATCH_PRESETS.coros.courseNameChars,
        pointNameChars: WATCH_PRESETS.coros.pointNameChars,
      },
      excludeTypes: [...DEFAULT_EXCLUDED_WAYPOINT_TYPES],
    });
  });

  it('links a bundled trail’s page from any page under it', () => {
    expect(bundledTrailLink({ origin: 'https://tracknotes.info', pathname: '/trails/heysen/plan.html' })).toBe(
      'https://tracknotes.info/trails/heysen/'
    );
    expect(bundledTrailLink({ origin: 'https://tracknotes.info', pathname: '/my-trail.html' })).toBeUndefined();
  });
});
