import { Vec, RayHit, Segment, ThrowOptions, ThrowResult } from './types';
import {
  add,
  sub,
  scale,
  normalize,
  distance,
  length,
  reflect,
  raycast,
  EPS,
} from './geom';

/** Extend the pointer direction to the specified charge range.
 * Both the booth and player must use the same degenerate direction. */
export function aimPoint(origin: Vec, aim: Vec, range: number): Vec {
  const dx = aim.x - origin.x;
  const dy = aim.y - origin.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) return { x: origin.x + range, y: origin.y };
  return { x: origin.x + (dx / len) * range, y: origin.y + (dy / len) * range };
}

/** Default throw options. */
export const DEFAULT_THROW: ThrowOptions = {
  minRange: 60,
  maxRange: 1500,
  maxBounces: 3,
  bounceKeep: 1,
  skin: 10,
};

/**
 * Compute the canister throw path from origin toward target, bouncing off walls.
 * Returns the full path, landing point, bounce count, and total path length.
 */
export function computeThrow(
  origin: Vec,
  target: Vec,
  walls: Segment[],
  options: ThrowOptions
): ThrowResult {
  // 1. Direction
  let dir = normalize(sub(target, origin));
  if (length(dir) < EPS) {
    dir = { x: 1, y: 0 };
  }

  // 2. Total distance, clamped to [minRange, maxRange]
  let remaining = distance(origin, target);
  remaining = Math.max(options.minRange, Math.min(options.maxRange, remaining));

  const path = [origin];
  const contacts: RayHit[] = [];
  let pos = origin;
  while (true) {
    const hit = raycast(pos, dir, remaining + options.skin, walls);
    if (!hit || hit.distance > remaining + options.skin + EPS) {
      const end = add(pos, scale(dir, remaining));
      if (!contacts.length || distance(end, pos) >= EPS) path.push(end);
      break;
    }
    const moved = Math.max(0, hit.distance - options.skin);
    pos = add(pos, scale(dir, moved));
    path.push(pos);
    contacts.push(hit);
    if (contacts.length >= options.maxBounces) break;
    remaining = (remaining - moved) * options.bounceKeep;
    dir = reflect(dir, hit.normal);
  }
  return { target: { ...target }, path, contacts, bounces: contacts.length, landing: path[path.length - 1], length: pathLength(path) };
}

/** Compute the total length of a path. */
function pathLength(path: Vec[]): number {
  let total = 0;
  for (let i = 1; i < path.length; i++) {
    total += distance(path[i - 1], path[i]);
  }
  return total;
}
