import { describe, it, expect } from 'vitest';
import { importGpx } from './gpx-import';
import { importedWaypointType, waypointTypeFromSymbol } from './import-waypoint-types';
import { isResupplyWaypoint, isWaterWaypoint } from './waypoint-taxonomy';

function typeOf(inner: string): string {
  const { trail } = importGpx(
    `<gpx><wpt lat="-37" lon="147">${inner}</wpt><trk><trkseg>` +
      '<trkpt lat="-37" lon="147"/><trkpt lat="-37.01" lon="147"/></trkseg></trk></gpx>'
  );
  return trail.waypoints[0].type;
}

describe('imported <type>', () => {
  it.each(['user', 'Waypoint', 'WPT', ' '])('reads the name when the type is only "%s"', type => {
    expect(typeOf(`<name>Smith water tank</name><type>${type}</type>`)).toBe('water-tank');
  });

  it('knows its own types and aliases however they are spelt', () => {
    expect(importedWaypointType('Water Tank')).toBe('water-tank');
    expect(importedWaypointType('CAMPSITE')).toBe('campsite');
    expect(importedWaypointType('Drinking Water')).toBe('water');
    expect(isWaterWaypoint(importedWaypointType('water source'))).toBe(true);
    expect(isResupplyWaypoint(importedWaypointType('Post_Office'))).toBe(true);
  });

  it('keeps an unknown word as it came', () => {
    expect(typeOf('<name>Smith water tank</name><type>Fire Trail</type>')).toBe('Fire Trail');
  });

  it('never reads a turn-off to water as water', () => {
    for (const type of ['Water Access', 'water_access', 'water-access']) {
      expect(isWaterWaypoint(importedWaypointType(type))).toBe(false);
    }
    expect(importedWaypointType('Town Access')).toBe('town-access');
  });
});

describe('imported <sym>', () => {
  it('types a waypoint whose name says nothing', () => {
    expect(typeOf('<name>012</name><sym>Drinking Water</sym>')).toBe('water');
    expect(typeOf('<name>012</name><sym>Campground</sym><type>user</type>')).toBe('campsite');
  });

  it('gives way to a type and a name prefix, and outranks words in the name', () => {
    expect(typeOf('<name>012</name><sym>Drinking Water</sym><type>hut</type>')).toBe('hut');
    expect(typeOf('<name>C: Long Gully</name><sym>Summit</sym>')).toBe('campsite');
    expect(typeOf('<name>Water Tank Camp</name><sym>Campground</sym>')).toBe('campsite');
  });

  it('settles nothing from a symbol that could be several things', () => {
    for (const sym of ['Flag, Blue', 'Lodge', 'City (Small)', 'constructor']) {
      expect(waypointTypeFromSymbol(sym)).toBeUndefined();
    }
    expect(typeOf('<name>Smith Hut</name><sym>Lodge</sym>')).toBe('hut');
  });
});
