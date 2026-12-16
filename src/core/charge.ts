/** Distance along the route per second outside the two turnarounds. */
export const CHARGE_SPEED = 1150;
export const TAP_SECONDS = 0.25;
export const PRESS_BUFFER = 0.24;
// A capped path may end on a scored wall. Make that exact endpoint
// reachable for several frames, even at 30 Hz.
const HOLD = 0.095 * CHARGE_SPEED;

function brakeDistance(span: number) {
  return Math.min(90, span * 0.25);
}

/** Sample the whole out-and-back cycle. No dropped remainder on slow frames.
 * The first quarter second eases into the usual release windows. Near the
 * far end we brake to rest, then trace the same curve backwards. */
export function chargeAt(seconds: number, min: number, max: number) {
  const span = Math.max(0, max - min);
  const brake = brakeDistance(span);
  const half = span + brake;
  const cycle = half * 2 + HOLD;
  const phase = (Math.max(0, seconds) * CHARGE_SPEED) % cycle;
  const direction: 1 | -1 = phase < half + HOLD ? 1 : -1;
  if (phase >= half && direction === 1) return { power: max, direction };
  const d = direction === 1 ? phase : cycle - phase;
  const start = Math.min(TAP_SECONDS * CHARGE_SPEED, span * 0.45);
  let distance = d;
  if (d < start) distance *= 1 - (1 - d / start) ** 2;
  else if (d > span - brake) distance = span - (half - d) ** 2 / (4 * brake);
  return { power: Math.min(max, min + distance), direction };
}

/** Steering can shorten the path by thousands of units at a corner. Map
 * the current power onto the new curve instead of replaying the entire
 * hold against the new cap. Only invoked when the cap actually changes. */
export function retimeCharge(seconds: number, min: number, oldTop: number, top: number): number {
  const { power, direction } = chargeAt(seconds, min, oldTop);
  const span = top - min;
  const brake = brakeDistance(span);
  const half = span + brake;
  let distance = Math.max(0, power - min);
  // On a shortening route, keep the return moving through its acceleration
  // region. Clamping to a new maximum on every move resets its speed to zero.
  if (direction < 0 && top < oldTop && oldTop - power < brake) {
    distance = half - 2 * Math.sqrt(brake * (oldTop - power));
    return (2 * half + HOLD - distance) / CHARGE_SPEED;
  }
  if (power >= top) {
    distance = half;
    // Dragging along a wall can shorten the route every frame. Carry the
    // time already spent at full power so steering cannot restart the pause.
    if (direction === 1 && power === oldTop) {
      const oldSpan = oldTop - min;
      const oldHalf = oldSpan + brakeDistance(oldSpan);
      const phase = (seconds * CHARGE_SPEED) % (2 * oldHalf + HOLD);
      distance += Math.max(0, phase - oldHalf);
    }
  } else if (distance > span - brake) {
    distance = half - 2 * Math.sqrt(brake * (top - power));
  } else if (distance < Math.min(TAP_SECONDS * CHARGE_SPEED, span * 0.45)) {
    // Invert only the short cubic launch region.
    let lo = 0, hi = Math.min(TAP_SECONDS, span * 0.45 / CHARGE_SPEED);
    for (let i = 0; i < 24; i++) {
      const mid = (lo + hi) / 2;
      if (chargeAt(mid, min, top).power < power) lo = mid;
      else hi = mid;
    }
    distance = hi * CHARGE_SPEED;
  }
  return (direction === 1 ? distance : 2 * half + HOLD - distance) / CHARGE_SPEED;
}
