import type { Vec } from '../core/types';
import { WORLD } from './levels';

/** In stage coordinates, since a finger can be anywhere after a bank. */
export function readoutPosition(m: Vec, radius: number, touch: Vec | null) {
  const w = 132, h = 86, gap = radius + 16;
  const candidates = [
    { x: m.x + gap, y: m.y - h / 2 },
    { x: m.x - gap - w, y: m.y - h / 2 },
    { x: m.x - w / 2, y: m.y - gap - h },
    { x: m.x - w / 2, y: m.y + gap },
  ];
  let best = candidates[0];
  let cost = Infinity;
  for (const p of candidates) {
    const x = Math.max(12, Math.min(p.x, WORLD.w - w - 12));
    const y = Math.max(122, Math.min(p.y, WORLD.h - h - 70));
    const finger = touch ? Math.hypot(
      Math.max(0, Math.abs(touch.x - x - w / 2) - w / 2),
      Math.max(0, Math.abs(touch.y - y - h / 2) - h / 2),
    ) : Infinity;
    const penalty = Math.hypot(x - p.x, y - p.y) + 3 * Math.max(0, 120 - finger);
    if (penalty < cost) {
      cost = penalty;
      best = { x, y };
    }
  }
  return best;
}
