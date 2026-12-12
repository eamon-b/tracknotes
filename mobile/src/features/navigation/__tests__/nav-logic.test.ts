/**
 * The navigation tools' pure parts: the hiker's inputs and their clamps, the
 * fix warning, the off-route buzz's state machine, the overlay, the location
 * formats, the strip's chips and the map-mode cycle.
 */

import { haversineDistance } from '@lib/distance';
import { encodePlusCode } from '@lib/plus-codes';
import {
  clampNavPref,
  DEFAULT_NAV_PREFS,
  normaliseNavPrefs,
  useNavPrefsStore,
} from '../nav-prefs-store';
import { fixAgeText, fixQuality, GOOD_FIX } from '../fix-quality';
import { offRouteStep, REARM_FRACTION } from '../off-route-buzz';
import { buildNavOverlay, EMPTY_NAV_OVERLAY } from '../nav-overlay';
import {
  formatDms,
  localGrid,
  locationFormats,
  locationShareText,
  toDms,
} from '../location-formats';
import { daylightChip, decisionChip, durationText } from '../nav-strip';
import { nextMapMode, wantsKeepAwake } from '../use-map-navigation';
import { climbText, legText, turnWords } from '../NavigationChrome';
import { goToOptions } from '../NavToolsSheet';

describe('nav prefs', () => {
  it('starts from visible defaults', () => {
    const s = useNavPrefsStore.getState();
    expect(s.staleFixMinutes).toBe(DEFAULT_NAV_PREFS.staleFixMinutes);
    // The buzz is off until the hiker turns it on, at 100 m to start with.
    expect(s.offRouteBuzzOn).toBe(false);
    expect(s.offRouteBuzzMeters).toBe(100);
  });

  it('clamps a figure into its range, on its step', () => {
    expect(clampNavPref('vagueFixMeters', 3)).toBe(10);
    expect(clampNavPref('vagueFixMeters', 9999)).toBe(500);
    expect(clampNavPref('offRouteBuzzMeters', 104)).toBe(100);
    expect(clampNavPref('staleFixMinutes', Number.NaN)).toBe(DEFAULT_NAV_PREFS.staleFixMinutes);
  });

  it('reads a stored blob back, defaulting anything missing or out of range', () => {
    expect(normaliseNavPrefs(null)).toEqual(DEFAULT_NAV_PREFS);
    expect(
      normaliseNavPrefs({ staleFixMinutes: 10, vagueFixMeters: -5, offRouteBuzzOn: true }),
    ).toEqual({ ...DEFAULT_NAV_PREFS, staleFixMinutes: 10, offRouteBuzzOn: true });
  });

  it('stores the hiker’s changes clamped', () => {
    useNavPrefsStore.getState().setNumber('offRouteBuzzMeters', 5);
    expect(useNavPrefsStore.getState().offRouteBuzzMeters).toBe(30);
    useNavPrefsStore.getState().reset();
    expect(useNavPrefsStore.getState().offRouteBuzzMeters).toBe(100);
  });
});

describe('fixQuality', () => {
  const limits = { staleFixMinutes: 5, vagueFixMeters: 50 };
  const now = 1_000_000_000;

  it('is quiet for a fresh, sharp fix or no fix', () => {
    expect(fixQuality({ timestamp: now - 10_000, accuracy: 8 }, now, limits, 'km')).toBe(GOOD_FIX);
    expect(fixQuality({ timestamp: null, accuracy: null }, now, limits, 'km')).toBe(GOOD_FIX);
  });

  it('says how old and how vague, past the hiker’s limits', () => {
    const q = fixQuality({ timestamp: now - 6 * 60_000, accuracy: 80 }, now, limits, 'km');
    expect(q).toEqual({ stale: true, vague: true, text: 'Fix 6 min old · ±80 m' });
    expect(fixQuality({ timestamp: now, accuracy: 80 }, now, limits, 'km').text).toBe('±80 m');
  });

  it('words an age', () => {
    expect(fixAgeText(42_000)).toBe('Fix 42 s old');
    expect(fixAgeText(3 * 3_600_000)).toBe('Fix 3 h old');
  });
});

