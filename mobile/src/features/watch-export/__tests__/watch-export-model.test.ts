/**
 * The "For your watch" screen's decisions: the ranges on offer, what a choice
 * means in km and names, and the input handed to the shared exporter.
 */

import { newPlan, toggleStop } from '@lib/plan-editor';
import type { PlanDocument } from '@lib/plan-types';
import {
  WATCH_BUDGET_MAX,
  WATCH_BUDGET_MIN,
  WATCH_PACE_MAX_KMH,
  exportForWatch,
} from '@lib/watch-export';
import type { TrailJson } from '../../../services/trail-assets';
import { planGlance } from '../../plan/plan-glance';
import { watchBudgetFor } from '@lib/watch-prefs';
import { sectionOptions } from '../../plan/plan-section';
import { stopCandidateOf, toggleTargetOf } from '../../plan/plan-stops';
import { sectionFromRouteParams } from '../../plan/today-plan';
import {
  clampWatchRange,
  dayStartKmFromParams,
  formatLocalDateTime,
  initialWatchRange,
  leavesRoute,
  parseBudgetFigure,
  parseLocalDateTime,
  parsePaceKmh,
  resolveWatchRange,
  watchExportInput,
  watchExportRouteParams,
  watchFileLines,
  watchRangeModes,
  watchTypeRows,
} from '../watch-export-model';

const wp = (id: string, name: string, type: string, km: number) => ({
  id,
  name,
  lat: 0,
  lon: km * 0.009,
  type,
  totalDistance: km,
  trackIndex: km,
});

/** 100 km, flat, a point every km; camps at 20, 60 and 80, a creek at 30, a marker at 40. */
const trail = {
  config: { id: 'syn', name: 'Syn Track', shortName: 'Syn' },
  track: {
    totalDistance: 100,
    points: Array.from({ length: 101 }, (_, i) => ({ lat: 0, lon: i * 0.009, ele: 100, dist: i })),
  },
  waypoints: [
    wp('c1', 'Camp A', 'campsite', 20),
    wp('wa', 'Creek', 'water', 30),
    wp('m1', 'Km 40', 'milestone', 40),
    wp('c2', 'Camp B', 'campsite', 60),
    wp('c3', 'Camp C', 'campsite', 80),
  ],
} as unknown as TrailJson;

function planWith(ids: string[]): PlanDocument {
  let doc = newPlan('syn', 'Syn', 'NOBO', { idFactory: () => 'plan-1' });
  for (const id of ids) {
    const waypoint = trail.waypoints.find((w) => w.id === id)!;
    doc = toggleStop(doc, toggleTargetOf(stopCandidateOf(waypoint, 'NOBO', 100)), {
      totalKm: 100,
    });
  }
  return doc;
}

const plan = planWith(['c1', 'c2', 'c3']);
const { days } = planGlance(trail, plan, { direction: 'NOBO', baseKmh: 4, dailyHours: 12 });
const options = sectionOptions(trail);
const base = initialWatchRange(days, options.length);

