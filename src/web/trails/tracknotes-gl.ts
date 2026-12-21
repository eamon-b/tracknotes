/**
 * MapLibre GL and its Leaflet layer, loaded on demand by `basemaps.ts` the
 * first time the Tracknotes basemap is shown, so no page pays for the GL
 * library until a map draws it (and the landing page never does).
 *
 * The layer plugin's `leaflet` import is the page's global `L` (the
 * `leaflet-global` plugin in vite.config.ts), so this module must only be
 * imported once Leaflet has loaded.
 *
 * MapLibre 6 loads its worker from a real URL, by default a file next to its
 * own module, which a bundled chunk does not have. `?worker&url` makes Vite
 * emit one, as a self-contained script in the site's `build.target`, so it also
 * runs as the classic worker MapLibre retries with where a browser has no
 * module workers (Firefox before 114).
 */

import 'maplibre-gl/dist/maplibre-gl.css';
import { maplibreGL } from '@maplibre/maplibre-gl-leaflet';
import { setWorkerUrl } from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';

setWorkerUrl(workerUrl);

export { maplibreGL };
