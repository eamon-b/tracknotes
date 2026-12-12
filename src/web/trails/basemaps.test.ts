import { beforeEach, describe, expect, it } from 'vitest';
import type * as Leaflet from 'leaflet';
import { addBaseLayers, NZ_BASE_LAYER_KEY, NZ_TOPO_50, OPEN_TOPO_MAP } from './basemaps';

/** Just enough Leaflet to see which layers go on the map and which control is added. */
function fakeLeaflet() {
  const added: string[] = [];
  const controls: Record<string, unknown>[] = [];
  const handlers: Record<string, (e: { name: string }) => void> = {};
  const lf = {
    tileLayer: (url: string) => ({
      url,
      addTo: () => {
        added.push(url);
      },
    }),
    control: {
      layers: (bases: Record<string, unknown>) => ({
        addTo: () => {
          controls.push(bases);
        },
      }),
    },
  } as unknown as typeof Leaflet;
  const map = {
    on: (event: string, fn: (e: { name: string }) => void) => {
      handlers[event] = fn;
    },
  } as unknown as Leaflet.Map;
  return { lf, map, added, controls, handlers };
}

describe('addBaseLayers', () => {
  beforeEach(() => localStorage.clear());

  it('draws OpenTopoMap alone, with no control, outside New Zealand', () => {
    const f = fakeLeaflet();
    addBaseLayers(f.lf, f.map, { newZealand: false });
    expect(f.added).toHaveLength(1);
    expect(f.added[0]).toContain('opentopomap.org');
    expect(f.controls).toHaveLength(0);
  });

  it('offers NZ Topo50 in New Zealand, starting on OpenTopoMap', () => {
    const f = fakeLeaflet();
    addBaseLayers(f.lf, f.map, { newZealand: true });
    expect(f.added[0]).toContain('opentopomap.org');
    expect(Object.keys(f.controls[0])).toEqual([OPEN_TOPO_MAP, NZ_TOPO_50]);
    expect((f.controls[0][NZ_TOPO_50] as { url: string }).url).toMatch(
      /^https:\/\/tiles-\{s\}\.data-cdn\.linz\.govt\.nz\/services;key=\w+\/tiles\/v4\/layer=50767\/EPSG:3857\/\{z\}\/\{x\}\/\{y\}\.png$/
    );
  });

  it('remembers the hiker’s pick', () => {
    const f = fakeLeaflet();
    addBaseLayers(f.lf, f.map, { newZealand: true });
    f.handlers.baselayerchange({ name: NZ_TOPO_50 });
    expect(localStorage.getItem(NZ_BASE_LAYER_KEY)).toBe(NZ_TOPO_50);

    const g = fakeLeaflet();
    addBaseLayers(g.lf, g.map, { newZealand: true });
    expect(g.added[0]).toContain('data-cdn.linz.govt.nz');
  });
});
