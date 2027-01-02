/**
 * The waypoint list's ties to the profile, its measuring and its search,
 * through the real `my-trail.html` markup and the real viewer. jsdom has no
 * layout and there is no Leaflet here, so what is on the map is left to the
 * browser suite; every km below is hand-checked against the fixture.
 */
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fromAnchorLabel, legShapeSvg, sectionFigures } from './waypoint-explorer';

const ROOT = path.resolve(__dirname, '../../..');

const wp = (name: string, type: string, km: number, distance: number) => ({
  id: `w-${km}`,
  name,
  type,
  lat: -34 - km / 1000,
  lon: 138,
  elevation: 100 + km * 3,
  distance,
  totalDistance: km,
  ascent: distance * 10,
  descent: distance * 4,
  totalAscent: km * 10,
  totalDescent: km * 4,
});

function makeTrail() {
  return {
    config: { id: 'heysen', name: 'Test Trail', region: 'SA' },
    track: {
      points: Array.from({ length: 71 }, (_, i) => ({ lat: -34 - i / 1000, lon: 138, ele: 100 + i * 3, dist: i })),
      totalDistance: 70,
      totalAscent: 700,
      totalDescent: 280,
    },
    waypoints: [
      wp('Trailhead', 'trailhead', 0, 0),
      wp('Ōhau <Creek>', 'water', 5, 5),
      wp('Old Hut', 'hut', 12, 7),
      wp('Melrose', 'town', 33, 21),
    ],
    offTrailWaypoints: [{ name: 'Far Tank', type: 'water-tank', lat: -34.02, lon: 138.02, distanceFromTrail: 200 }],
    alternates: [],
    sideTrips: [],
  };
}

const row = (i: number) => document.getElementById(`waypoint-row-${i}`)!;
const text = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
const bar = () => document.getElementById('waypoint-measure')!;
const shown = () =>
  [...document.querySelectorAll<HTMLElement>('#waypoints-container tr[data-name]')]
    .filter(el => !el.classList.contains('is-filtered-out'))
    .map(el => el.dataset.name);

function measureFrom(i: number): void {
  if (row(i).getAttribute('aria-expanded') !== 'true') row(i).click();
  document.querySelector<HTMLElement>(`[data-measure-index="${i}"]`)!.click();
}

function find(query: string): void {
  const box = document.getElementById('waypoint-search') as HTMLInputElement;
  box.value = query;
  box.dispatchEvent(new Event('input'));
}

async function boot(trail: unknown = makeTrail()): Promise<void> {
  const html = fs.readFileSync(path.join(ROOT, 'src/web/my-trail.html'), 'utf8');
  document.documentElement.innerHTML = html.replace(/<!DOCTYPE html>/i, '').replace(/<\/?html[^>]*>/gi, '');
  vi.resetModules();
  const mod = await import('./trail-viewer');
  await mod.initTrailViewer('heysen', trail as never);
}

beforeEach(async () => {
  (HTMLCanvasElement.prototype as unknown as { getContext: () => unknown }).getContext = () =>
    new Proxy({}, { get: () => () => ({ width: 0 }) });
  window.requestAnimationFrame = (cb: FrameRequestCallback) => {
    cb(0);
    return 0;
  };
  window.localStorage.clear();
  Element.prototype.scrollIntoView = () => {};
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await boot();
});

describe('an opened row', () => {
  it('says what comes next, and goes there even when a filter hides it', () => {
    document.querySelector<HTMLElement>('#waypoint-filter [data-filter="water"]')!.click();
    row(1).click();
    const facts = [...document.querySelectorAll('.wp-next')].map(text);
    expect(facts).toEqual([
      'Next water no trail waypoint further on',
      'Next food & resupply Melrose 28.0 km',
      'Next camp, hut or town Old Hut 7.0 km',
    ]);
    expect(text(document.querySelector('.wp-position'))).toBe(
      'From the start: 5.0 km · ↑ 50 m · ↓ 20 m. To the end: 65.0 km.'
    );

    document.querySelector<HTMLElement>('.wp-next-sleep .wp-goto')!.click();
    expect(row(2).getAttribute('aria-expanded')).toBe('true');
    expect(document.querySelector('[data-filter="all"]')!.getAttribute('aria-pressed')).toBe('true');
  });
});