describe('the ranges on offer', () => {
  it('offers days only from a plan that has them', () => {
    expect(days.map((day) => [day.startKm, day.endKm])).toEqual([
      [0, 20],
      [20, 60],
      [60, 80],
      [80, 100],
    ]);
    expect(watchRangeModes(days.length)).toEqual(['day', 'days', 'between', 'whole']);
    expect(watchRangeModes(1)).toEqual(['day', 'between', 'whole']);
    expect(watchRangeModes(0)).toEqual(['between', 'whole']);
  });

  it('opens on the day it was opened from, found by where it starts', () => {
    expect(initialWatchRange(days, options.length, 60)).toMatchObject({
      mode: 'day',
      dayIndex: 2,
    });
    // No such day any more: the first.
    expect(initialWatchRange(days, options.length, 33)).toMatchObject({ mode: 'day', dayIndex: 0 });
    expect(initialWatchRange([], options.length)).toMatchObject({
      mode: 'whole',
      fromIdx: 0,
      toIdx: options.length - 1,
    });
  });

  it('holds a choice to what the plan offers now', () => {
    const stale = { ...base, mode: 'days' as const, dayIndex: 9, dayCount: 7 };
    expect(clampWatchRange(stale, days.length, options.length)).toMatchObject({
      mode: 'days',
      dayIndex: 3,
      dayCount: 1,
    });
    // The plan lost its stops under an open screen.
    expect(clampWatchRange(stale, 0, options.length).mode).toBe('whole');
    expect(
      clampWatchRange({ ...base, fromIdx: 50, toIdx: 0 }, days.length, options.length),
    ).toMatchObject({ fromIdx: options.length - 2, toIdx: options.length - 1 });
  });

  it('round-trips the section and the opened day through route params', () => {
    const section = { startKm: 20, endKm: 80, startName: 'Camp A', endName: 'Camp C' };
    const params = watchExportRouteParams(section, days[1]);
    expect(sectionFromRouteParams(params)).toEqual(section);
    expect(dayStartKmFromParams(params)).toBe(20);
    expect(watchExportRouteParams()).toEqual({});
    expect(dayStartKmFromParams({ dayStartKm: 'x' })).toBeUndefined();
  });
});

describe('resolveWatchRange', () => {
  it('names one day by its number, padded to the plan, and its two ends', () => {
    const resolved = resolveWatchRange({ ...base, dayIndex: 1 }, trail, days, options);
    expect(resolved).toEqual({
      range: {
        fromKm: 20,
        toKm: 60,
        day: { number: 2, of: 4 },
        fromName: 'Camp A',
        toName: 'Camp B',
      },
      days: [days[1]],
      label: 'Day 2: Camp A → Camp B',
    });
  });

  it('spans several days', () => {
    const resolved = resolveWatchRange(
      { ...base, mode: 'days', dayIndex: 1, dayCount: 3 },
      trail,
      days,
      options,
    );
    expect(resolved?.range).toMatchObject({
      fromKm: 20,
      toKm: 100,
      day: { number: 2, through: 4, of: 4 },
    });
    expect(resolved?.days).toHaveLength(3);
  });

  it('places two waypoints by id, and a trail end that is no waypoint by its km', () => {
    const idx = (id: string) => options.findIndex((o) => o.id === id);
    const between = resolveWatchRange(
      { ...base, mode: 'between', fromIdx: idx('wa'), toIdx: idx('c3') },
      trail,
      days,
      options,
    );
    expect(between?.range).toEqual({ fromKm: 30, toKm: 80, fromName: 'Creek', toName: 'Camp C' });
    expect(between?.days).toEqual([]);
    const toEnd = resolveWatchRange(
      { ...base, mode: 'between', fromIdx: idx('c3'), toIdx: options.length - 1 },
      trail,
      days,
      options,
    );
    expect(toEnd?.range).toMatchObject({ fromKm: 80, toKm: 100 });
  });

  it('takes the whole trail, and nothing from an empty choice', () => {
    // No end names: the library names the file by the trail, and parts by their landings.
    expect(resolveWatchRange({ ...base, mode: 'whole' }, trail, days, options)?.range).toEqual({
      fromKm: 0,
      toKm: 100,
    });
    expect(resolveWatchRange({ ...base, mode: 'day' }, trail, [], options)).toBeNull();
    expect(
      resolveWatchRange({ ...base, mode: 'between', fromIdx: 2, toIdx: 2 }, trail, days, options),
    ).toBeNull();
  });

  it('knows a day that walks off the route', () => {
    expect(leavesRoute(days)).toBe(false);
    expect(leavesRoute([{ ...days[0], offTrailKm: 1.2 }])).toBe(true);
  });
});

