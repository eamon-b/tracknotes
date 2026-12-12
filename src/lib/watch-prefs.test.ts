import { describe, expect, it } from 'vitest';

import { WATCH_BRANDS, WATCH_BRAND_ORDER } from './watch-brands';
import { sanitiseWatchExportPrefs, watchBudgetFor, watchPrefsForBrand, type WatchExportPrefs } from './watch-prefs';
import { DEFAULT_EXCLUDED_WAYPOINT_TYPES, WATCH_PRESETS } from './watch-route';

describe('watchBudgetFor', () => {
  it('is the brand’s preset row, for every brand', () => {
    for (const brand of WATCH_BRAND_ORDER) {
      const preset = WATCH_PRESETS[WATCH_BRANDS[brand].preset];
      expect(watchBudgetFor(brand)).toEqual({
        maxTrackPoints: preset.maxTrackPoints,
        maxCoursePoints: preset.maxCoursePoints,
        courseNameChars: preset.courseNameChars,
        pointNameChars: preset.pointNameChars,
      });
    }
  });

  it('hands out a copy, so a typed figure never edits the preset', () => {
    const budget = watchBudgetFor('polar');
    budget.maxTrackPoints = 500;
    expect(watchBudgetFor('polar').maxTrackPoints).toBe(WATCH_PRESETS.polar.maxTrackPoints);
  });
});

describe('watchPrefsForBrand', () => {
  it('the first pick starts from the preset, the brand’s first format and the initial checklist', () => {
    expect(watchPrefsForBrand('garmin')).toEqual({
      brand: 'garmin',
      budget: watchBudgetFor('garmin'),
      excludeTypes: [...DEFAULT_EXCLUDED_WAYPOINT_TYPES],
      format: 'gpx',
    });
  });

  it('another brand refills the budget, keeps the checklist, and keeps the format only if it takes it', () => {
    const garmin: WatchExportPrefs = {
      brand: 'garmin',
      budget: { ...watchBudgetFor('garmin'), maxTrackPoints: 4000 },
      excludeTypes: ['hut'],
      format: 'fit',
    };
    expect(watchPrefsForBrand('coros', garmin)).toEqual({
      brand: 'coros',
      budget: watchBudgetFor('coros'),
      excludeTypes: ['hut'],
      format: 'gpx',
    });
    // The same brand again keeps what the hiker typed.
    expect(watchPrefsForBrand('garmin', garmin)).toBe(garmin);
  });
});

describe('sanitiseWatchExportPrefs', () => {
  const good: WatchExportPrefs = {
    brand: 'garmin',
    budget: { maxTrackPoints: 4000, maxCoursePoints: 0, courseNameChars: 12, pointNameChars: 9 },
    excludeTypes: ['milestone'],
    format: 'fit',
  };

  it('passes well-formed settings through, through JSON too', () => {
    expect(sanitiseWatchExportPrefs(good)).toEqual(good);
    expect(sanitiseWatchExportPrefs(JSON.parse(JSON.stringify(good)))).toEqual(good);
  });

  it('is null without a known brand: the brand is never guessed', () => {
    for (const raw of [undefined, null, 'garmin', 7, [], {}, { brand: 'casio' }, { ...good, brand: 'toString' }])
      expect(sanitiseWatchExportPrefs(raw)).toBeNull();
  });

  it('a figure the field cannot hold becomes the brand’s preset figure', () => {
    const preset = watchBudgetFor('garmin');
    const scrubbed = sanitiseWatchExportPrefs({
      ...good,
      budget: { maxTrackPoints: 1, maxCoursePoints: -3, courseNameChars: 'twelve', pointNameChars: 9.5 },
    });
    expect(scrubbed?.budget).toEqual(preset);
    expect(sanitiseWatchExportPrefs({ ...good, budget: null })?.budget).toEqual(preset);
    expect(sanitiseWatchExportPrefs({ ...good, budget: { maxTrackPoints: 300 } })?.budget).toEqual({
      ...preset,
      maxTrackPoints: 300,
    });
  });

  it('a figure over the field’s maximum becomes the preset’s too', () => {
    const preset = watchBudgetFor('garmin');
    expect(
      sanitiseWatchExportPrefs({
        ...good,
        budget: { maxTrackPoints: 1e308, maxCoursePoints: 1001, courseNameChars: 65, pointNameChars: 1e9 },
      })?.budget
    ).toEqual(preset);
    expect(
      sanitiseWatchExportPrefs({
        ...good,
        budget: { maxTrackPoints: 100_000, maxCoursePoints: 1000, courseNameChars: 64, pointNameChars: 64 },
      })?.budget
    ).toEqual({ maxTrackPoints: 100_000, maxCoursePoints: 1000, courseNameChars: 64, pointNameChars: 64 });
  });

  it('a format the brand does not take becomes its first', () => {
    expect(sanitiseWatchExportPrefs({ ...good, brand: 'coros' })?.format).toBe('gpx');
    expect(sanitiseWatchExportPrefs({ ...good, format: 'tcx' })?.format).toBe('gpx');
    expect(sanitiseWatchExportPrefs({ ...good, format: undefined })?.format).toBe('gpx');
  });

  it('the checklist keeps its strings, tidied, and an empty one stays empty', () => {
    expect(
      sanitiseWatchExportPrefs({ ...good, excludeTypes: [' Hut ', 'hut', 3, null, '', 'gap'] })?.excludeTypes
    ).toEqual(['hut', 'gap']);
    expect(sanitiseWatchExportPrefs({ ...good, excludeTypes: [] })?.excludeTypes).toEqual([]);
    expect(sanitiseWatchExportPrefs({ ...good, excludeTypes: 'hut' })?.excludeTypes).toEqual([
      ...DEFAULT_EXCLUDED_WAYPOINT_TYPES,
    ]);
  });
});
