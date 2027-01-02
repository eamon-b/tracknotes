/** The plan page's water carries, through the real markup and viewer. */
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, expect, it, vi } from 'vitest';
import { WATER_CARRY_CAVEAT } from '@lib/recorded-water';
import { BUNDLED_PLAN_FILLS, inlinePlanShell } from '../../../scripts/lib/plan-shell';

const read = (file: string) => fs.readFileSync(path.resolve(__dirname, file), 'utf8');

const place = (name: string, type: string, totalDistance: number, over: object = {}) => ({
  id: `w_${totalDistance}`,
  name,
  type,
  totalDistance,
  lat: -34 - totalDistance / 1000,
  lon: 138,
  ...over,
});

beforeEach(async () => {
  (HTMLCanvasElement.prototype as unknown as { getContext: () => unknown }).getContext = () =>
    new Proxy({}, { get: () => () => ({ addColorStop() {}, width: 0 }) });
  window.localStorage.clear();
  const html = inlinePlanShell(read('plan-template.html'), read('plan-shell.html'), BUNDLED_PLAN_FILLS);
  document.documentElement.innerHTML = html.replace(/<!DOCTYPE html>/i, '').replace(/<\/?html[^>]*>/gi, '');
  vi.resetModules();
  const { initPlanViewer } = await import('./plan-viewer');
  await initPlanViewer('water-fixture', {
    config: { id: 'water-fixture', name: 'Water Fixture', shortName: 'Water' },
    track: {
      points: Array.from({ length: 41 }, (_, dist) => ({ lat: -34 - dist / 1000, lon: 138, ele: 100, dist })),
      totalDistance: 40,
      totalAscent: 0,
      totalDescent: 0,
    },
    waypoints: [
      place('River <Camp>', 'campsite', 8, { recordedWater: { supply: 'river', treatment: 'boil' } }),
      place('Dry Hut', 'hut', 20, {
        recordedWater: { supply: 'tank', unreliable: true, note: 'can be <empty>' },
      }),
      place('Tap', 'water', 30, { waterRecord: { status: 'not-drinkable', note: 'not <drinkable>' } }),
    ],
  } as never);
});

const text = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();

it('shows both figures alike, the two marks, and the doubtful places with their records', () => {
  const section = document.getElementById('water-gaps')!;
  expect([...section.querySelectorAll('.water-headline')].map(text)).toEqual([
    'Longest between places with water recorded: 20.0 km (Dry Hut, km 20.0 → end)',
    'Longest if the one place recorded as seasonal, variable or unreliable is empty: 32.0 km (River <Camp>, km 8.0 → end)',
  ]);
  expect(text(section.querySelector('.water-caveat'))).toBe(WATER_CARRY_CAVEAT);
  expect([...section.querySelectorAll('.gap-item')].map(text)).toEqual([
    'start → River <Camp>, km 8.0: 8.0 kmRiver <Camp>: water recorded here (river, untreated, boiling advised)',
    '🔶 15 km or more if Dry Hut is emptyRiver <Camp>, km 8.0 → Dry Hut, km 20.0: 12.0 km' +
      'Dry Hut: water recorded here (tank, seasonal, variable or unreliable: “can be <empty>”)',
    '🔴 No water recorded for 15 km or moreDry Hut, km 20.0 → end: 20.0 km',
  ]);
  expect([...section.querySelectorAll('.gap-warn')]).toHaveLength(1);
  expect([...section.querySelectorAll('.water-doubtful li')].map(text)).toEqual([
    'Dry Hut, km 20.0 (tank): “can be <empty>”. If this one is empty: 32.0 km, River <Camp>, km 8.0 → end.',
  ]);
  expect(text(section.lastElementChild)).toBe('Not counted as water: Tap, km 30.0: “not <drinkable>”');
});

it('says a place on the stop list is not drinkable', () => {
  const row = [...document.querySelectorAll('.stop-name, .ds-name')].map(text);
  expect(row).toContain('Tap (recorded as not drinkable)');
  expect(row).not.toContain('Tap');
});