describe('measuring', () => {
  it('labels every row from the pinned place and totals the walk to the open one', () => {
    measureFrom(2);
    expect([0, 1, 2, 3].map(i => text(row(i).querySelector('.wp-from')))).toEqual([
      '12.0 km back',
      '7.0 km back',
      'from here',
      '21.0 km on',
    ]);
    expect(text(bar())).toContain('Measuring from Old Hut');

    row(3).click();
    expect(text(bar())).toContain('Old Hut → Melrose 21.0 km · ↑ 210 m · ↓ 84 m');
    // In walking order, though the hut was pinned first. And the name is text.
    row(1).click();
    expect(text(bar())).toContain('Ōhau <Creek> → Old Hut 7.0 km');
  });

  it('forgets the open place when an off-trail row is opened instead', () => {
    measureFrom(2);
    row(3).click();
    document.getElementById('off-trail-row-0')!.click();
    expect(text(bar())).toContain('Measuring from Old Hut Pick another place.');
  });

  it('survives a filter and a change of direction, and clears', () => {
    measureFrom(2);
    document.querySelector<HTMLElement>('#waypoint-filter [data-filter="resupply"]')!.click();
    expect(text(row(3).querySelector('.wp-from'))).toBe('21.0 km on');
    document.querySelector<HTMLElement>('#waypoint-filter [data-filter="all"]')!.click();

    document.getElementById('reverse-direction-btn')!.click();
    const melrose = document.querySelector('tr[data-name="Melrose"]')!;
    expect(text(melrose.querySelector('.wp-from'))).toBe('21.0 km back');

    bar().querySelector<HTMLElement>('.measure-clear')!.click();
    expect(bar().hidden).toBe(true);
    expect(document.querySelector('.wp-from')).toBeNull();
  });
});

describe('narrowing the list', () => {
  it('finds a name without its macron, counts it, and leaves the summary alone', () => {
    find('ohau');
    expect(shown()).toEqual(['Ōhau <Creek>']);
    expect(text(document.getElementById('waypoint-filter-count'))).toBe('1 of 4 waypoints');

    find('nowhere');
    expect(text(document.getElementById('waypoint-no-match'))).toBe('No place here is called “nowhere”.');

    find('');
    expect(shown()).toHaveLength(5);
    expect(text(document.getElementById('waypoint-filter-count'))).toBe('4 waypoints');
    expect(document.getElementById('waypoint-no-match')!.hidden).toBe(true);
  });

  it('takes the off-trail heading away with its last row, and counts what is left', () => {
    const heading = () => document.querySelector<HTMLElement>('.off-trail-header-row')!;
    find('melrose');
    expect(heading().classList.contains('is-filtered-out')).toBe(true);
    find('tank');
    expect(heading().classList.contains('is-filtered-out')).toBe(false);
    expect(text(heading())).toBe('Off-trail waypoints (1 of 1)');
    find('');
    expect(text(heading())).toBe('Off-trail waypoints (1)');
  });

  it('names the filter a search found nothing under', () => {
    document.querySelector<HTMLElement>('[data-filter="water"]')!.click();
    find('old hut');
    expect(text(document.getElementById('waypoint-no-match'))).toBe('No place under “Water” is called “old hut”.');
  });

  it('counts every place again when a search is cleared after a direction flip', () => {
    find('creek');
    document.getElementById('reverse-direction-btn')!.click();
    expect(text(document.getElementById('waypoint-filter-count'))).toBe('1 of 4 waypoints');
    find('');
    expect(text(document.getElementById('waypoint-filter-count'))).toBe('4 waypoints');
  });

  it('hides an open row together with its details', () => {
    row(2).click();
    find('melrose');
    expect(document.getElementById('waypoint-detail-2')!.classList.contains('is-filtered-out')).toBe(true);
  });

  it('keeps the search across a filter change', () => {
    find('tank');
    document.querySelector<HTMLElement>('#waypoint-filter [data-filter="water"]')!.click();
    expect(shown()).toEqual(['Far Tank']);
  });

  it('offers camps and huts, measured from one to the next', () => {
    document.querySelector<HTMLElement>('#waypoint-filter [data-filter="sleep"]')!.click();
    expect(shown()).toEqual(['Old Hut']);
    expect(text(row(2).querySelector('.wp-leg'))).toBe('12.0');
  });
});