describe('a resupply leg', () => {
  const legs = [
    { fromKm: 0, toKm: 30, fromName: 'Syn Track Start', toName: 'Creek Store' },
    { fromKm: 30, toKm: 100, fromName: 'Creek Store', toName: 'Syn Track End' },
  ];

  it('is offered only once the hiker has chosen resupply stops', () => {
    expect(watchRangeModes(days.length, legs.length)).toEqual([
      'day',
      'days',
      'leg',
      'between',
      'whole',
    ]);
    expect(watchRangeModes(0, legs.length)).toEqual(['leg', 'between', 'whole']);
    expect(clampWatchRange({ ...base, mode: 'leg', legIndex: 5 }, 4, options.length, 0).mode).toBe(
      'whole',
    );
    expect(
      clampWatchRange({ ...base, mode: 'leg', legIndex: 5 }, 4, options.length, legs.length),
    ).toMatchObject({ mode: 'leg', legIndex: 1 });
  });

  it('runs turn-off to turn-off under the stops’ names, and is no set of days', () => {
    const resolved = resolveWatchRange(
      { ...base, mode: 'leg', legIndex: 1 },
      trail,
      days,
      options,
      legs,
    );
    expect(resolved).toEqual({
      range: { fromKm: 30, toKm: 100, fromName: 'Creek Store', toName: 'Syn Track End' },
      days: [],
      label: 'Leg 2: Creek Store → Syn Track End',
    });
    expect(
      resolveWatchRange({ ...base, mode: 'leg', legIndex: 0 }, trail, days, options),
    ).toBeNull();
  });
});

describe('watchTypeRows', () => {
  it('lists the types the route passes in the range, most first, as the library counts them', () => {
    const rows = (dayIndex: number) =>
      watchTypeRows({
        trail,
        plan,
        planDays: days,
        resupplyStops: null,
        resolved: resolveWatchRange({ ...base, dayIndex }, trail, days, options)!,
      });
    expect(rows(1)).toEqual([
      { type: 'campsite', label: expect.any(String), count: 2 },
      { type: 'milestone', label: expect.any(String), count: 1 },
      { type: 'water', label: expect.any(String), count: 1 },
    ]);
    expect(rows(3).map((row) => row.type)).toEqual(['campsite']);
  });
});

describe('fields', () => {
  it('reads whole numbers, paces and local start times, or nothing', () => {
    // The shared limits of each field (`usableWatchBudget`), not figures of the screen's own.
    expect(parseBudgetFigure('maxTrackPoints', ' 5000 ')).toBe(5000);
    expect(
      parseBudgetFigure('maxTrackPoints', String(WATCH_BUDGET_MIN.maxTrackPoints - 1)),
    ).toBeNull();
    expect(
      parseBudgetFigure('maxTrackPoints', String(WATCH_BUDGET_MAX.maxTrackPoints + 1)),
    ).toBeNull();
    expect(parseBudgetFigure('pointNameChars', String(WATCH_BUDGET_MAX.pointNameChars))).toBe(
      WATCH_BUDGET_MAX.pointNameChars,
    );
    expect(parseBudgetFigure('maxCoursePoints', '12.5')).toBeNull();
    expect(parseBudgetFigure('maxCoursePoints', '')).toBeNull();
    expect(parsePaceKmh('4')).toBe(4);
    expect(parsePaceKmh('3,5')).toBe(3.5);
    expect(parsePaceKmh('0')).toBeNull();
    // The encoder's bounds (`usableWatchPace`), not a judgement about a hiker.
    expect(parsePaceKmh(String(WATCH_PACE_MAX_KMH))).toBe(WATCH_PACE_MAX_KMH);
    expect(parsePaceKmh(String(WATCH_PACE_MAX_KMH + 1))).toBeNull();
    expect(parsePaceKmh('fast')).toBeNull();
    const when = new Date(2026, 11, 14, 7, 5);
    expect(formatLocalDateTime(when)).toBe('2026-12-14 07:05');
    expect(parseLocalDateTime('2026-12-14 07:05')).toBe(Math.floor(when.getTime() / 1000));
    expect(parseLocalDateTime('2026-02-31 07:05')).toBeNull();
    expect(parseLocalDateTime('2026-12-14')).toBeNull();
  });
});

