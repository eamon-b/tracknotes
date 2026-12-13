import { fabSlots } from '../fab-slots';

describe('fabSlots', () => {
  const combos = [false, true].flatMap((showLayers) =>
    [false, true].flatMap((hasPlan) =>
      [false, true].map((showRecord) => ({ showLayers, hasPlan, showRecord })),
    ),
  );

  it.each(combos)('gives every shown button its own slot (%o)', (input) => {
    const slots = Object.values(fabSlots(input)).filter((s): s is number => s !== null);
    expect(new Set(slots).size).toBe(slots.length);
  });

  it.each(combos)('stacks the shown buttons without gaps (%o)', (input) => {
    const slots = Object.values(fabSlots(input))
      .filter((s): s is number => s !== null)
      .sort((a, b) => a - b);
    slots.forEach((s, i) => expect(s).toBe(slots[0] + i));
  });

  it('shows only the buttons asked for', () => {
    const s = fabSlots({ showLayers: false, hasPlan: false, showRecord: false });
    expect(s.layers).toBeNull();
    expect(s.plan).toBeNull();
    expect(s.record).toBeNull();
  });

  it('keeps Record below Navigation tools and above Add waypoint, layers and plan', () => {
    const s = fabSlots({ showLayers: true, hasPlan: true, showRecord: true });
    expect(s.record).toBeGreaterThan(s.plan!);
    expect(s.plan).toBeGreaterThan(s.layers!);
    expect(s.layers).toBeGreaterThan(s.addWaypoint);
    expect(s.navTools).toBeGreaterThan(s.record!);
  });
});