describe('the profile', () => {
  it('names the row pointed at, and lights up its leg', () => {
    row(3).dispatchEvent(new MouseEvent('pointerover', { bubbles: true }));
    expect(text(document.querySelector('.hover-tooltip'))).toBe('Melrose · 33.0 km, 199m');
    expect(document.querySelector<HTMLElement>('.profile-stretch')!.hidden).toBe(false);
    document.getElementById('waypoints-container')!.dispatchEvent(new MouseEvent('pointerleave'));
    expect(document.querySelector<HTMLElement>('.profile-stretch')!.hidden).toBe(true);
  });
});

describe('list or table', () => {
  it('remembers the choice for the next page', async () => {
    document.querySelector<HTMLElement>('[data-view="table"]')!.click();
    expect(document.querySelector('.trail-explorer')!.classList.contains('is-table')).toBe(true);
    await boot();
    expect(document.querySelector('.trail-explorer')!.classList.contains('is-table')).toBe(true);
    expect(document.querySelector('[data-view="table"]')!.getAttribute('aria-pressed')).toBe('true');
  });
});

describe('the figures', () => {
  it('leaves out a climb the data does not carry', () => {
    expect(sectionFigures({ km: 4, ascent: null, descent: 1200 }, true)).toBe('4.0 km · ↓ 1,200 m');
  });

  it('says nothing of climb for a route imported without heights', async () => {
    const trail = makeTrail();
    trail.track.points.forEach(p => (p.ele = 0));
    trail.waypoints.forEach(w =>
      Object.assign(w, { elevation: 0, ascent: 0, totalAscent: 0, descent: 0, totalDescent: 0 })
    );
    await boot(trail);
    expect(document.getElementById('waypoints-container')!.classList.contains('no-heights')).toBe(true);
    expect(document.querySelector('.wp-leg-shape')).toBeNull();
    measureFrom(1);
    expect(text(document.querySelector('.wp-position'))).toBe('From the start: 5.0 km. To the end: 65.0 km.');
    row(3).click();
    expect(text(bar())).toContain('28.0 km');
    expect(text(bar())).not.toContain('↑');
  });

  it("says what is recorded when the next water is a hut's own", async () => {
    const trail = makeTrail();
    trail.waypoints = trail.waypoints.map(w =>
      w.name === 'Old Hut' ? { ...w, recordedWater: { supply: 'tank', unreliable: true, note: 'can be <low>' } } : w
    );
    await boot(trail);
    row(1).click();
    expect(text(document.querySelector('#waypoint-detail-1 .wp-next-water'))).toBe(
      'Next water Old Hut 7.0 km water recorded here (tank, seasonal, variable or unreliable: “can be <low>”)'
    );
  });

  it("says first what is recorded of the opened place's own water, off the route too", async () => {
    const trail = makeTrail();
    const doubt = { waterRecord: { status: 'doubtful', note: 'often <empty>', from: 'Top Tank' } };
    Object.assign(trail.waypoints[2], { recordedWater: { supply: 'tap', treatment: 'boil' } });
    Object.assign(trail.offTrailWaypoints[0], doubt);
    await boot(trail);
    const own = () => [...document.querySelectorAll('.wp-own-water')].map(text);
    row(1).click();
    expect(own()).toEqual([]);
    row(2).click();
    expect(own()).toEqual(['Water recorded here (tap, untreated, boiling advised)']);
    document.querySelector<HTMLElement>('tr[data-off-trail-index="0"]')!.click();
    expect(own()).toContain('Recorded as seasonal, variable or unreliable: “often <empty>” (said of Top Tank)');
  });

  it('shows the doubt of the water beside a hut in its row, off the route, and as the next water', async () => {
    const trail = makeTrail();
    const hut = (supply: string) => ({
      recordedWater: { supply, doubtBeside: [{ text: 'often <empty>', from: 'Creek' }] },
    });
    const oldHut = trail.waypoints.findIndex(w => w.name === 'Old Hut');
    Object.assign(trail.waypoints[oldHut], hut('tank'));
    Object.assign(trail.offTrailWaypoints[0], { type: 'hut', ...hut('dam') });
    await boot(trail);
    const own = () => [...document.querySelectorAll('.wp-own-water')].map(text);
    const line =
      'Water recorded here (tank). Recorded as seasonal, variable or unreliable: “often <empty>” (said of Creek)';
    row(1).click();
    expect(text(document.querySelector('#waypoint-detail-1 .wp-next-water'))).toBe(
      'Next water Old Hut 7.0 km water recorded here (tank); ' +
        'recorded as seasonal, variable or unreliable: “often <empty>” (said of Creek)'
    );
    row(oldHut).click();
    expect(own()).toEqual([line]);
    document.querySelector<HTMLElement>('tr[data-off-trail-index="0"]')!.click();
    expect(own()).toContain(line.replace('tank', 'dam'));
  });

  it('quotes the record against the next water, and passes over water that is not drinkable', async () => {
    const trail = makeTrail();
    const record = (status: string, note: string) => ({ waterRecord: { status, note } });
    trail.waypoints.push(
      { ...wp('Foul tap', 'water', 40, 7), ...record('not-drinkable', 'not drinkable') },
      { ...wp('Far tank', 'water-tank', 50, 10), ...record('doubtful', 'the level varies') }
    );
    await boot(trail);
    row(3).click();
    expect([...document.querySelectorAll('#waypoint-detail-3 .wp-next-water')].map(text)).toEqual([
      'Next water Far tank 17.0 km recorded as seasonal, variable or unreliable: “the level varies”',
    ]);
    const kinds = [...document.querySelectorAll('.waypoint-type')].map(text);
    expect(kinds).toContain('Water source, recorded as not drinkable');
  });

  it('names water level with a place, and water nearer behind it with its distance', async () => {
    const trail = makeTrail();
    trail.waypoints.push(
      wp('Dam tank', 'water-tank', 40, 7),
      wp('Dam camp', 'campsite', 40, 0),
      wp('Gap tank', 'water-tank', 59.98, 19.98),
      wp('Gap camp', 'campsite', 60, 0.02)
    );
    await boot(trail);
    const facts = (i: number) => {
      row(i).click();
      return [...document.querySelectorAll(`#waypoint-detail-${i} .wp-next-water`)].map(text);
    };
    expect(facts(5)).toEqual(['Water at the same km Dam tank', 'Next water Gap tank 20.0 km']);
    expect(facts(7)).toEqual(['Water behind Gap tank 20 m back', 'Next water no trail waypoint further on']);
  });

  it('calls a place at the same km level, not 0.0 km on', () => {
    expect(fromAnchorLabel(10, 10.04)).toBe('level');
    expect(fromAnchorLabel(10, 8)).toBe('2.0 km back');
  });

  it('draws a near-flat leg near flat on a mountainous trail', () => {
    const points = [0, 1, 2].map(i => ({ dist: i, ele: 500 + i * 5, lat: 0, lon: 0 }));
    const svg = legShapeSvg(points, 0, 2, { min: 0, max: 2000 }, new Set());
    const ys = [...svg.match(/wp-leg-line" d="([^"]+)"/)![1].matchAll(/ ([\d.]+)/g)].map(m => Number(m[1]));
    expect(Math.max(...ys) - Math.min(...ys)).toBeLessThan(1);
  });
});