describe('offRouteStep', () => {
  it('buzzes once on the way out and re-arms only well back inside', () => {
    let armed = true;
    const seq = [20, 120, 150, 95, 85, 79, 130];
    const buzzes: boolean[] = [];
    for (const m of seq) {
      const step = offRouteStep(armed, m, 100);
      armed = step.armed;
      buzzes.push(step.buzz);
    }
    // 95 and 85 are inside 100 but not yet inside 80 % of it.
    expect(REARM_FRACTION).toBe(0.8);
    expect(buzzes).toEqual([false, true, false, false, false, false, true]);
  });

  it('does nothing without a fix', () => {
    expect(offRouteStep(true, null, 100)).toEqual({ buzz: false, armed: true });
  });
});

describe('buildNavOverlay', () => {
  const position = { lat: -41.3, lon: 174.8 };

  it('is the shared empty collection with nothing to draw', () => {
    expect(buildNavOverlay({ position: null })).toBe(EMPTY_NAV_OVERLAY);
    expect(buildNavOverlay({ position })).toBe(EMPTY_NAV_OVERLAY);
  });

  it('draws a line from the hiker for each tool, tagged by kind', () => {
    const fc = buildNavOverlay({
      position,
      nearestOnTrail: { lat: -41.301, lon: 174.8 },
      lastOnTrail: { lat: -41.302, lon: 174.801 },
      target: { lat: -41.2, lon: 174.9 },
      landmark: { bearingDeg: 90, lengthM: 1000 },
    });
    const lines = fc.features.filter((f) => f.geometry.type === 'LineString');
    expect(lines.map((f) => f.properties?.kind)).toEqual([
      'to-trail',
      'to-left',
      'goto',
      'landmark',
    ]);
    for (const l of lines) {
      expect((l.geometry as GeoJSON.LineString).coordinates[0]).toEqual([174.8, -41.3]);
    }
    const end = (lines[3].geometry as GeoJSON.LineString).coordinates[1];
    expect(haversineDistance(-41.3, 174.8, end[1], end[0])).toBeCloseTo(1000, 3);
  });

  it('draws a measurement and a target without a fix', () => {
    const fc = buildNavOverlay({
      position: null,
      target: { lat: 1, lon: 2 },
      measure: [
        { lat: 0, lon: 0 },
        { lat: 0, lon: 1 },
      ],
    });
    expect(fc.features.map((f) => `${f.properties?.kind}:${f.geometry.type}`)).toEqual([
      'goto:Point',
      'measure:Point',
      'measure:Point',
      'measure:LineString',
    ]);
  });
});

describe('location formats', () => {
  it('writes DMS with tenths, carrying a rounded 60″', () => {
    expect(toDms(-41.2865, 'N', 'S')).toBe('41°17′11.4″S');
    expect(toDms(174.7762, 'E', 'W')).toBe('174°46′34.3″E');
    // 10.99999999° is 10°59′59.99…″ → rounds up to 11°00′00.0″.
    expect(toDms(10.99999999, 'N', 'S')).toBe('11°00′00.0″N');
    expect(formatDms(-41.2865, 174.7762)).toBe('41°17′11.4″S 174°46′34.3″E');
  });

  it('picks the grid by country: NZTM in New Zealand, MGA in Australia, UTM elsewhere', () => {
    expect(localGrid(-41.2865, 174.7762)?.system).toBe('NZTM2000');
    expect(localGrid(-33.87, 151.21)?.system).toBe('MGA2020');
    expect(localGrid(-33.87, 151.21)?.zone).toBe(56);
    expect(localGrid(39.7, -105)?.system).toBe('UTM');
    expect(localGrid(27.8, 86.7)?.system).toBe('UTM');
  });

  it('lists every format for sharing, what3words only once fetched', () => {
    const f = locationFormats(-41.2865, 174.7762);
    expect(f.plusCode).toBe(encodePlusCode(-41.2865, 174.7762));
    expect(f.decimal).toBe('-41.28650, 174.77620');
    const text = locationShareText(f);
    expect(text).toContain(f.grid!.text);
    expect(text).not.toContain('what3words');
    expect(locationShareText(f, 'filled.count.soap')).toContain('what3words ///filled.count.soap');
  });
});

