import type { SquadPose } from './squad';
import type { Flight } from '../core/flight';

/** Count only contacts already played. Keep the final count through
 * the initial bloom, then give the strip to the crossing. */
export function showBanks(label: HTMLElement, flight: Flight | null, seconds: number): void {
  if (!flight || seconds >= flight.duration + 0.55 || seconds < (flight.impacts[0]?.at ?? Infinity)) {
    label.hidden = true;
    return;
  }
  let count = 0;
  for (const hit of flight.impacts) if (seconds >= hit.at) count++;
  const text = count === 1 ? '1 BANK' : `${count} BANKS`;
  if (label.textContent !== text) label.textContent = text;
  label.hidden = false;
}

/** Both screens count only the events already seen. Leave the label in a
 * fixed slot so the faces stay put when the first runner finishes. */
export function showTally(
  tally: HTMLElement, icons: HTMLCollection, label: HTMLElement, poses: SquadPose[], bounces: number, waiting = false,
): void {
  let safe = 0;
  let done = 0;
  poses.forEach((p, i) => {
    const name = p.spotted ? 'spotted' : p.arrived ? 'safe' : p.last ? 'last' : '';
    if (icons[i].className !== name) icons[i].className = name;
    if (p.arrived) safe++;
    if (p.spotted || p.arrived) done++;
  });
  const text = waiting ? 'SQUAD' : done === 0 ? 'GO!' : `${safe}/${poses.length} SAFE`;
  if (label.textContent !== text) label.textContent = text;
  const all = safe === poses.length;
  const rare = String(all && bounces >= 2);
  const result = done < poses.length ? '' : all ? 'all' : safe === 0 ? 'none' : 'some';
  if (tally.dataset.rare !== rare) tally.dataset.rare = rare;
  if (tally.dataset.result !== result) tally.dataset.result = result;
}
