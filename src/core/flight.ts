import { distance, dot, lerp, normalize, sub } from './geom';
import type { ThrowResult, Vec } from './types';

export const EDGE_SECONDS = 0.15;
// Longer than the largest simulation step (50 ms). Even a slow frame
// must show compression and play the knock before a terminal bloom.
const CONTACT_SECONDS = 0.056;
const MIN_TRAVEL = 0.036;

export interface Impact {
  at: number;
  point: Vec;
  normal: Vec;
  strength: number;
  /** Ends of the illuminated strip, clipped to the struck wall. */
  edge: [Vec, Vec];
}

interface Leg {
  from: Vec;
  to: Vec;
  direction: Vec;
  length: number;
  start: number;
  end: number;
  distanceBefore: number;
  peak: number;
}

export interface Flight {
  legs: Leg[];
  impacts: Impact[];
  duration: number;
}

/** Give even a corner double-tap two distinct contacts. Reserve a short
 * compression after every hit, including a bank with no outgoing leg. */
export function makeFlight(shot: ThrowResult): Flight {
  const legs: Leg[] = [];
  const impacts: Impact[] = [];
  const count = shot.path.length - 1;
  const moving = Math.max(0.24, shot.length / 2490, count * MIN_TRAVEL);
  const extra = moving - count * MIN_TRAVEL;
  let time = 0;
  let walked = 0;
  for (let i = 0; i < count; i++) {
    const from = shot.path[i];
    const to = shot.path[i + 1];
    const direction = normalize(sub(to, from));
    const length = distance(from, to);
    const travel = MIN_TRAVEL + extra * (shot.length ? length / shot.length : 1 / count);
    const end = time + travel;
    const peak = Math.min(105, travel * travel * 1640, length * 0.24) * 0.88 ** i;
    legs.push({ from, to, direction, length, start: time, end, peak, distanceBefore: walked });
    time = end;
    walked += length;
    const hit = shot.contacts[i];
    if (!hit) continue;
    const { point, wall, normal } = hit;
    const clip = (p: Vec) => lerp(point, p, Math.min(1, 49 / (distance(p, point) || 1)));
    impacts.push({
      at: end, point, normal, edge: [clip(wall.a), clip(wall.b)],
      strength: 0.45 + 0.55 * Math.abs(dot(direction, normal)),
    });
    time += CONTACT_SECONDS;
  }
  return { legs, impacts, duration: time };
}

export function flightPose(flight: Flight, seconds: number) {
  const { legs } = flight;
  let i = 0;
  while (i + 1 < legs.length && seconds >= legs[i + 1].start) i++;
  const leg = legs[i];
  const t = Math.max(0, Math.min(1, (seconds - leg.start) / (leg.end - leg.start)));
  const impact = flight.impacts[i];
  const squeeze = impact && seconds >= leg.end
    ? impact.strength * Math.max(0, 1 - (seconds - leg.end) / CONTACT_SECONDS) : 0;
  return {
    point: t === 1 ? leg.to : lerp(leg.from, leg.to, t),
    hop: 4 * leg.peak * t * (1 - t),
    spin: (leg.distanceBefore + t * leg.length) / 115,
    squeeze,
    axis: squeeze ? Math.atan2(impact.normal.y, impact.normal.x) : 0,
  };
}

/** Include each crossed vertex explicitly so a short trail never cuts a corner. */
export function flightTrail(flight: Flight, now: number) {
  const tail = Math.max(0, now - 0.115);
  const poses: ReturnType<typeof flightPose>[] = [];
  for (const leg of flight.legs) {
    const a = Math.max(tail, leg.start);
    const b = Math.min(now, leg.end);
    if (b <= a || leg.length === 0) continue;
    const n = Math.ceil((b - a) / 0.018);
    if (!poses.length) poses.push(flightPose(flight, a));
    for (let i = 1; i <= n; i++) poses.push(flightPose(flight, a + (b - a) * i / n));
  }
  return poses;
}
