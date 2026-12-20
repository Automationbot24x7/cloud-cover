import { chargeAt, CHARGE_SPEED, TAP_SECONDS } from '../core/charge';
import { EPS, segmentCircleEntry } from '../core/geom';
import { resolveRound } from '../core/resolution';
import { computeThrow } from '../core/throw';
import type { Segment, ThrowResult, Vec } from '../core/types';
import { computeCoverage, crossingSamples } from '../core/vision';
import { THROW, wallsOf, type Level } from './levels';

export { crossingSamples, CHECK_SAMPLES } from '../core/vision';

export interface Window {
  deg: number;
  /** Inclusive power bounds in world units. */
  power: [number, number];
  banks: number;
  /** Indices in wallsOf(level), in contact order. */
  contacts: number[];
}

export interface PlayableWindow extends Window {
  /** Seconds since the press, on the first outward pass. */
  time: [number, number];
  /** Unwrapped same-contact angle bounds at the middle release power. */
  angle: [number, number];
  /** Null means an invalid release; aim errors assume the perturbed aim from press. */
  errors: { error: string; ratio: number | null }[];
}

export interface LevelReport {
  id: string;
  /** Best cover (0..1) reachable with 0, 1 and 2+ bounces. */
  bestDirect: number;
  bestOneBank: number;
  bestMultiBank: number;
  best: number;
  /** Best cover from a cloud landing within `cloudRadius + 90` of any watcher: the "smoke on the turret" shortcut. */
  bestNearWatcher: number;
  /** Best cover from every other landing spot. */
  bestElsewhere: number;
  /** Widest run of throw power, in world units, that gives a perfect (100%) cover in one aim direction. */
  perfectWindow: number;
  /** Linear-speed distance estimate, not the playable charge-curve time. */
  perfectWindowMs: number;
  /** Original fairness check, including near misses with at least 97% coverage. */
  nearPerfectWindow: number;
  /** Example perfect throw: aim angle in degrees and power. */
  example: { deg: number; power: number; bounces: number } | null;
  widest: Window | null;
  /** Unwrapped angle bounds at the widest distance interval's midpoint power. */
  widestAngle: [number, number] | null;
  playable: PlayableWindow | null;
  routes: Window[];
  /** Longest verified outward interval per ordered contact sequence. */
  playableRoutes: PlayableWindow[];
  /** Route with the greatest measured steering range at its middle release. */
  preferred: PlayableWindow | null;
  dangerousLines: number;
}

type Interval = [number, number];

/** Return the part of a moving point's path inside a circle. */
function circleInterval(a: Vec, d: Vec, center: Vec, radius: number): Interval | null {
  const x = a.x - center.x, y = a.y - center.y;
  const aa = d.x * d.x + d.y * d.y;
  if (aa < EPS * EPS) return x * x + y * y <= radius * radius ? [0, 1] : null;
  const b = x * d.x + y * d.y;
  const disc = b * b - aa * (x * x + y * y - radius * radius);
  if (disc < 0) return null;
  const root = Math.sqrt(disc);
  const lo = Math.max(0, (-b - root) / aa), hi = Math.min(1, (-b + root) / aa);
  return lo <= hi ? [lo, hi] : null;
}

/** Return the intersection of a moving point with a finite sight-line capsule. */
function capsuleInterval(a: Vec, d: Vec, line: Segment, radius: number): Interval | null {
  const sx = line.b.x - line.a.x, sy = line.b.y - line.a.y;
  const len = Math.hypot(sx, sy);
  if (len < EPS) return circleInterval(a, d, line.a, radius);
  const ux = sx / len, uy = sy / len;
  const x = a.x - line.a.x, y = a.y - line.a.y;
  let lo = 0, hi = 1;
  for (const [v, dv, min, max] of [
    [x * ux + y * uy, d.x * ux + d.y * uy, 0, len],
    [-x * uy + y * ux, -d.x * uy + d.y * ux, -radius, radius],
  ]) {
    if (Math.abs(dv) < EPS) {
      if (v < min || v > max) { lo = 1; hi = 0; break; }
    } else {
      const t1 = (min - v) / dv, t2 = (max - v) / dv;
      lo = Math.max(lo, Math.min(t1, t2));
      hi = Math.min(hi, Math.max(t1, t2));
    }
  }
  const parts = [circleInterval(a, d, line.a, radius), circleInterval(a, d, line.b, radius)];
  if (lo <= hi) parts.push([lo, hi]);
  const present = parts.filter((part): part is Interval => part !== null);
  return present.length ? [Math.min(...present.map(p => p[0])), Math.max(...present.map(p => p[1]))] : null;
}

