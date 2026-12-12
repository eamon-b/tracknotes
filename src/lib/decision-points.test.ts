import { describe, expect, it } from 'vitest';
import { decisionPointKind, nextDecisionPoint } from './decision-points';

const points = [
  { lat: 0, lon: 0, dist: 0 },
  { lat: 0, lon: 0.1, dist: 10 },
  { lat: 0, lon: 0.2, dist: 20 },
];

const wp = (name: string, type: string, km: number) => ({
  name,
  type,
  totalDistance: km,
  lat: 0,
  lon: km / 100,
});

describe('decisionPointKind', () => {
  it('knows junctions, fords and hazards, and nothing else', () => {
    expect(decisionPointKind('junction')).toBe('junction');
    expect(decisionPointKind('inlet-crossing')).toBe('ford');
    expect(decisionPointKind('hazard')).toBe('hazard');
    expect(decisionPointKind('gate')).toBeNull();
    expect(decisionPointKind('water')).toBeNull();
    expect(decisionPointKind('constructor')).toBeNull();
    expect(decisionPointKind(undefined)).toBeNull();
  });
});

describe('nextDecisionPoint', () => {
  it('finds the nearest one strictly ahead', () => {
    const waypoints = [
      wp('Behind', 'junction', 2),
      wp('Water', 'water', 4),
      wp('Ford', 'inlet-crossing', 9),
      wp('Hazard', 'hazard', 7),
    ];
    const next = nextDecisionPoint(5, waypoints, {}, points);
    expect(next).toMatchObject({ name: 'Hazard', kind: 'hazard', km: 7, source: 'waypoint' });
  });

  it('counts an alternate or side trip leaving the route ahead, placed on the track', () => {
    const next = nextDecisionPoint(
      5,
      [wp('Ford', 'ford', 9)],
      { alternates: [{ name: 'High route', startDistance: 6 }] },
      points
    );
    expect(next).toMatchObject({ name: 'High route', kind: 'junction', km: 6, source: 'alternate' });
    expect(next?.lon).toBeCloseTo(0.06, 10);
  });

  it('leaves out termini, nested variants and variants behind', () => {
    const next = nextDecisionPoint(
      5,
      [],
      {
        alternates: [{ name: 'Nested', startDistance: 6, parent: { name: 'x', index: 0 } }],
        sideTrips: [
          { name: 'End', type: 'terminus', startDistance: 7 },
          { name: 'Behind', startDistance: 3 },
          { name: 'Summit', type: 'side-trip', startDistance: 12 },
        ],
      },
      points
    );
    expect(next).toMatchObject({ name: 'Summit', source: 'side-trip', km: 12 });
  });

  it('is null with nothing ahead', () => {
    expect(nextDecisionPoint(15, [wp('J', 'junction', 10)], {}, points)).toBeNull();
  });
});
