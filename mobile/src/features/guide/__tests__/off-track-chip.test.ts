import { offTrackChipText } from '../off-track-chip';

const km = (n: number) => `${n.toFixed(1)} km`;
const sections = [
  { startKm: 10, endKm: 13.5, kind: 'glacier', note: 'Moraine.', source: 'Desc' },
  { startKm: 20, endKm: 21, kind: 'lava-field' },
];

describe('offTrackChipText', () => {
  it('names the section the fix is in and how much is left', () => {
    const chip = offTrackChipText(sections, 11, km);
    expect(chip).toMatchObject({
      label: 'Off-track',
      value: 'Glacier · 2.5 km left',
      detailTitle: 'Off-track: Glacier',
    });
    expect(chip?.detailMessage).toBe('km 10.0–13.5 (3.5 km)\n\nMoraine.\n\nSource: Desc');
  });

  it('names the next one ahead, however far, with a generic label for an unknown kind', () => {
    expect(offTrackChipText(sections, 2, km)).toMatchObject({
      label: 'Next off-track',
      value: 'Glacier in 8.0 km',
    });
    expect(offTrackChipText(sections, 15, km)).toMatchObject({
      value: 'Off-track in 5.0 km',
      detailMessage: 'km 20.0–21.0 (1.0 km)',
    });
  });

  it('says nothing past the last section or without any', () => {
    expect(offTrackChipText(sections, 21, km)).toBeNull();
    expect(offTrackChipText(undefined, 1, km)).toBeNull();
    expect(offTrackChipText('junk', 1, km)).toBeNull();
  });
});
