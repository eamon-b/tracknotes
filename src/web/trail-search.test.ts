import { describe, expect, it } from 'vitest';
import { matchesSearch, placeSearchText } from './trail-search';

describe('matchesSearch', () => {
  it.each([
    ['Pouakai', 'Pouākai Circuit'],
    ['pouākai', 'Pouākai Circuit'],
    ['te pua-a-tane', 'Te Pua-a-Tāne Circuit'],
    ['rees-cascade', 'Rees–Cascade Saddle Traverse'],
    ['rees cascade', 'Rees–Cascade Saddle Traverse'],
    ['arthurs pass', "Arthur's Pass National Park"],
    ['mount holdsworth', 'Mt Holdsworth–Jumbo Circuit'],
    ['mt aspiring', 'Mount Aspiring National Park'],
    ['hume hovell', 'Hume and Hovell Track H&H'],
    ['h&h', 'Hume and Hovell Track H&H'],
    ['track overland', 'Overland Track'],
    ['  ', 'anything'],
    ['...', 'anything'],
  ])('%s finds %s', (query, text) => {
    expect(matchesSearch(query, text)).toBe(true);
  });

  it('needs every word', () => {
    expect(matchesSearch('overland heysen', 'Overland Track')).toBe(false);
  });

  it('matches one- and two-letter words only at the start of a word', () => {
    expect(matchesSearch('nt', 'Around the Mountain Circuit')).toBe(false);
    expect(matchesSearch('nt', `Larapinta Trail ${placeSearchText('AU', ['NT'])}`)).toBe(true);
    // Half-typed longer words still match as they are typed.
    expect(matchesSearch('he', 'Heysen Trail')).toBe(true);
  });
});

describe('placeSearchText', () => {
  it('has codes, names and common aliases', () => {
    expect(matchesSearch('milford nz', `Milford Track ${placeSearchText('NZ', ['SI'])}`)).toBe(true);
    expect(matchesSearch('usa', placeSearchText('US', []))).toBe(true);
    expect(matchesSearch('south australia', placeSearchText('AU', ['SA']))).toBe(true);
    expect(placeSearchText(null, null)).toBe('');
  });
});
