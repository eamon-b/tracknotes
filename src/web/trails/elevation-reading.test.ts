/**
 * Reading the trail page's elevation profile: by mouse, by finger and by
 * keyboard, with no map on the page (Leaflet is absent here, as it is for a
 * reader whose network blocks its CDN).
 */
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const ROOT = path.resolve(__dirname, '../../..');

/** 0 to 100 km in 1 km steps, 10 m higher at each. */
function makeTrail() {
  const points = Array.from({ length: 101 }, (_, i) => ({ lat: -34 - i / 100, lon: 138, ele: i * 10, dist: i }));
  return {
    config: { id: 'heysen', name: 'Test Trail', region: 'SA' },
    track: { points, totalDistance: 100, totalAscent: 1000, totalDescent: 0 },
    waypoints: [{ name: 'Start', type: 'endpoint', lat: -34, lon: 138, totalDistance: 0 }],
    offTrailWaypoints: [],
    alternates: [],
    sideTrips: [],
  };
}

const canvas = () => document.getElementById('elevation-canvas') as HTMLCanvasElement;
const tooltip = () => document.querySelector<HTMLElement>('.elevation-profile .hover-tooltip')!;
const reading = () => (tooltip().style.display === 'block' ? tooltip().textContent : null);

/** A pointer event over the plot, `km` along the trail. */
function pointer(type: string, pointerType: string, km: number, target: Element = canvas()): void {
  const left = 15; // the label column: the stubbed canvas measures every label as 0 wide
  const width = 400 - left - 20;
  const event = new window.MouseEvent(type, { bubbles: true, clientX: left + (km / 100) * width });
  Object.defineProperty(event, 'pointerType', { value: pointerType });
  target.dispatchEvent(event);
}
const press = (key: string, init: KeyboardEventInit = {}): void => {
  canvas().dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, ...init }));
};

beforeEach(async () => {
  (HTMLCanvasElement.prototype as unknown as { getContext: () => unknown }).getContext = () =>
    new Proxy({}, { get: () => () => ({ width: 0 }) });
  HTMLCanvasElement.prototype.getBoundingClientRect = () =>
    ({ left: 0, top: 0, width: 400, height: 200, right: 400, bottom: 200 }) as DOMRect;
  window.requestAnimationFrame = (cb: FrameRequestCallback) => {
    cb(0);
    return 0;
  };
  window.localStorage.clear();
  const html = fs.readFileSync(path.join(ROOT, 'src/web/my-trail.html'), 'utf8');
  document.documentElement.innerHTML = html.replace(/<!DOCTYPE html>/i, '').replace(/<\/?html[^>]*>/gi, '');
  vi.resetModules();
  const { initTrailViewer } = await import('./trail-viewer');
  await initTrailViewer('heysen', makeTrail() as never);
});

describe('the elevation profile', () => {
  it('reads out under the mouse, and stops when it leaves', () => {
    pointer('pointermove', 'mouse', 40);
    expect(reading()).toBe('40.0 km, 400m');
    pointer('pointerleave', 'mouse', 40);
    expect(reading()).toBeNull();
  });

  it('keeps the reading after a finger lifts, until another touch elsewhere', () => {
    pointer('pointerdown', 'touch', 20);
    pointer('pointermove', 'touch', 60);
    pointer('pointerleave', 'touch', 60);
    expect(reading()).toBe('60.0 km, 600m');
    pointer('pointerdown', 'touch', 0, document.body);
    expect(reading()).toBeNull();
  });

  it('drops the reading when the touch turns into a page scroll', () => {
    pointer('pointerdown', 'touch', 20);
    pointer('pointercancel', 'touch', 20);
    expect(reading()).toBeNull();
  });

  it('puts the reading left of the line where it would run off the right edge', () => {
    Object.defineProperty(tooltip(), 'offsetWidth', { value: 90 });
    pointer('pointermove', 'mouse', 10);
    const hoverLine = document.querySelector<HTMLElement>('.elevation-profile .hover-line')!;
    expect(parseFloat(tooltip().style.left)).toBeGreaterThan(parseFloat(hoverLine.style.left));
    pointer('pointermove', 'mouse', 99);
    expect(parseFloat(tooltip().style.left) + 90).toBeLessThan(parseFloat(hoverLine.style.left));
  });

  it('is a slider along the trail for the keyboard and a screen reader', () => {
    expect(canvas().getAttribute('role')).toBe('slider');
    expect(canvas().tabIndex).toBe(0);
    expect(canvas().getAttribute('aria-valuetext')).toBe('0.0 km, 0 m elevation');

    press('PageUp');
    press('ArrowRight');
    expect(canvas().getAttribute('aria-valuetext')).toBe('11.0 km, 110 m elevation');
    expect(reading()).toBe('11.0 km, 110m');
    press('End');
    press('ArrowRight');
    expect(canvas().getAttribute('aria-valuenow')).toBe('100.000');
    press('Home');
    expect(canvas().getAttribute('aria-valuenow')).toBe('0.000');
    // Alt+Left is the browser's Back.
    press('ArrowRight', { altKey: true });
    expect(canvas().getAttribute('aria-valuenow')).toBe('0.000');
  });

  it('starts again from km 0 when the direction is reversed', () => {
    press('PageUp');
    document.getElementById('reverse-direction-btn')!.click();
    expect(reading()).toBeNull();
    expect(canvas().getAttribute('aria-valuetext')).toBe('0.0 km, 1000 m elevation');
  });
});
