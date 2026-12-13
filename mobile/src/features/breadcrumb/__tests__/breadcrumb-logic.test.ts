import {
  autoTriggerFor,
  FixRingBuffer,
  initialAutoStopState,
  leadInFixes,
  MAX_POINT_ACCURACY_M,
  noboKmFromDisplay,
  readOffTrackSections,
  sectionAt,
  shouldKeepPoint,
  stepAutoStop,
  thinFixes,
  type AutoStop,
  type AutoStopState,
  type RecordingTrigger,
  type SnappedBreadcrumbFix,
} from '../breadcrumb-logic';

/** ~1.11 m per 0.00001° of latitude. */
function fix(
  t: number,
  opts: { lat?: number; km?: number | null; off?: number | null; accuracy?: number | null } = {},
): SnappedBreadcrumbFix {
  return {
    lat: opts.lat ?? -35 + t * 0.0001,
    lon: 149,
    ele: 600,
    accuracy: opts.accuracy ?? 5,
    timestamp: t * 1000,
    km: opts.km === undefined ? t / 100 : opts.km,
    offTrailM: opts.off === undefined ? 5 : opts.off,
  };
}

const MIN = 60_000;

function run(
  autoStop: AutoStop,
  trigger: RecordingTrigger,
  fixes: SnappedBreadcrumbFix[],
  sections = [] as ReturnType<typeof readOffTrackSections>,
): boolean[] {
  let state: AutoStopState = initialAutoStopState();
  return fixes.map((f) => {
    const r = stepAutoStop(autoStop, trigger, state, f, sections);
    state = r.state;
    return r.stop;
  });
}

describe('readOffTrackSections', () => {
  it('is empty for a trail without the field (every trail today)', () => {
    expect(readOffTrackSections({ track: {} })).toEqual([]);
    expect(readOffTrackSections(null)).toEqual([]);
    expect(readOffTrackSections({ offTrackSections: 'nope' })).toEqual([]);
  });

  it('reads through the shared @lib/off-track reader: well-formed sections only, in km order', () => {
    const sections = readOffTrackSections({
      offTrackSections: [
        { startKm: 30, endKm: 31, kind: 'river' },
        { startKm: 10, endKm: 12, kind: 'scree', note: 'loose' },
        { startKm: 12, endKm: 10, kind: 'scree' }, // runs backwards
        { startKm: 'x', endKm: 3, kind: 'beach' },
        { startKm: 20, endKm: Infinity, kind: 'river' },
        { startKm: 40, endKm: 41 }, // no kind
        null,
      ],
    });
    expect(sections).toEqual([
      { startKm: 10, endKm: 12, kind: 'scree', note: 'loose' },
      { startKm: 30, endKm: 31, kind: 'river' },
    ]);
    expect(sectionAt(11, sections)?.kind).toBe('scree');
    expect(sectionAt(13, sections)).toBeNull();
    expect(sectionAt(null, sections)).toBeNull();
  });
});

describe('FixRingBuffer', () => {
  it('holds at most its capacity, oldest dropped first', () => {
    const b = new FixRingBuffer(3, 60 * MIN);
    for (let t = 1; t <= 5; t++) b.push(fix(t));
    expect(b.toArray().map((f) => f.timestamp)).toEqual([3000, 4000, 5000]);
  });

  it('drops fixes older than its age limit', () => {
    const b = new FixRingBuffer(10, 10_000);
    b.push(fix(1));
    b.push(fix(5));
    b.push(fix(20));
    expect(b.toArray().map((f) => f.timestamp)).toEqual([20000]);
  });

  it('gives the fixes from the last one outside the condition (where the hiker left)', () => {
    const b = new FixRingBuffer(10, 60 * MIN);
    b.push(fix(1, { off: 5 }));
    b.push(fix(2, { off: 20 })); // last on-trail fix
    b.push(fix(3, { off: 80 }));
    b.push(fix(4, { off: 120 }));
    expect(leadInFixes(b, 'off-trail', []).map((f) => f.timestamp)).toEqual([2000, 3000, 4000]);
  });

  it('gives everything when no buffered fix was on the trail', () => {
    const b = new FixRingBuffer(10, 60 * MIN);
    b.push(fix(1, { off: 90 }));
    b.push(fix(2, { off: 95 }));
    expect(leadInFixes(b, 'off-trail', [])).toHaveLength(2);
  });

  it('for a section, begins at the last fix before the section', () => {
    const sections = [{ startKm: 10, endKm: 12, kind: 'x' }];
    const b = new FixRingBuffer(10, 60 * MIN);
    b.push(fix(1, { km: 9.8 }));
    b.push(fix(2, { km: 9.95 }));
    b.push(fix(3, { km: 10.1 }));
    expect(leadInFixes(b, 'off-track-section', sections).map((f) => f.km)).toEqual([9.95, 10.1]);
  });
});

describe('thinning', () => {
  it('keeps the first fix, then only fixes at least 10 m on', () => {
    const a = fix(0, { lat: -35 });
    const near = fix(1, { lat: -35 + 0.00005 }); // ~5.6 m
    const far = fix(2, { lat: -35 + 0.0001 }); // ~11 m
    expect(shouldKeepPoint(a, null)).toBe(true);
    expect(shouldKeepPoint(near, a)).toBe(false);
    expect(shouldKeepPoint(far, a)).toBe(true);
    expect(thinFixes([a, near, far], null)).toEqual([a, far]);
  });

  it('drops a fix too vague to draw', () => {
    expect(shouldKeepPoint(fix(0, { accuracy: MAX_POINT_ACCURACY_M + 1 }), null)).toBe(false);
    expect(shouldKeepPoint(fix(0, { accuracy: null }), null)).toBe(true);
  });
});

