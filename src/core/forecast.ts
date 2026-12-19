import type { Coverage, ThrowResult } from './types';

/** Sample this one path for the power display. A full-strength rebound
 * spends one unit of power per unit of path, even after a bank. */
export function coverProfile(route: ThrowResult, baseline: Coverage, radius: number, min: number, columns: number) {
  const beams = baseline.lines.filter(l => l.state === 'open').map(({from, to}) => {
    const dx = to.x - from.x, dy = to.y - from.y;
    return { x: from.x, y: from.y, dx, dy, inv: 1 / (dx*dx + dy*dy || 1) };
  });
  const { path, length } = route;
  const ends = [0];
  for (let i = 1; i < path.length; i++) {
    ends.push(ends[i-1] + Math.hypot(path[i].x-path[i-1].x, path[i].y-path[i-1].y));
  }

  // The live ring and release use the actual throw, never these pixels.
  const cover = new Float64Array(columns);
  let leg = 1;
  for (let i = 0; i < columns; i++) {
    const d = Math.min(min, length) + Math.max(0, length-min) * i / (columns-1);
    while (leg < ends.length-1 && d > ends[leg]) leg++;
    const t = (d - ends[leg-1]) / (ends[leg] - ends[leg-1] || 1);
    const a = path[leg-1], b = path[leg];
    const x = a.x + (b.x-a.x)*t, y = a.y + (b.y-a.y)*t;
    let blocked = 0;
    for (const beam of beams) {
      const u = x - beam.x, v = y - beam.y;
      const k = Math.max(0, Math.min(1, (u*beam.dx + v*beam.dy)*beam.inv));
      const dx = u - k*beam.dx, dy = v - k*beam.dy;
      if (dx*dx + dy*dy <= radius*radius) blocked++;
    }
    cover[i] = beams.length ? blocked/beams.length : 1;
  }
  return cover;
}

/** Review only the power strip the player actually saw. The nearest
 * full-cover pixel can be either side of a miss between two banks.
 * Its meaning flips when the marker is on the return leg. */
export function releaseCue(cover: Float64Array, fraction: number, direction: 1 | -1) {
  const mark = fraction * (cover.length - 1);
  let delta = Infinity;
  for (let i=0; i<cover.length; i++) {
    if (cover[i] === 1 && Math.abs(i-mark) < Math.abs(delta)) delta = i-mark;
  }
  if (!Number.isFinite(delta)) return 'TRY A NEW ANGLE';
  if (Math.abs(delta) <= 1) return 'CENTER ON GREEN';
  return delta*direction > 0 ? 'HOLD LONGER' : 'RELEASE SOONER';
}
