/**
 * The trail page's waypoint marker popups, through a Leaflet stub that keeps
 * what each marker binds: they name a waypoint's type in words, as the
 * datasheet and the planner do, not by its slug, and their links reach the
 * datasheet's row whatever the page is showing.
 */
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const ROOT = path.resolve(__dirname, '../../..');

interface StubMarker {
  title: string;
  popup: (() => string) | string | null;
}

let markers: StubMarker[] = [];
/** The free-standing popups (`L.popup`) and the marker popups opened, as text, in order. */
let opened: string[] = [];

function installLeafletStub(): void {
  const layer = (): object => {
    const obj: object = new Proxy({}, { get: () => () => obj });
    return obj;
  };
  const mapObj: object = new Proxy(
    {},
    {
      get: (_target, key) => {
        if (key === 'getContainer') return () => document.getElementById('trail-map');
        if (key === 'getZoom') return () => 8;
        return () => mapObj;
      },
    }
  );
  const L = {
    map: () => mapObj,
    tileLayer: layer,
    control: { scale: layer, layers: layer },
    // `new (L.Control.extend({...}))(…)`: a constructor that returns a layer.
    Control: {
      extend: () =>
        function ExpandControl() {
          return layer();
        },
    },
    layerGroup: layer,
    polyline: layer,
    circleMarker: layer,
    latLngBounds: layer,
    divIcon: (opts: object) => opts,
    popup: () => {
      let content = '';
      const popup = {
        setLatLng: () => popup,
        setContent: (html: string) => {
          content = html;
          return popup;
        },
        openOn: () => opened.push(plainText(content)),
      };
      return popup;
    },
    marker: (_latLng: [number, number], opts: { title?: string }) => {
      const marker: StubMarker = { title: opts?.title ?? '', popup: null };
      markers.push(marker);
      const handle: object = new Proxy(
        {},
        {
          get: (_target, key) => {
            if (key === 'bindPopup')
              return (content: StubMarker['popup']) => {
                marker.popup = content;
                return handle;
              };
            // Never drawn, as for a marker that is not on a map.
            if (key === 'getElement') return () => undefined;
            if (key === 'openPopup') return () => opened.push(popupText(marker));
            return () => handle;
          },
        }
      );
      return handle;
    },
  };
  (globalThis as unknown as { L: unknown }).L = L;
}

function wp(name: string, type: string, totalDistance: number) {
  return {
    name,
    type,
    lat: -34 - totalDistance / 1000,
    lon: 138,
    elevation: 100,
    distance: 1,
    totalDistance,
    ascent: 0,
    descent: 0,
    totalAscent: 0,
    totalDescent: 0,
  };
}

function makeTrail() {
  return {
    config: { id: 'cape_to_cape', name: 'Test Trail', region: 'WA' },
    track: {
      points: [
        { lat: -34, lon: 138, ele: 100, dist: 0 },
        { lat: -34.1, lon: 138.1, ele: 200, dist: 70 },
      ],
      totalDistance: 70,
      totalAscent: 100,
      totalDescent: 100,
    },
    waypoints: [wp('Creek Crossing', 'water', 5), wp('Turn-off to Hut', 'hut-access', 20)],
    offTrailWaypoints: [{ name: 'Farm Tank', type: 'water-tank', lat: -34.05, lon: 138.05, distanceFromTrail: 1500 }],
    alternates: [],
    sideTrips: [
      {
        name: 'Hut Spur',
        type: 'side-trip',
        distance: 4,
        startDistance: 20,
        waypoints: [{ ...wp('Ridge Hut <old>', 'hut', 24), distance: 4 }],
      },
    ],
  };
}

const popupText = (marker: StubMarker | undefined): string => {
  const content = marker?.popup;
  return plainText(typeof content === 'function' ? content() : (content ?? ''));
};

const plainText = (html: string): string => {
  const div = document.createElement('div');
  div.innerHTML = html;
  return (div.textContent ?? '').replace(/\s+/g, ' ').trim();
};

beforeEach(() => {
  markers = [];
  opened = [];
  installLeafletStub();
  (HTMLCanvasElement.prototype as unknown as { getContext: () => unknown }).getContext = () =>
    new Proxy({}, { get: () => () => ({ addColorStop() {}, width: 0 }) });
  window.requestAnimationFrame = (cb: FrameRequestCallback) => {
    cb(0);
    return 0;
  };
  window.localStorage.clear();
  window.HTMLElement.prototype.scrollIntoView = () => {};
});

