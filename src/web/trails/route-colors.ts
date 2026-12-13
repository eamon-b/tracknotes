/**
 * The main route's colours on the web map, per site theme. They mirror the
 * phone's `TRACK_PALETTES` (mobile/src/features/map/map-style.ts): a strong
 * red, the most prominent line on the map and never mistaken for a river on
 * the Tracknotes basemap, over a casing that lifts it off busy ground.
 * Alternates stay orange and side trips purple (trail-viewer.ts).
 */

import type { BasemapTheme } from '@lib/basemap-style';

export interface MainRouteColors {
  line: string;
  casing: string;
}

export const MAIN_ROUTE_COLORS: Record<BasemapTheme, MainRouteColors> = {
  light: { line: '#D92B2B', casing: '#FFFFFF' },
  // The red lifted to clear a near-black ground, with a soft white glow.
  dark: { line: '#FF5A4E', casing: 'rgba(255, 255, 255, 0.4)' },
};

export function mainRouteColors(theme: BasemapTheme): MainRouteColors {
  return MAIN_ROUTE_COLORS[theme];
}
