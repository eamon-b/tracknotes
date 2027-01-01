import { anchorDelta, kmFromAnchor, legLine, legsByRow } from '../list-legs';
import { toWaypointRows } from '../list-rows';
import type { TrailJson } from '../../../services/trail-loader';

type Waypoint = TrailJson['waypoints'][number];

const wp = (name: string, km: number | undefined, up?: number, down?: number): Waypoint => ({
  id: name,
  name,
  type: 'campsite',
  lat: 0,
  lon: 0,
  totalDistance: km,
  totalAscent: up,
  totalDescent: down,
});

const start = wp('Start', 0, 0, 0);
const creek = wp('Creek', 5, 100, 20);
const tank = wp('Tank Hill', 12.4, 440, 230);
const town = wp('Town', 12.4, 440, 230);

describe('legsByRow', () => {
  it('measures each row from the one above it, and the first from nothing', () => {
    const rows = toWaypointRows([start, creek, tank]);
    const legs = legsByRow(rows, true);
    expect(legs.has('Start')).toBe(false);
    expect(legs.get('Tank Hill')).toMatchObject({ from: creek, ascent: 340, descent: 210 });
  });

  it('measures across the rows a filter drops, not from them', () => {
    const rows = toWaypointRows([start, creek, tank]).filter((row) => row.key !== 'Creek');
    expect(legsByRow(rows, true).get('Tank Hill')).toMatchObject({
      from: start,
      km: 12.4,
      ascent: 440,
    });
  });

  it('has none for a place with no km', () => {
    expect(legsByRow(toWaypointRows([start, wp('Lost', undefined)]), true).size).toBe(0);
  });
});

describe('legLine', () => {
  const leg = (from: Waypoint, to: Waypoint) =>
    legsByRow(toWaypointRows([from, to]), true).get(to.name)!;

  it('says how far and how much climb, in the hiker’s units', () => {
    expect(legLine(leg(creek, tank), 'km')).toEqual({
      text: '7.4 km from Creek · ↑ 340 m ↓ 210 m',
      spoken: '7.4 km from Creek, 340 m up, 210 m down',
    });
    expect(legLine(leg(creek, tank), 'mi').text).toBe('4.6 mi from Creek · ↑ 1,115 ft ↓ 689 ft');
  });

  it('leaves the climb out where the data has none', () => {
    expect(legLine(leg(wp('A', 1), wp('B', 3)), 'km').text).toBe('2.0 km from A');
  });

  it('calls two places at one km level, not 0.0 km apart', () => {
    expect(legLine(leg(tank, town), 'km').text).toBe('Level with Tank Hill');
  });
});

describe('measuring from a place', () => {
  it('counts on from it, with the climb of the walk there', () => {
    expect(anchorDelta(creek, tank, 'km', true)).toEqual({
      distance: { text: '7.4 km on', spoken: '7.4 km on from Creek' },
      climb: {
        text: 'From Creek: ↑ 340 m ↓ 210 m',
        spoken: '340 m up, 210 m down walking from Creek',
      },
      back: false,
    });
  });

  it('counts back to a place before it, climbing the way the trail is walked', () => {
    expect(anchorDelta(tank, creek, 'km', true)).toMatchObject({
      distance: { text: '7.4 km back' },
      climb: { text: 'To Tank Hill: ↑ 340 m ↓ 210 m' },
      back: true,
    });
  });

  it('has nothing for a place with no km', () => {
    expect(anchorDelta(creek, wp('Lost', undefined), 'km', true)).toBeNull();
  });

  it('gives a place level with it no climb', () => {
    expect(anchorDelta(tank, town, 'km', true)).toMatchObject({
      distance: { text: 'Level', spoken: 'level with Tank Hill' },
      climb: null,
    });
  });

  it('measures a bare km the same way', () => {
    expect(kmFromAnchor(2, { km: 5, name: 'Creek' }, 'km').text).toBe('3.0 km back');
  });
});
