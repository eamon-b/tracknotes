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
    ],
  } as never);
});

const text = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();

it('says what is recorded, flags the stretch past an unreliable tank, and shows both figures', () => {
  const section = document.getElementById('water-gaps')!;
  expect(text(section.querySelector('.water-caveat'))).toBe(WATER_CARRY_CAVEAT);
  expect([...section.querySelectorAll('.gap-item')].map(text)).toEqual([
    'Trail Start → River <Camp>: 8 kmRiver <Camp>: water recorded here (river, untreated, boiling advised)',
    '🔴 River <Camp> → Trail End: 32 km with only water recorded as seasonal or unreliable in between',
    'River <Camp> → Dry Hut: 12 kmDry Hut: water recorded here (tank, seasonal or unreliable: “can be <empty>”)',
    '🔴 No water recorded between Dry Hut → Trail End: 20 km',
  ]);
});
