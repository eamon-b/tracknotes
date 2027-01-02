import { POI_CATEGORIES } from '@lib/poi-display';
import {
  familyForType,
  matchesFamily,
  matchesPoiFamily,
  poiCategoriesForFamily,
  formatSignedDistance,
  FILTER_FAMILIES,
  formatShortDistance,
} from '../waypoint-filters';

describe('familyForType', () => {
  it('maps types to their filterable family', () => {
    expect(familyForType('water')).toBe('water');
    expect(familyForType('water-tank')).toBe('water');
    expect(familyForType('campsite')).toBe('camp');
    expect(familyForType('town')).toBe('town');
    expect(familyForType('hut')).toBe('shelter');
  });

  it('classes junctions/hazards/unknowns as "other"', () => {
    expect(familyForType('junction')).toBe('other');
    expect(familyForType('hazard')).toBe('other');
    expect(familyForType('totally-made-up')).toBe('other');
  });
});

describe('matchesFamily', () => {
  it('all matches everything', () => {
    expect(matchesFamily({ type: 'junction' }, 'all')).toBe(true);
    expect(matchesFamily({ type: 'water' }, 'all')).toBe(true);
  });

  it('a family matches only its own types', () => {
    expect(matchesFamily({ type: 'water' }, 'water')).toBe(true);
    expect(matchesFamily({ type: 'campsite' }, 'water')).toBe(false);
    expect(matchesFamily({ type: 'campsite', recordedWater: { supply: 'tap' } }, 'water')).toBe(
      true,
    );
    expect(matchesFamily({ type: 'junction' }, 'shelter')).toBe(false);
  });

  it('lists a teahouse under Water, Town and Shelter, and its turn-off under Town only', () => {
    // The distance strip and the water carry count a teahouse as all three;
    // a Three Passes Water chip that hid them would list nothing at all.
    expect(familyForType('teahouse')).toBe('shelter');
    expect(matchesFamily({ type: 'teahouse' }, 'water')).toBe(true);
    expect(matchesFamily({ type: 'teahouse' }, 'town')).toBe(true);
    expect(matchesFamily({ type: 'teahouse' }, 'shelter')).toBe(true);
    expect(matchesFamily({ type: 'teahouse' }, 'camp')).toBe(false);
    expect(matchesFamily({ type: 'teahouse-access' }, 'water')).toBe(false);
    expect(matchesFamily({ type: 'teahouse-access' }, 'town')).toBe(true);
  });

  it('the favorites family is an id-based cut, not a type-based one', () => {
    // Type is irrelevant; only the isFavorite flag decides.
    expect(matchesFamily({ type: 'water' }, 'favorites', true)).toBe(true);
    expect(matchesFamily({ type: 'water' }, 'favorites', false)).toBe(false);
    expect(matchesFamily({ type: 'junction' }, 'favorites', true)).toBe(true);
  });

  it('type-based families ignore the isFavorite flag', () => {
    expect(matchesFamily({ type: 'water' }, 'water', false)).toBe(true);
    expect(matchesFamily({ type: 'campsite' }, 'water', true)).toBe(false);
    expect(matchesFamily({ type: 'anything' }, 'all', false)).toBe(true);
  });

  it("the 'planned' family is an id-based cut, like favorites", () => {
    // Type is irrelevant; only the isPlanned flag decides.
    expect(matchesFamily({ type: 'town' }, 'planned', false, true)).toBe(true);
    expect(matchesFamily({ type: 'town' }, 'planned', true, false)).toBe(false);
    expect(matchesFamily({ type: 'junction' }, 'planned', false, true)).toBe(true);
  });

  it('type-based families ignore the isPlanned flag', () => {
    expect(matchesFamily({ type: 'town' }, 'town', false, false)).toBe(true);
    expect(matchesFamily({ type: 'water' }, 'town', false, true)).toBe(false);
  });

  it('exposes exactly the seven chips (favorites second, planned third)', () => {
    expect(FILTER_FAMILIES.map((f) => f.value)).toEqual([
      'all',
      'favorites',
      'planned',
      'water',
      'camp',
      'town',
      'shelter',
    ]);
  });
});

