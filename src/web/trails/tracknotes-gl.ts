/**
 * MapLibre GL and its Leaflet layer, loaded on demand by `basemaps.ts` the
 * first time the Tracknotes basemap is shown, so no page pays for the GL
 * library until a map draws it (and the landing page never does).
 *
 * The layer plugin's `leaflet` import is the page's global `L` (the
 * `leaflet-global` plugin in vite.config.ts), so this module must only be
 * imported once Leaflet has loaded.
 */

import 'maplibre-gl/dist/maplibre-gl.css';
import { maplibreGL } from '@maplibre/maplibre-gl-leaflet';

export { maplibreGL };