describe('watchExportInput', () => {
  const prefs = {
    budget: watchBudgetFor('garmin'),
    excludeTypes: ['milestone'],
    format: 'gpx' as const,
  };
  const day2 = resolveWatchRange({ ...base, dayIndex: 1 }, trail, days, options)!;
  const request = {
    trail,
    plan,
    planDays: days,
    resolved: day2,
    prefs,
    asciiNames: false,
    resupplyStops: null,
    units: 'km' as const,
  };

  it("passes the screen's figures through and names the day's night stop", () => {
    const input = watchExportInput(request);
    expect(input).toMatchObject({
      range: day2.range,
      budget: prefs.budget,
      format: 'gpx',
      excludeTypes: ['milestone'],
      asciiNames: false,
    });
    // Every day's night stop is handed over; the library writes those in range.
    expect(input.planStops).toContainEqual({
      km: 60,
      name: 'Camp B',
      role: 'night-stop',
      waypointId: 'c2',
    });
    expect(input.pace).toBeUndefined();

    const [file] = exportForWatch(input);
    expect(file.fileName).toMatch(/\.gpx$/);
    expect(file.stats).toMatchObject({ fromKm: 20, toKm: 60, distanceKm: 40 });
    expect(file.stats.excludedByType).toEqual({ milestone: 1 });
    const lines = watchFileLines(file, 'km');
    expect(lines[0]).toMatch(/^40(\.0)? km/);
    expect(lines.some((line) => line.includes('waypoints'))).toBe(true);
    // Neither note without cause, and both the library's own sentences when it has one.
    const noted = (stats: Partial<typeof file.stats>) =>
      watchFileLines({ ...file, stats: { ...file.stats, ...stats } }, 'km');
    const quiet = noted({
      waypointsMoved: 0,
      waypointsOnFirstPoint: 0,
      waypointsSharingAPosition: 0,
    });
    expect(quiet.join(' ')).not.toMatch(/moved|first point|share/);
    const all = noted({
      waypointsMoved: 2,
      waypointsOnFirstPoint: 1,
      waypointsSharingAPosition: 2,
    });
    expect(all.slice(quiet.length)).toEqual([
      expect.stringMatching(/^2 waypoints were moved/),
      expect.stringMatching(/^1 waypoint is on the first point of the route/),
      expect.stringMatching(/^2 waypoints share a point of the route/),
    ]);
  });

  it('adds planned resupply stops, and every planned night stop to a range that is not days', () => {
    const whole = resolveWatchRange({ ...base, mode: 'whole' }, trail, days, options)!;
    const input = watchExportInput({
      ...request,
      resolved: whole,
      resupplyStops: [{ km: 30, name: 'Creek Store', optionIds: ['wa'] }],
    });
    expect(input.planStops?.map((stop) => [stop.km, stop.role])).toEqual([
      [20, 'night-stop'],
      [60, 'night-stop'],
      [80, 'night-stop'],
      [30, 'resupply'],
    ]);
  });

  it('times a FIT of plan days over the climb and any other range flat, from the pace given', () => {
    const fit = {
      ...request,
      prefs: { ...prefs, format: 'fit' as const },
      paceKmh: 4.5,
      startTime: 1800000000,
    };
    expect(watchExportInput(fit)).toMatchObject({
      pace: { baseKmh: 4.5, model: 'climb' },
      startTime: 1800000000,
    });
    const whole = resolveWatchRange({ ...base, mode: 'whole' }, trail, days, options)!;
    expect(watchExportInput({ ...fit, resolved: whole }).pace).toEqual({
      baseKmh: 4.5,
      model: 'flat',
    });
    const [file] = exportForWatch(watchExportInput(fit));
    expect(file.contents).toBeInstanceOf(Uint8Array);
    expect(watchFileLines(file, 'km')[0]).toContain('at your pace');
  });
});
