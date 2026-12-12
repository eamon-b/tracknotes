import {
  usePlanInputsStore,
  selectPrefs,
  selectPaceBaseKmh,
  clampHours,
  migratePlanInputs,
  DEFAULT_PREFS,
  MIN_DAILY_HOURS,
  MAX_DAILY_HOURS,
  selectWatchPrefs,
} from '../plan-inputs-store';
import { watchBudgetFor } from '@lib/watch-prefs';
import { DEFAULT_EXCLUDED_WAYPOINT_TYPES, WATCH_PRESETS } from '@lib/watch-route';
import { defaultSuggestPrefs } from '../plan-suggest';
import { DEFAULT_PLAN_THRESHOLDS, PLAN_THRESHOLD_BOUNDS } from '@lib/plan-types';

/**
 * Seed a legacy selection the way a build before the plan document wrote one.
 * Nothing sets it any more — the store only reads it and clears it.
 */
function seedLegacySelection(trailId: string, ids: string[]): void {
  const byTrail = usePlanInputsStore.getState().byTrail;
  usePlanInputsStore.setState({
    byTrail: {
      ...byTrail,
      [trailId]: { ...(byTrail[trailId] ?? DEFAULT_PREFS), resupplyStops: ids },
    },
  });
}

describe('plan-inputs-store', () => {
  beforeEach(() => {
    usePlanInputsStore.setState({ byTrail: {}, watch: undefined });
  });

  it('falls back to defaults for an untouched trail', () => {
    expect(selectPrefs('aawt')(usePlanInputsStore.getState())).toEqual(DEFAULT_PREFS);
  });

  it('remembers pace and daily hours per trail independently', () => {
    const { setPace, setDailyHours } = usePlanInputsStore.getState();
    setPace('aawt', 'fast');
    setDailyHours('aawt', 10);
    setPace('heysen', 'slow');

    const aawt = selectPrefs('aawt')(usePlanInputsStore.getState());
    const heysen = selectPrefs('heysen')(usePlanInputsStore.getState());
    expect(aawt).toEqual({ ...DEFAULT_PREFS, pace: 'fast', dailyHours: 10 });
    expect(heysen.pace).toBe('slow');
    // heysen keeps default hours (independent).
    expect(heysen.dailyHours).toBe(DEFAULT_PREFS.dailyHours);
  });

  it('clamps daily hours to the allowed range', () => {
    expect(clampHours(1)).toBe(MIN_DAILY_HOURS);
    expect(clampHours(99)).toBe(MAX_DAILY_HOURS);
    expect(clampHours(8.4)).toBe(8);

    usePlanInputsStore.getState().setDailyHours('aawt', 100);
    expect(selectPrefs('aawt')(usePlanInputsStore.getState()).dailyHours).toBe(MAX_DAILY_HOURS);
  });

  it('clamps daily hours to the minimum through the store', () => {
    usePlanInputsStore.getState().setDailyHours('aawt', 1);
    expect(selectPrefs('aawt')(usePlanInputsStore.getState()).dailyHours).toBe(MIN_DAILY_HOURS);
  });

  describe('selectPrefs robustness', () => {
    it('returns a stable reference for the same stored entry', () => {
      usePlanInputsStore.getState().setPace('aawt', 'fast');
      const state = usePlanInputsStore.getState();
      const a = selectPrefs('aawt')(state);
      const b = selectPrefs('aawt')(state);
      // Same reference — required so useStore does not loop on a fresh object.
      expect(a).toBe(b);
    });

    it('back-fills a missing field from DEFAULT_PREFS', () => {
      // Simulate an entry persisted before `pace` existed (missing field).
      usePlanInputsStore.setState({
        byTrail: { aawt: { dailyHours: 10 } as never },
      });
      const prefs = selectPrefs('aawt')(usePlanInputsStore.getState());
      expect(prefs.dailyHours).toBe(10);
      expect(prefs.pace).toBe(DEFAULT_PREFS.pace);
    });

    it('returns DEFAULT_PREFS reference for an untouched trail', () => {
      expect(selectPrefs('unknown')(usePlanInputsStore.getState())).toBe(DEFAULT_PREFS);
    });
  });

  describe('selectPaceBaseKmh', () => {
    it('defaults to 4 km/h (Average) for an untouched trail', () => {
      expect(selectPaceBaseKmh('aawt')(usePlanInputsStore.getState())).toBe(4);
    });

    it('resolves the pace preset to its walking speed', () => {
      usePlanInputsStore.getState().setPace('aawt', 'slow');
      expect(selectPaceBaseKmh('aawt')(usePlanInputsStore.getState())).toBe(3);
      usePlanInputsStore.getState().setPace('aawt', 'fast');
      expect(selectPaceBaseKmh('aawt')(usePlanInputsStore.getState())).toBe(5);
    });

    it('is isolated per trail', () => {
      usePlanInputsStore.getState().setPace('aawt', 'slow');
      const state = usePlanInputsStore.getState();
      expect(selectPaceBaseKmh('aawt')(state)).toBe(3);
      // An untouched trail is unaffected — still the Average default.
      expect(selectPaceBaseKmh('heysen')(state)).toBe(4);
    });
  });

  describe('the legacy resupplyStops field', () => {
    it('reads back a selection an older build persisted', () => {
      seedLegacySelection('cdt', ['w_a', 'w_b']);
      expect(selectPrefs('cdt')(usePlanInputsStore.getState()).resupplyStops).toEqual([
        'w_a',
        'w_b',
      ]);
    });

    it('is undefined for an entry saved before the field existed', () => {
      usePlanInputsStore.getState().setPace('cdt', 'fast');
      expect(selectPrefs('cdt')(usePlanInputsStore.getState()).resupplyStops).toBeUndefined();
    });

    it('collapses a non-string-array value to undefined', () => {
      usePlanInputsStore.setState({
        byTrail: { cdt: { dailyHours: 8, pace: 'average', resupplyStops: 'w_a' } as never },
      });
      expect(selectPrefs('cdt')(usePlanInputsStore.getState()).resupplyStops).toBeUndefined();

      usePlanInputsStore.setState({
        byTrail: { cdt: { dailyHours: 8, pace: 'average', resupplyStops: [1, 2] } as never },
      });
      expect(selectPrefs('cdt')(usePlanInputsStore.getState()).resupplyStops).toBeUndefined();
    });

    it('keeps pace and hours when the selection is cleared', () => {
      const { setPace, setDailyHours, clearResupplyStops } = usePlanInputsStore.getState();
      setPace('cdt', 'slow');
      setDailyHours('cdt', 10);
      seedLegacySelection('cdt', ['w_a']);
      // Reset drops the leftovers so they cannot come back as the fallback,
      // and leaves how fast this hiker walks alone.
      clearResupplyStops('cdt');

      const prefs = selectPrefs('cdt')(usePlanInputsStore.getState());
      expect(prefs.resupplyStops).toBeUndefined();
      expect(prefs.pace).toBe('slow');
      expect(prefs.dailyHours).toBe(10);
    });

    it('is dropped with the whole entry by clearTrail', () => {
      seedLegacySelection('cdt', ['w_a']);
      usePlanInputsStore.getState().clearTrail('cdt');
      expect(usePlanInputsStore.getState().byTrail.cdt).toBeUndefined();
    });
  });

  describe('the "Next days" suggest prefs', () => {
    it('is absent until the card first saves it', () => {
      usePlanInputsStore.getState().setPace('aawt', 'fast');
      expect(selectPrefs('aawt')(usePlanInputsStore.getState()).suggest).toBeUndefined();
    });

    it('persists per trail, alongside pace and hours', () => {
      const { setPace, setDailyHours, setSuggestPrefs } = usePlanInputsStore.getState();
      setPace('aawt', 'fast');
      setDailyHours('aawt', 10);
      const suggest = { ...defaultSuggestPrefs(10, 5), mode: 'ranges' as const, days: 5 };
      setSuggestPrefs('aawt', suggest);

      const aawt = selectPrefs('aawt')(usePlanInputsStore.getState());
      expect(aawt.suggest).toEqual(suggest);
      expect(aawt.pace).toBe('fast');
      expect(aawt.dailyHours).toBe(10);
      // Another trail is untouched.
      expect(selectPrefs('heysen')(usePlanInputsStore.getState()).suggest).toBeUndefined();
    });

    it('starts a fresh trail from DEFAULT_PREFS', () => {
      const suggest = defaultSuggestPrefs(8, 4);
      usePlanInputsStore.getState().setSuggestPrefs('heysen', suggest);
      expect(selectPrefs('heysen')(usePlanInputsStore.getState())).toEqual({
        ...DEFAULT_PREFS,
        suggest,
      });
    });

    it('replaces the whole object on a second save', () => {
      const { setSuggestPrefs } = usePlanInputsStore.getState();
      setSuggestPrefs('aawt', defaultSuggestPrefs(8, 4));
      const next = { ...defaultSuggestPrefs(8, 4), alternatives: 1 };
      setSuggestPrefs('aawt', next);
      expect(selectPrefs('aawt')(usePlanInputsStore.getState()).suggest).toEqual(next);
    });

    it('drops a malformed value and keeps the rest of the entry', () => {
      const good = defaultSuggestPrefs(8, 4);
      const malformed: unknown[] = [
        'ranges',
        { ...good, mode: 'fast' },
        { ...good, days: '3' },
        { ...good, distance: { on: true, min: 20 } },
        { ...good, ascent: { on: 'yes', min: 0, max: 1000 } },
        { ...good, hours: { on: true, min: Number.NaN, max: 9 } },
      ];
      for (const suggest of malformed) {
        usePlanInputsStore.setState({
          byTrail: { cdt: { dailyHours: 10, pace: 'slow', suggest } as never },
        });
        const prefs = selectPrefs('cdt')(usePlanInputsStore.getState());
        expect(prefs.suggest).toBeUndefined();
        expect(prefs.dailyHours).toBe(10);
        expect(prefs.pace).toBe('slow');
      }
    });

    it('survives clearResupplyStops and goes with clearTrail', () => {
      const suggest = defaultSuggestPrefs(8, 4);
      usePlanInputsStore.getState().setSuggestPrefs('cdt', suggest);
      seedLegacySelection('cdt', ['w_a']);
      usePlanInputsStore.getState().clearResupplyStops('cdt');
      expect(selectPrefs('cdt')(usePlanInputsStore.getState()).suggest).toEqual(suggest);

      usePlanInputsStore.getState().clearTrail('cdt');
      expect(usePlanInputsStore.getState().byTrail.cdt).toBeUndefined();
    });
  });

  describe('migratePlanInputs', () => {
    it('collapses absent state to an empty map', () => {
      expect(migratePlanInputs(undefined, 0)).toEqual({ byTrail: {} });
      expect(migratePlanInputs(null, 0)).toEqual({ byTrail: {} });
    });

    it('collapses non-object / malformed state to an empty map', () => {
      expect(migratePlanInputs('nope', 0)).toEqual({ byTrail: {} });
      expect(migratePlanInputs({ nonsense: 1 }, 0)).toEqual({ byTrail: {} });
      expect(migratePlanInputs({ byTrail: 5 }, 0)).toEqual({ byTrail: {} });
    });

    it('preserves a well-formed byTrail map', () => {
      const byTrail = { aawt: { dailyHours: 10, pace: 'fast' as const } };
      expect(migratePlanInputs({ byTrail }, 0)).toEqual({ byTrail });
    });
  });
  describe('the watch export settings', () => {
    const watch = () => selectWatchPrefs(usePlanInputsStore.getState());

    it('has no brand until the hiker picks one', () => {
      expect(watch()).toBeNull();
      // Nothing to change the figures of yet.
      usePlanInputsStore.getState().setWatchBudget('maxTrackPoints', 500);
      usePlanInputsStore.getState().setWatchFormat('fit');
      expect(watch()).toBeNull();
    });

    it("fills the budget fields from the brand's preset and the checklist from the shared initial value", () => {
      usePlanInputsStore.getState().setWatchBrand('garmin');
      expect(watch()).toEqual({
        brand: 'garmin',
        budget: {
          maxTrackPoints: WATCH_PRESETS.garmin.maxTrackPoints,
          maxCoursePoints: WATCH_PRESETS.garmin.maxCoursePoints,
          courseNameChars: WATCH_PRESETS.garmin.courseNameChars,
          pointNameChars: WATCH_PRESETS.garmin.pointNameChars,
        },
        excludeTypes: [...DEFAULT_EXCLUDED_WAYPOINT_TYPES],
        format: 'gpx',
      });
    });

    it('keeps a figure the hiker changed, and refuses one the field cannot hold', () => {
      const store = usePlanInputsStore.getState();
      store.setWatchBrand('garmin');
      store.setWatchBudget('maxCoursePoints', 200);
      store.setWatchBudget('maxTrackPoints', 1);
      store.setWatchBudget('courseNameChars', 12.5);
      expect(watch()?.budget).toEqual({ ...watchBudgetFor('garmin'), maxCoursePoints: 200 });
    });

    it('refills the budget on a change of brand, keeps the checklist, and drops a format the brand does not take', () => {
      const store = usePlanInputsStore.getState();
      store.setWatchBrand('garmin');
      store.setWatchFormat('fit');
      store.setWatchBudget('maxCoursePoints', 200);
      store.setWatchExcludeTypes(['junction']);
      expect(watch()?.format).toBe('fit');
      store.setWatchBrand('polar');
      expect(watch()).toEqual({
        brand: 'polar',
        budget: watchBudgetFor('polar'),
        excludeTypes: ['junction'],
        format: 'gpx',
      });
      // FIT is Garmin's only.
      store.setWatchFormat('fit');
      expect(watch()?.format).toBe('gpx');
    });

    it('picking the same brand again does not wipe the changed figures', () => {
      const store = usePlanInputsStore.getState();
      store.setWatchBrand('coros');
      store.setWatchBudget('maxTrackPoints', 3000);
      store.setWatchBrand('coros');
      expect(watch()?.budget.maxTrackPoints).toBe(3000);
    });

    it('scrubs a stored blob: unknown brand, bad figures, a format the brand lacks', () => {
      usePlanInputsStore.setState({ watch: { brand: 'casio' } as never });
      expect(watch()).toBeNull();
      usePlanInputsStore.setState({
        watch: {
          brand: 'suunto',
          budget: { maxTrackPoints: 'lots', maxCoursePoints: 80 },
          excludeTypes: 'none',
          format: 'fit',
        } as never,
      });
      expect(watch()).toEqual({
        brand: 'suunto',
        budget: { ...watchBudgetFor('suunto'), maxCoursePoints: 80 },
        excludeTypes: [...DEFAULT_EXCLUDED_WAYPOINT_TYPES],
        format: 'gpx',
      });
      // One object per stored blob, so a selector does not loop.
      expect(watch()).toBe(watch());
    });

    it('survives a migration, and is persisted beside the per-trail prefs', () => {
      const stored = { brand: 'garmin' };
      expect(migratePlanInputs({ byTrail: {}, watch: stored }, 0)).toEqual({
        byTrail: {},
        watch: stored,
      });
      expect(migratePlanInputs({ byTrail: {}, watch: 'garmin' }, 0)).toEqual({ byTrail: {} });
    });
  });

  describe('planning thresholds', () => {
    it('start from the shared initial values', () => {
      const prefs = selectPrefs('aawt')(usePlanInputsStore.getState());
      expect(prefs.dryStretchKm).toBe(DEFAULT_PLAN_THRESHOLDS.dryStretchKm);
      expect(prefs.foodGramsPerDay).toBe(DEFAULT_PLAN_THRESHOLDS.foodGramsPerDay);
      expect(prefs.longCarryDays).toBe(DEFAULT_PLAN_THRESHOLDS.longCarryDays);
    });

    it('are set per trail, clamped into range, and keep pace and hours', () => {
      const { setThreshold, setPace } = usePlanInputsStore.getState();
      setPace('aawt', 'fast');
      setThreshold('aawt', 'dryStretchKm', 25);
      setThreshold('aawt', 'foodGramsPerDay', 99999);
      setThreshold('aawt', 'longCarryDays', 0);

      const aawt = selectPrefs('aawt')(usePlanInputsStore.getState());
      expect(aawt.pace).toBe('fast');
      expect(aawt.dryStretchKm).toBe(25);
      expect(aawt.foodGramsPerDay).toBe(PLAN_THRESHOLD_BOUNDS.foodGramsPerDay.max);
      expect(aawt.longCarryDays).toBe(PLAN_THRESHOLD_BOUNDS.longCarryDays.min);
      expect(selectPrefs('heysen')(usePlanInputsStore.getState()).dryStretchKm).toBe(
        DEFAULT_PLAN_THRESHOLDS.dryStretchKm,
      );
    });

    it('back-fills an entry persisted before they existed, and scrubs an unusable one', () => {
      usePlanInputsStore.setState({
        byTrail: {
          old: { dailyHours: 6, pace: 'slow' } as never,
          bad: { ...DEFAULT_PREFS, dryStretchKm: -3, foodGramsPerDay: 'lots' } as never,
        },
      });
      const old = selectPrefs('old')(usePlanInputsStore.getState());
      expect(old).toMatchObject({ dailyHours: 6, pace: 'slow', ...DEFAULT_PLAN_THRESHOLDS });
      const bad = selectPrefs('bad')(usePlanInputsStore.getState());
      expect(bad.dryStretchKm).toBe(DEFAULT_PLAN_THRESHOLDS.dryStretchKm);
      expect(bad.foodGramsPerDay).toBe(DEFAULT_PLAN_THRESHOLDS.foodGramsPerDay);
    });
  });
});
