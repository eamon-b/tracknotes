/** What a hiker can call a saved route, and the words for it. */

import type { Route, RouteCategory } from '../../db/routes-repo';

export const ROUTE_CATEGORIES: readonly { category: RouteCategory; label: string }[] = [
  { category: 'day', label: 'Day' },
  { category: 'alternate', label: 'Alternate' },
  { category: 'side-trip', label: 'Side trip' },
  { category: 'custom', label: 'Custom' },
];

/** What the save form collects. */
export interface RouteDetails {
  name: string;
  category: RouteCategory;
  /** The hiker's own word, for 'custom'; null otherwise. */
  customCategory: string | null;
}

/** A saved route's type as shown; null for one saved before routes had one. */
export function routeCategoryLabel(
  route: Pick<Route, 'category' | 'customCategory'>,
): string | null {
  if (route.category === 'custom') return route.customCategory ?? 'Custom';
  return ROUTE_CATEGORIES.find((c) => c.category === route.category)?.label ?? null;
}

/** The custom types already used, most recent first, each once. */
export function usedCustomCategories(routes: readonly Route[] | undefined): string[] {
  const used = (routes ?? []).flatMap((r) =>
    r.category === 'custom' && r.customCategory ? [r.customCategory] : [],
  );
  return [...new Set(used)];
}