describe('automatic triggers', () => {
  const sections = [{ startKm: 10, endKm: 12, kind: 'pathless' }];

  it('fires off-trail only past the guide threshold, and only when turned on', () => {
    const on = { offTrail: true, offTrackSections: false };
    expect(autoTriggerFor(fix(1, { off: 50 }), on, [])).toBeNull();
    expect(autoTriggerFor(fix(1, { off: 51 }), on, [])).toBe('off-trail');
    expect(
      autoTriggerFor(fix(1, { off: 500 }), { offTrail: false, offTrackSections: false }, []),
    ).toBeNull();
  });

  it('ignores an off-trail fix whose accuracy radius reaches back to the trail', () => {
    const on = { offTrail: true, offTrackSections: false };
    // ±90 m, 55 m off: could be on the trail.
    expect(autoTriggerFor(fix(1, { off: 55, accuracy: 90 }), on, [])).toBeNull();
    expect(autoTriggerFor(fix(1, { off: 55, accuracy: 56 }), on, [])).toBeNull();
    expect(autoTriggerFor(fix(1, { off: 55, accuracy: 55 }), on, [])).toBe('off-trail');
    expect(autoTriggerFor(fix(1, { off: 200, accuracy: 90 }), on, [])).toBe('off-trail');
  });

  it('fires in a marked section only when turned on, and never without sections', () => {
    const f = fix(1, { km: 11 });
    expect(autoTriggerFor(f, { offTrail: false, offTrackSections: true }, sections)).toBe(
      'off-track-section',
    );
    expect(autoTriggerFor(f, { offTrail: false, offTrackSections: false }, sections)).toBeNull();
    expect(autoTriggerFor(f, { offTrail: false, offTrackSections: true }, [])).toBeNull();
  });

  it('prefers off-trail when both apply', () => {
    expect(
      autoTriggerFor(
        fix(1, { km: 11, off: 200 }),
        { offTrail: true, offTrackSections: true },
        sections,
      ),
    ).toBe('off-trail');
  });
});

describe('auto-stop', () => {
  it('manual never stops by itself', () => {
    expect(run({ kind: 'manual' }, 'manual', [fix(1), fix(2, { off: 300 }), fix(900)])).toEqual([
      false,
      false,
      false,
    ]);
  });

  it('at-km stops when the km is crossed going up', () => {
    const stops = run({ kind: 'at-km', km: 5 }, 'manual', [
      fix(1, { km: 4.8 }),
      fix(2, { km: 4.95 }),
      fix(3, { km: 5.02 }),
    ]);
    expect(stops).toEqual([false, false, true]);
  });

  it('at-km stops when the km is crossed going down (walking the other way)', () => {
    const stops = run({ kind: 'at-km', km: 5 }, 'manual', [
      fix(1, { km: 5.3 }),
      fix(2, { km: 4.9 }),
    ]);
    expect(stops).toEqual([false, true]);
  });

  it('at-km does not stop on a fix that is off the trail', () => {
    const stops = run({ kind: 'at-km', km: 5 }, 'manual', [
      fix(1, { km: 4.9 }),
      fix(2, { km: 5.1, off: 300 }),
      fix(3, { km: 5.2 }),
    ]);
    expect(stops).toEqual([false, false, false]);
  });

  it('back-on-trail waits for the hiker to have left the trail first', () => {
    const fixes = [0, 5, 11, 20].map((m) => ({ ...fix(1), timestamp: m * MIN }));
    expect(run({ kind: 'back-on-trail', minutes: 10 }, 'manual', fixes)).toEqual([
      false,
      false,
      false,
      false,
    ]);
  });

  it('back-on-trail stops after the minutes back, and a new excursion restarts the clock', () => {
    const at = (m: number, off: number) => ({ ...fix(1, { off }), timestamp: m * MIN });
    const stops = run({ kind: 'back-on-trail', minutes: 10 }, 'off-trail', [
      at(0, 200),
      at(2, 10), // back
      at(8, 300), // off again
      at(9, 10), // back again
      at(18, 10), // 9 min
      at(19, 10), // 10 min
    ]);
    expect(stops).toEqual([false, false, false, false, false, true]);
  });

  it('back-on-trail for a section counts only time outside every section', () => {
    const sections = [{ startKm: 10, endKm: 12, kind: 'x' }];
    const at = (m: number, km: number) => ({ ...fix(1, { km, off: 5 }), timestamp: m * MIN });
    const stops = run(
      { kind: 'back-on-trail', minutes: 5 },
      'off-track-section',
      [at(0, 10.5), at(4, 11.5), at(10, 11.9), at(11, 12.2), at(15, 12.5), at(16, 12.6)],
      sections,
    );
    expect(stops).toEqual([false, false, false, false, false, true]);
  });
});

describe('noboKmFromDisplay', () => {
  it('maps a reversed guide km back to the NOBO scale', () => {
    expect(noboKmFromDisplay(30, false, 100)).toBe(30);
    expect(noboKmFromDisplay(30, true, 100)).toBe(70);
  });
});
