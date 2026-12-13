import { describe, expect, it } from 'vitest';
import { mainRouteColors } from './route-colors';

describe('mainRouteColors', () => {
  it('matches the phone: red over a white casing in light, lifted red over a soft glow in dark', () => {
    expect(mainRouteColors('light')).toEqual({ line: '#D92B2B', casing: '#FFFFFF' });
    expect(mainRouteColors('dark')).toEqual({ line: '#FF5A4E', casing: 'rgba(255, 255, 255, 0.4)' });
  });

  it('keeps the main route apart from the alternates’ orange and side trips’ purple', () => {
    for (const theme of ['light', 'dark'] as const) {
      expect(['#ff9800', '#9c27b0']).not.toContain(mainRouteColors(theme).line.toLowerCase());
    }
  });
});