async function boot(): Promise<void> {
  const html = fs.readFileSync(path.join(ROOT, 'src/web/my-trail.html'), 'utf8');
  document.documentElement.innerHTML = html.replace(/<!DOCTYPE html>/i, '').replace(/<\/?html[^>]*>/gi, '');
  // The page's own script unhides these; nothing in a hidden section takes focus.
  for (const el of document.querySelectorAll<HTMLElement>('[hidden]')) el.hidden = false;
  vi.resetModules();
  const mod = await import('./trail-viewer');
  await mod.initTrailViewer('cape_to_cape', makeTrail() as never);
}

/** Open a marker's popup into the page and press its "Show in table" link. */
function showInTable(name: string): void {
  const marker = markers.find(m => m.popup !== null && popupText(m).startsWith(name))!;
  const popup = document.createElement('div');
  popup.innerHTML = (marker.popup as () => string)();
  document.getElementById('trail-map')!.append(popup);
  popup.querySelector<HTMLElement>('.popup-show-in-table')!.click();
}

describe('trail page marker popups', () => {
  it('name the waypoint type in words, on and off the route', async () => {
    await boot();

    const withPopup = markers.filter(m => m.popup !== null).map(popupText);
    const creek = withPopup.find(text => text.startsWith('Creek Crossing'));
    const turnOff = withPopup.find(text => text.startsWith('Turn-off to Hut'));
    const tank = withPopup.find(text => text.startsWith('Farm Tank'));

    expect(creek).toContain('Water source');
    expect(creek).not.toMatch(/Creek Crossing water\b/);
    expect(turnOff).not.toContain('hut-access');
    expect(tank).not.toContain('water-tank');
  });
});

describe("a marker popup's Show in table", () => {
  it('opens the row, and moves the keyboard to it', async () => {
    await boot();
    showInTable('Turn-off to Hut');
    expect(document.getElementById('waypoint-row-1')!.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement?.id).toBe('waypoint-row-1');
  });

  it('drops a filter that hides the row', async () => {
    await boot();
    document.querySelector<HTMLElement>('#waypoint-filter [data-filter="water"]')!.click();
    expect(document.getElementById('waypoint-row-1')).toBeNull();

    showInTable('Turn-off to Hut');
    expect(document.getElementById('waypoint-row-1')!.getAttribute('aria-expanded')).toBe('true');
    expect(document.querySelector('[data-filter="all"]')!.getAttribute('aria-pressed')).toBe('true');
  });

  it('keeps a filter that shows the row', async () => {
    await boot();
    document.querySelector<HTMLElement>('#waypoint-filter [data-filter="water"]')!.click();
    showInTable('Creek Crossing');
    expect(document.getElementById('waypoint-row-0')!.getAttribute('aria-expanded')).toBe('true');
    expect(document.querySelector('[data-filter="water"]')!.getAttribute('aria-pressed')).toBe('true');
  });

  it('shrinks the full-window map, which would cover the row', async () => {
    await boot();
    const map = document.getElementById('trail-map')!;
    map.classList.add('is-expanded');
    document.body.classList.add('map-expanded');
    showInTable('Creek Crossing');
    expect(map.classList.contains('is-expanded')).toBe(false);
    expect(document.body.classList.contains('map-expanded')).toBe(false);
  });
});

describe("the datasheet's Show on map", () => {
  it('names an off-trail place on the map', async () => {
    await boot();
    document.getElementById('off-trail-row-0')!.click();
    document.querySelector<HTMLElement>('.off-trail-show-on-map')!.click();
    expect(opened).toHaveLength(1);
    expect(opened[0]).toContain('Farm Tank');
  });

  it('names a place on a side trip, which has no marker of its own', async () => {
    await boot();
    document.querySelector<HTMLElement>('tr.variant-expandable')!.click();
    document.querySelector<HTMLElement>('tr.variant-waypoint-row')!.click();
    document.querySelector<HTMLElement>('.variant-wp-show-on-map')!.click();
    expect(opened).toHaveLength(1);
    expect(opened[0]).toContain('Ridge Hut <old>');
    expect(opened[0]).toContain('On Hut Spur');
  });
});

describe('the map for a keyboard or screen reader', () => {
  it('names every waypoint marker, on and off the route', async () => {
    await boot();
    const named = markers.filter(m => m.popup !== null).map(m => m.title);
    expect(named.sort()).toEqual(['Creek Crossing', 'Farm Tank', 'Turn-off to Hut']);
  });

  it('offers a way past the markers, to the elevation profile', async () => {
    await boot();
    const link = document.querySelector<HTMLAnchorElement>('.map-skip-link')!;
    expect(link.nextElementSibling?.id).toBe('trail-map');
    expect(document.querySelector(link.getAttribute('href')!)?.id).toBe('elevation-canvas');
  });
});
