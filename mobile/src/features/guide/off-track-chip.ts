/**
 * What the distance strip says about the off-track sections (`@lib/off-track`)
 * around the hiker's fix: the one they are in, or else the next one ahead.
 *
 * Pure, so the wording is tested without a component. It names the ground and
 * the distance, as the "Next water" chip does, and leaves what to do about it
 * to the hiker: no look-ahead cut-off, no advice.
 */

import { offTrackAhead, offTrackKindLabel, readOffTrackSections } from '@lib/off-track';

export interface OffTrackChipText {
  /** Short label before the value ("Off-track", "Next off-track"). */
  label: string;
  /** "Glacier · 1.2 km left", "Rock-hopping in 3.4 km". */
  value: string;
  /** The alert shown on a tap: the kind, where it runs, the data's note and source. */
  detailTitle: string;
  detailMessage: string;
}

/**
 * The chip for a fix at `currentKm` (the guide trail's active-direction km,
 * the same km as `sections`), or null when there is no section here or ahead.
 */
export function offTrackChipText(
  sections: unknown,
  currentKm: number,
  formatKm: (km: number) => string,
): OffTrackChipText | null {
  const position = offTrackAhead(readOffTrackSections(sections), currentKm);
  if (!position) return null;
  const { section } = position;
  const kind = offTrackKindLabel(section.kind);
  const lengthKm = section.endKm - section.startKm;
  const detailMessage = [
    `km ${section.startKm.toFixed(1)}–${section.endKm.toFixed(1)} (${formatKm(lengthKm)})`,
    section.note,
    section.source ? `Source: ${section.source}` : undefined,
  ]
    .filter((line): line is string => typeof line === 'string' && line.length > 0)
    .join('\n\n');
  if (position.state === 'inside') {
    return {
      label: 'Off-track',
      value: `${kind} · ${formatKm(position.remainingKm)} left`,
      detailTitle: `Off-track: ${kind}`,
      detailMessage,
    };
  }
  return {
    label: 'Next off-track',
    value: `${kind} in ${formatKm(position.distanceKm)}`,
    detailTitle: `Off-track ahead: ${kind}`,
    detailMessage,
  };
}
