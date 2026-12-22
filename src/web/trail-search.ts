/**
 * The landing page's text search: does a trail match what the reader typed?
 *
 * Forgiving about the things a reader should not have to get right: macrons
 * and accents ("Pouakai" finds Pouākai), dashes and apostrophes ("rees
 * cascade", "arthurs pass"), "Mt" for "Mount", word order, and the short codes
 * people use for places ("nz", "wa"). Every word typed must match somewhere,
 * so more words narrow the list. A word of one or two letters matches only the
 * start of a word: as a substring, "wa" is in every "walk" and "nt" in every
 * "mountain".
 */

import { countryName, stateName } from '@lib/trail-regions';

/** Other names readers use for a country, beside its code and full name. */
const COUNTRY_ALIASES: Record<string, string> = {
  US: 'usa america',
  GB: 'uk britain',
  NZ: 'aotearoa',
};

/** Lower case, accents and `'` / `&` dropped, any other punctuation a space. */
export function foldText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/['’‘ʻ&]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** The searchable words for a trail's country and states: codes and names. */
export function placeSearchText(
  country: string | null | undefined,
  states: readonly string[] | null | undefined
): string {
  const parts = country ? [country, countryName(country), COUNTRY_ALIASES[country.toUpperCase()] ?? ''] : [];
  for (const state of states ?? []) parts.push(state, stateName(country, state) ?? '');
  return parts.join(' ');
}

/** True when every word of `query` is found in `text`. An empty query matches. */
export function matchesSearch(query: string, text: string): boolean {
  const words = foldText(query).split(' ').filter(Boolean);
  if (words.length === 0) return true;
  // "Mt Somers" is found by "mount somers", and "Mount Aspiring" by "mt aspiring".
  const hay = ` ${foldText(text).replace(/\b(mt|mount)\b/g, 'mt mount')} `;
  return words.every(word => hay.includes(word.length <= 2 ? ` ${word}` : word));
}