describe('strip chips', () => {
  it('names the next decision point with its trail distance and bearing', () => {
    const chip = decisionChip(
      { kind: 'ford', name: 'Rakaia', km: 12.5, lat: -43.0, lon: 171.0, source: 'waypoint' },
      10,
      { lat: -43.01, lon: 171.0 },
      'km',
    );
    expect(chip).toEqual({ key: 'decision', label: 'Next crossing', value: '2.5 km · 000° N' });
    expect(decisionChip(null, 0, null, 'km')).toBeNull();
  });

  it('sets daylight beside the walking time, and never advises', () => {
    const now = 0;
    const day = daylightChip(
      { state: 'day', sunsetMs: 7_800_000, msToSunset: 7_800_000, nextSunriseMs: null },
      now,
      { label: 'next camp', minutes: 100 },
    );
    expect(day).toEqual({
      key: 'daylight',
      label: 'Sunset in',
      value: '2 h 10 min · next camp ~1 h 40 min',
    });
    const night = daylightChip(
      { state: 'night', sunsetMs: null, msToSunset: null, nextSunriseMs: 3_600_000 },
      now,
      null,
    );
    expect(night.value).toBe('sunrise in 1 h');
    for (const chip of [day, night]) expect(chip.value).not.toMatch(/should|stop now|turn back/i);
  });

  it('words a duration', () => {
    expect(durationText(45 * 60_000)).toBe('45 min');
    expect(durationText(-5)).toBe('0 min');
  });
});

describe('map mode and readout text', () => {
  it('cycles free → follow → heading-up → free and keeps awake only while following', () => {
    expect(nextMapMode('free')).toBe('follow');
    expect(nextMapMode('follow')).toBe('heading-up');
    expect(nextMapMode('heading-up')).toBe('free');
    expect(wantsKeepAwake('free')).toBe(false);
    expect(wantsKeepAwake('heading-up')).toBe(true);
  });

  it('writes a leg, its climb, and which way to turn', () => {
    expect(legText({ distanceM: 230, bearingDeg: 45 }, 'km')).toBe('230 m · 045° NE');
    expect(legText({ distanceM: 2300, bearingDeg: 310, climbM: 241 }, 'km')).toBe(
      '2.3 km · 310° NW · +241 m',
    );
    expect(climbText(-80, 'km')).toBe('−80 m');
    expect(climbText(2, 'km')).toBe('about level');
    expect(turnWords(5)).toBe('ahead');
    expect(turnWords(-40)).toBe('40° left');
    expect(turnWords(175)).toBe('behind you');
  });
});

describe('goToOptions', () => {
  it('lists waypoints and POIs together in trail order', () => {
    const options = goToOptions(
      [
        { id: 'w_2', name: 'Hut', lat: 1, lon: 1, type: 'hut', totalDistance: 20, elevation: 900 },
        { id: 'w_1', name: 'Creek', lat: 0, lon: 0, type: 'water', totalDistance: 5 },
      ],
      [
        {
          id: 9,
          type: 'node',
          category: 'camping',
          lat: 2,
          lon: 2,
          name: null,
          tags: {},
          distanceAlongTrail: 10,
          distanceFromTrail: 0.1,
        },
      ],
      'km',
    );
    expect(options.map((o) => o.name)).toEqual(['Creek', 'Unnamed camping', 'Hut']);
    expect(options[2]).toMatchObject({ elevation: 900, key: 'wp-w_2' });
    expect(options[1].elevation).toBeNull();
  });
});
