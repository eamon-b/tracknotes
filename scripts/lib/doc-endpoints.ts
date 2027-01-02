/**
 * Where DOC's open data and API live. Imports nothing, so a script run by Node
 * alone (`scripts/check-closures.ts`) can share it with the trail build.
 */

export const DOC_API_BASE = 'https://api.doc.govt.nz';

export const DOC_SERVICES = 'https://services1.arcgis.com/3JjYDyG3oajxU6HO/arcgis/rest/services';

export const DOC_LAYERS = {
  tracks: 'DOC_Tracks_Open_Data',
  huts: 'DOC_Huts_Open_Data',
  campsites: 'DOC_Campsites_Open_Data',
} as const;

export type DocLayer = keyof typeof DOC_LAYERS;