/** Return the actual ordered wall indices for a throw. */
function contactsOf(thrown: ThrowResult, walls: Segment[]): number[] {
  return thrown.contacts.map(hit => walls.indexOf(hit.wall));
}

/** Return a normalized angle. */
function angle(deg: number): number { return (deg % 360 + 360) % 360; }

/** Return a report using the requested grid and continuous intervals between its samples. */
export function analyzeLevel(level: Level, degStep = 0.25, powerStep = 5, refine = true): LevelReport {
  if (!(degStep > 0) || !(powerStep > 0)) throw new Error('Search steps must be positive');
  const walls = wallsOf(level);
  const dangerous = computeCoverage(level.watchers, crossingSamples(level), walls, []).lines
    .filter(line => line.state === 'open').map(line => ({ a: line.from, b: line.to }));
  const near = level.cloudRadius + 90;
  const best = [0, 0, 0];
  let bestNear = 0, bestFar = 0, nearPerfectWindow = 0;
  const candidates = new Set<number>();
  const windows: Window[] = [];
  const routeWindows: Window[] = [];
  const routes = new Map<string, Window>();

  /** Return a throw at an angle and requested power. */
  function throwAt(deg: number, power: number): ThrowResult {
    const rad = deg * Math.PI / 180;
    return computeThrow(level.thrower, { x: level.thrower.x + Math.cos(rad) * power,
      y: level.thrower.y + Math.sin(rad) * power }, walls, THROW);
  }

  /** Return the actual ratio for a landing, without re-casting unchanged wall rays. */
  function ratioAt(p: Vec): number {
    return dangerous.length ? dangerous.filter(line => Math.hypot(line.b.x - line.a.x, line.b.y - line.a.y) >= EPS &&
      segmentCircleEntry(line.a, line.b, p, level.cloudRadius)).length / dangerous.length : 1;
  }

  /** Return the contiguous same-route angle range at a fixed power. */
  function angleRange(deg: number, power: number, contacts: number[], strictTop: boolean): Interval {
    const key = contacts.join(',');
    const step = degStep / (refine ? 10 : 1);
    const viable = (otherDeg: number) => {
      const other = throwAt(otherDeg, power);
      const top = throwAt(otherDeg, THROW.maxRange).length;
      return (strictTop ? power < top - EPS : power <= top + EPS) &&
        contactsOf(other, walls).join(',') === key && ratioAt(other.landing) === 1;
    };
    const bounds: Interval = [deg, deg];
    for (const side of [-1, 1] as const) {
      let inside = deg, outside = inside;
      for (let n = 1; n * step < 360; n++) {
        outside = deg + side * n * step;
        if (!viable(outside)) break;
        inside = outside;
      }
      for (let n = 0; n < 20; n++) {
        const mid = (inside + outside) / 2;
        if (viable(mid)) inside = mid; else outside = mid;
      }
      bounds[side < 0 ? 0 : 1] = inside;
    }
    return bounds;
  }

  /** Return all perfect power intervals and coverage maxima along one fixed path. */
  function scan(deg: number, collect: boolean, coarse: boolean): void {
    deg = angle(deg);
    const preview = throwAt(deg, THROW.maxRange);
    let offset = 0, nearRun = 0, nextPower = THROW.minRange;
    let pending: Interval | null = null;
    /** Save one continuous interval, including its actual midpoint route. */
    function save(interval: Interval, destination: Window[]): void {
      if (interval[1] - interval[0] <= EPS) return;
      const middle = (interval[0] + interval[1]) / 2;
      const shot = throwAt(deg, middle);
      if (ratioAt(shot.landing) !== 1) return;
      const bounds: Interval = [interval[0], interval[1]];
      for (const side of [0, 1] as const) {
        if (ratioAt(throwAt(deg, bounds[side]).landing) === 1) continue;
        let inside = middle, outside = bounds[side];
        for (let n = 0; n < 40; n++) {
          const mid = (inside + outside) / 2;
          if (ratioAt(throwAt(deg, mid).landing) === 1) inside = mid; else outside = mid;
        }
        bounds[side] = inside;
      }
      const window: Window = { deg, power: bounds, banks: shot.bounces, contacts: contactsOf(shot, walls) };
      destination.push(window);
    }
    for (let i = 0; i + 1 < preview.path.length; i++) {
      const a = preview.path[i], end = preview.path[i + 1];
      const d = { x: end.x - a.x, y: end.y - a.y };
      const len = Math.hypot(d.x, d.y);
      if (len < EPS) continue;
      const start = Math.max(0, (THROW.minRange - offset) / len);
      const endT = Math.min(1, (preview.length - offset) / len);
      if (start > endT) { offset += len; continue; }
      const intervals = dangerous.map(line => capsuleInterval(a, d, line, level.cloudRadius));
      const nearIntervals = level.watchers.map(w => circleInterval(a, d, w, near)).filter((v): v is Interval => v !== null);
      const points = [start, endT];
      for (const interval of [...intervals, ...nearIntervals]) {
        if (interval) points.push(Math.max(start, Math.min(endT, interval[0])), Math.max(start, Math.min(endT, interval[1])));
      }
      points.sort((x, y) => x - y);
      /** Update maxima at an interval interior or boundary using the real throw. */
      function consider(t: number): void {
        const slot = Math.min(2, i + (t >= 1 - 1e-12 && i < preview.contacts.length ? 1 : 0));
        const count = intervals.reduce((n, v) => n + (v && t >= v[0] && t <= v[1] ? 1 : 0), 0);
        const estimate = dangerous.length ? count / dangerous.length : 1;
        const isNear = nearIntervals.some(v => t >= v[0] && t <= v[1]);
        if (estimate > best[slot] || (isNear ? estimate > bestNear : estimate > bestFar)) {
          const shot = throwAt(deg, offset + t * len);
          const ratio = ratioAt(shot.landing);
          const actualSlot = Math.min(2, shot.bounces);
          best[actualSlot] = Math.max(best[actualSlot], ratio);
          if (level.watchers.some(w => Math.hypot(w.x - shot.landing.x, w.y - shot.landing.y) <= near + EPS)) bestNear = Math.max(bestNear, ratio);
          else bestFar = Math.max(bestFar, ratio);
        }
      }
      for (let j = 0; j < points.length; j++) {
        if (j === 0 || points[j] - points[j - 1] >= 1e-12) consider(points[j]);
        if (j + 1 < points.length && points[j + 1] - points[j] >= 1e-12) consider((points[j] + points[j + 1]) / 2);
      }
      if (coarse) {
        while (nextPower < offset + start * len - EPS) nextPower += powerStep;
        while (nextPower <= offset + endT * len + EPS) {
          const t = (nextPower - offset) / len;
          const count = intervals.reduce((n, v) => n + (v && t >= v[0] && t <= v[1] ? 1 : 0), 0);
          const ratio = dangerous.length ? count / dangerous.length : 1;
          nearRun = ratio >= 0.97 ? nearRun + powerStep : 0;
          nearPerfectWindow = Math.max(nearPerfectWindow, nearRun);
          if (ratio >= 0.97) candidates.add(angle(deg));
          nextPower += powerStep;
        }
      }
      if (collect) {
        let lo = start, hi = endT;
        for (const interval of intervals) {
          if (!interval) { lo = 1; hi = 0; break; }
          lo = Math.max(lo, interval[0]); hi = Math.min(hi, interval[1]);
        }
        if (lo <= hi) {
          const next: Interval = [offset + lo * len, offset + hi * len];
          save(next, routeWindows);
          if (pending && Math.abs(next[0] - pending[1]) <= 1e-9 &&
            [pending[1], (pending[1] + next[0]) / 2, next[0]].every(power => ratioAt(throwAt(deg, power).landing) === 1)) pending[1] = next[1];
          else { if (pending) save(pending, windows); pending = next; }
        } else if (pending) { save(pending, windows); pending = null; }
      }
      offset += len;
    }
    if (pending) save(pending, windows);
  }

  for (let deg = 0; deg < 360 - EPS; deg += degStep) scan(deg, true, true);
  if (refine) {
    // Cover maxima use the full fine angular grid, including directions with no near-perfect throw.
    for (let deg = 0; deg < 360 - EPS; deg += degStep / 10) {
      const coarse = Math.round(deg / degStep) * degStep;
      if (Math.abs(deg - coarse) < EPS) continue;
      const before = angle(Math.floor((deg + EPS) / degStep) * degStep);
      const after = angle(before + degStep);
      scan(deg, candidates.has(before) || candidates.has(after), false);
    }
  }
  windows.sort((a, b) => (b.power[1] - b.power[0]) - (a.power[1] - a.power[0]));
  routeWindows.sort((a, b) => (b.power[1] - b.power[0]) - (a.power[1] - a.power[0]));
  for (const window of routeWindows) {
    const key = window.contacts.join(',');
    if (!routes.has(key)) routes.set(key, window);
  }
  const widest = windows[0] ?? null;
  const perfectWindow = widest ? widest.power[1] - widest.power[0] : 0;

  /** Return the first outward time at a power, using the game's charge curve. */
  function timeFor(power: number, top: number, limit: number): number {
    let lo = 0, hi = limit;
    for (let i = 0; i < 50; i++) {
      const mid = (lo + hi) / 2;
      if (chargeAt(mid, THROW.minRange, top).power < power) lo = mid;
      else hi = mid;
    }
    return hi;
  }

  /** Return the first outward pass limit, excluding the cap hold and timeout. */
  function outwardEnd(top: number): number {
    const span = Math.max(0, top - THROW.minRange);
    return Math.min(level.seconds, (span + Math.min(90, span * 0.25)) / CHARGE_SPEED);
  }

  /** Return a release, or null when the requested timing is unavailable. */
  function release(deg: number, time: number, top: number, resolve: boolean, outwardOnly = true): { shot: ThrowResult; ratio: number } | null {
    if (time < TAP_SECONDS || time >= level.seconds || (outwardOnly &&
      (time >= outwardEnd(top) || top <= THROW.minRange + EPS))) return null;
    const charge = chargeAt(time, THROW.minRange, top);
    if (outwardOnly && (charge.direction !== 1 || charge.power >= top)) return null;
    const shot = throwAt(deg, charge.power >= top ? THROW.maxRange : charge.power);
    return { shot, ratio: resolve ? resolveRound(level, walls, shot, level.seconds - time, false).coverage.ratio : ratioAt(shot.landing) };
  }

  const timed = [...windows.map(window => ({ window, whole: true })),
    ...routeWindows.map(window => ({ window, whole: false }))].map(({ window, whole }) => {
    const top = Math.max(THROW.minRange, throwAt(window.deg, THROW.maxRange).length);
    const end = outwardEnd(top);
    if (end <= TAP_SECONDS || top <= THROW.minRange + EPS) return null;
    const lowPower = chargeAt(TAP_SECONDS, THROW.minRange, top).power;
    const highPower = chargeAt(end, THROW.minRange, top).power;
    if (window.power[1] < lowPower || window.power[0] > highPower) return null;
    return { window, whole, top, time: [Math.max(TAP_SECONDS, timeFor(window.power[0], top, end)),
      Math.min(end, timeFor(window.power[1], top, end))] as Interval };
  }).filter((v): v is { window: Window; whole: boolean; top: number; time: Interval } => v !== null && v.time[1] > v.time[0]);
  timed.sort((a, b) => (b.time[1] - b.time[0]) - (a.time[1] - a.time[0]));
  let playable: PlayableWindow | null = null;
  let bestTime = 0;
  const playableByRoute = new Map<string, PlayableWindow>();
  for (const item of timed) {
    const { window, top } = item;
    const key = window.contacts.join(',');
    const previousRoute = playableByRoute.get(key);
    const width = item.time[1] - item.time[0];
    if (item.whole ? width <= bestTime : previousRoute && width <= previousRoute.time[1] - previousRoute.time[0]) continue;
    const valid = (t: number) => release(window.deg, t, top, true)?.ratio === 1;
    const pieces: Interval[] = [];
    const count = Math.ceil((item.time[1] - item.time[0]) * 1000);
    let start: number | null = null, previous = item.time[0];
    for (let i = 0; i <= count; i++) {
      const t = item.time[0] + (item.time[1] - item.time[0]) * i / count;
      const ok = valid(t);
      if (ok && start === null) {
        let lo = previous, hi = t;
        for (let n = 0; n < 20; n++) { const mid = (lo + hi) / 2; if (valid(mid)) hi = mid; else lo = mid; }
        start = hi;
      }
      if (!ok && start !== null) {
        let lo = previous, hi = t;
        for (let n = 0; n < 20; n++) { const mid = (lo + hi) / 2; if (valid(mid)) lo = mid; else hi = mid; }
        pieces.push([start, lo]); start = null;
      }
      previous = t;
    }
    if (start !== null) pieces.push([start, item.time[1]]);
    for (const time of pieces) {
      const current = playableByRoute.get(key);
      if (time[1] - time[0] <= bestTime && current && time[1] - time[0] <= current.time[1] - current.time[0]) continue;
      const middle = (time[0] + time[1]) / 2;
      if ([time[0], middle, time[1]].some(t => release(window.deg, t, top, true)?.ratio !== 1)) continue;
      const power = chargeAt(middle, THROW.minRange, top).power;
      const shot = throwAt(window.deg, power);
      const contacts = contactsOf(shot, walls);
      const bounds = angleRange(window.deg, power, contacts, true);
      const errors = [
        ...[-1, 1].map(delta => {
          const deg = window.deg + delta;
          const otherTop = Math.max(THROW.minRange, throwAt(deg, THROW.maxRange).length);
          return { error: `aim ${delta > 0 ? '+' : ''}${delta} deg`, ratio: release(deg, middle, otherTop, true, false)?.ratio ?? null };
        }),
        ...[-150, -100, -50, 50, 100, 150].map(delta => ({ error: `time ${delta > 0 ? '+' : ''}${delta} ms`,
          ratio: release(window.deg, middle + delta / 1000, top, true, false)?.ratio ?? null })),
      ];
      const result: PlayableWindow = { ...window, power: [chargeAt(time[0], THROW.minRange, top).power, chargeAt(time[1], THROW.minRange, top).power],
        banks: shot.bounces, contacts, time, angle: bounds, errors };
      const actualKey = contacts.join(',');
      const actualPrevious = playableByRoute.get(actualKey);
      if (!actualPrevious || time[1] - time[0] > actualPrevious.time[1] - actualPrevious.time[0]) playableByRoute.set(actualKey, result);
      if (time[1] - time[0] > bestTime) { playable = result; bestTime = time[1] - time[0]; }
    }
  }
  const playableRoutes = [...playableByRoute.values()].sort((a, b) =>
    (b.angle[1] - b.angle[0]) - (a.angle[1] - a.angle[0]) ||
    (b.time[1] - b.time[0]) - (a.time[1] - a.time[0]));
  return {
    id: level.id, bestDirect: best[0], bestOneBank: best[1], bestMultiBank: best[2], best: Math.max(...best),
    bestNearWatcher: bestNear, bestElsewhere: bestFar, perfectWindow,
    perfectWindowMs: perfectWindow * 1000 / CHARGE_SPEED, nearPerfectWindow,
    example: widest ? { deg: widest.deg, power: (widest.power[0] + widest.power[1]) / 2, bounces: widest.banks } : null,
    widest, widestAngle: widest ? angleRange(widest.deg, (widest.power[0] + widest.power[1]) / 2, widest.contacts, false) : null,
    playable, routes: [...routes.values()], playableRoutes, preferred: playableRoutes[0] ?? null,
    dangerousLines: dangerous.length,
  };
}
