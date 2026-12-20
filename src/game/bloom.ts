import { smooth, TIMING, type Puff } from './state';
import type { Coverage } from '../core/types';

/** Pick real contact points spread across each cluster, including isolated hits. */
export function contacts(coverage: Coverage) {
  const hits = coverage.lines.filter(l => l.state === 'cloud').map(l => l.end);
  const selected = hits.slice(0, 1);
  while (selected.length < 8) {
    let best = 12;
    let next;
    for (const p of hits) {
      const d = Math.min(...selected.map(q => Math.hypot(p.x - q.x, p.y - q.y)));
      if (d > best) { next = p; best = d; }
    }
    if (!next) break;
    selected.push(next);
  }
  return selected;
}

// Keep the full shield through the last verdict. The ring stays on the
// floor afterwards so players can still read where the beams stopped.
export function smokeScale(age: number) {
  return smooth((TIMING.reveal - age) / 0.42);
}

export function billow(p: Puff, i: number, radius: number, age: number, clock: number) {
  const curl = i >= 21 || (i >= 3 && i % 2 === 0);
  const t = Math.max(0, Math.min(1, (age - p.delay) / (curl ? 0.38 : 0.25)));
  const grow = (1 - (1 - t) ** 3) * smokeScale(age);
  const wave = Math.sin(clock * 1.9 + p.phase);
  const r = p.r * grow * (0.978 + 0.022 * wave);
  const roll = curl ? 0.22 * wave + 0.35 * t : 0;
  const x = (p.dx * Math.cos(roll) - p.dy * Math.sin(roll)) * grow;
  const y = (p.dy * Math.cos(roll) + p.dx * Math.sin(roll)) * grow;
  const lift = i >= 21 ? 0.86+0.13*wave : i === 0 ? 0.87 : i < 3 ? 0.61 : curl ? 0.49 + 0.15 * wave : 0.25;
  const h = radius * grow * (lift + 0.12 * Math.sin(Math.PI * t) + 0.036 * wave);
  return { x, y, r, h, curl };
}