describe('formatSignedDistance', () => {
  it('reads "Level with you", not "Here", when the hiker or place is off the line', () => {
    expect(formatSignedDistance(0.01, 'km')).toEqual({ label: 'Here', direction: 'here' });
    expect(formatSignedDistance(0.01, 'km', { offLine: true })).toEqual({
      label: 'Level with you',
      direction: 'here',
    });
    expect(formatSignedDistance(2, 'km', { offLine: true }).label).toBe('2.0 km ahead');
  });

  it('labels positive deltas as ahead', () => {
    expect(formatSignedDistance(12.4, 'km')).toEqual({
      label: '12.4 km ahead',
      direction: 'ahead',
    });
  });

  it('labels negative deltas as behind (magnitude only)', () => {
    expect(formatSignedDistance(-3.1, 'km')).toEqual({
      label: '3.1 km behind',
      direction: 'behind',
    });
  });

  it('collapses a near-zero delta to "Here"', () => {
    expect(formatSignedDistance(0, 'km')).toEqual({ label: 'Here', direction: 'here' });
    expect(formatSignedDistance(0.01, 'km').direction).toBe('here');
  });

  it('is unit-aware', () => {
    expect(formatSignedDistance(1.609344, 'mi').label).toBe('1.0 mi ahead');
  });
});

describe('poiCategoriesForFamily', () => {
  it('shows every category under "all"', () => {
    expect([...poiCategoriesForFamily('all')]).toEqual([...POI_CATEGORIES]);
  });

  it('maps each POI-bearing family to its own categories', () => {
    expect([...poiCategoriesForFamily('water')]).toEqual(['water']);
    expect([...poiCategoriesForFamily('camp')]).toEqual(['camping']);
    expect([...poiCategoriesForFamily('town')]).toEqual(['resupply', 'restaurant']);
  });

  it('shows no POIs for the families OSM has no counterpart for', () => {
    // A hut is a curated waypoint or nothing, and a POI can never be starred
    // nor ticked as a resupply stop.
    expect([...poiCategoriesForFamily('shelter')]).toEqual([]);
    expect([...poiCategoriesForFamily('favorites')]).toEqual([]);
    expect([...poiCategoriesForFamily('planned')]).toEqual([]);
  });
});

describe('matchesPoiFamily', () => {
  it('scopes POIs to the chip', () => {
    expect(matchesPoiFamily('water', 'water')).toBe(true);
    expect(matchesPoiFamily('camping', 'water')).toBe(false);
    expect(matchesPoiFamily('restaurant', 'town')).toBe(true);
    expect(matchesPoiFamily('resupply', 'town')).toBe(true);
    expect(matchesPoiFamily('transport', 'town')).toBe(false);
  });

  it('never shows a POI under shelter or favorites', () => {
    for (const category of POI_CATEGORIES) {
      expect(matchesPoiFamily(category, 'shelter')).toBe(false);
      expect(matchesPoiFamily(category, 'favorites')).toBe(false);
    }
  });

  it('lets an unknown category through "all", as visiblePois does', () => {
    expect(matchesPoiFamily('viewpoint', 'all')).toBe(true);
    expect(matchesPoiFamily('viewpoint', 'water')).toBe(false);
  });
});

describe('formatShortDistance', () => {
  it('reads metres for metric users and feet for imperial ones', () => {
    expect(formatShortDistance(120.4, 'km')).toBe('120 m');
    expect(formatShortDistance(120, 'mi')).toBe('394 ft');
    expect(formatShortDistance(999, 'mi')).toBe('3,278 ft');
  });

  it('switches to the distance unit from a kilometre on', () => {
    expect(formatShortDistance(1000, 'km')).toBe('1.0 km');
    expect(formatShortDistance(238_131, 'km')).toBe('238.1 km');
    expect(formatShortDistance(1000, 'mi')).toBe('0.6 mi');
  });
});
