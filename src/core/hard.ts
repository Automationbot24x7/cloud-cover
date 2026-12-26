import { CHARGE_SPEED, TAP_SECONDS, chargeAt } from './charge';
import { EPS } from './geom';
import { aimPoint, computeThrow } from './throw';
import type { Coverage, RunMode, Segment, ThrowOptions, ThrowResult, Vec } from './types';
import { computeCoverage, crossingSamples } from './vision';

/** Whole milliseconds of release window that earn the full bonus. */
export const WINDOW_CAP_MS = 80;
export const WINDOW_POINTS_PER_MS = 4;
/** Speed points for a Hard throw with the whole clock left. */
export const HARD_SPEED_POINTS = 30;
/** The window assumed on every map by Hard Par. */
export const HARD_PAR_WINDOW_MS = 40;
/** The first hold that can be thrown. Shorter holds are taps. */
export const FIRST_SAMPLE_MS = Math.round(TAP_SECONDS * 1000);
/** Most throws cast for one landing, including the cap cast. */
export const MAX_WINDOW_PROBES = 26;

/** The parts of a map that decide a release window. */
export interface WindowCourse {
  thrower: Vec;
  crossing: Segment;
  watchers: Vec[];
  cloudRadius: number;
  seconds: number;
}

export interface ReleaseWindow {
  /** Whole ms from the first to the last winning sample. Never capped. */
  readonly windowMs: number;
  /** First winning hold in ms on the outward pass. Null when no sample wins. */
  readonly firstMs: number | null;
  readonly lastMs: number | null;
  /** Throws cast for this measurement, including the cap cast. */
  readonly probes: number;
}

interface Cached {
  level: WindowCourse;
  walls: Segment[];
  options: ThrowOptions;
  window: ReleaseWindow;
}

const cache = new WeakMap<ThrowResult, Cached>();

/** Return the run mode of a stored item. A missing mode is Normal. */
export function modeOf(item: { mode?: RunMode }): RunMode {
  return item.mode === 'hard' ? 'hard' : 'normal';
}

/** Return the points for a release window before the final multiplier. */
export function windowBonusFor(windowMs: number): number {
  return windowMs > 0 ? WINDOW_POINTS_PER_MS * Math.min(windowMs, WINDOW_CAP_MS) : 0;
}

/** Return the share of the window bonus earned, 0 to 1, for the result strip. */
export function windowShare(windowMs: number): number {
  return windowMs > 0 ? Math.min(windowMs / WINDOW_CAP_MS, 1) : 0;
}

/** Return the index of a contacted wall, also for an equal wall from another copy of the map. */
function wallIndex(walls: Segment[], wall: Segment): number {
  const index = walls.indexOf(wall);
  if (index >= 0) return index;
  return walls.findIndex(w => w.a.x === wall.a.x && w.a.y === wall.a.y && w.b.x === wall.b.x && w.b.y === wall.b.y);
}

/** Return true when a cast touched exactly these walls in this order, repeats included. */
function sameContacts(walls: Segment[], shot: ThrowResult, route: number[]): boolean {
  return shot.contacts.length === route.length && shot.contacts.every((hit, i) => walls.indexOf(hit.wall) === route[i]);
}

/** Return the whole ms samples of the first outward pass: the power at each, and one past the last. */
function outwardPass(seconds: number, options: ThrowOptions, top: number) {
  const span = top - options.minRange;
  const end = Math.min(seconds, (span + Math.min(90, span * 0.25)) / CHARGE_SPEED);
  /** Return the power shown after this hold, or null in the dwell, the return or past the clock. */
  const powerAt = (ms: number): number | null => {
    if (!(ms / 1000 < end)) return null;
    const { power, direction } = chargeAt(ms / 1000, options.minRange, top);
    return direction === 1 && power < top ? power : null;
  };
  // The power only rises along the pass, so the samples form one run from the first hold.
  let stop = Math.max(FIRST_SAMPLE_MS, Math.ceil(end * 1000));
  while (powerAt(stop) !== null) stop++;
  while (stop > FIRST_SAMPLE_MS && powerAt(stop - 1) === null) stop--;
  return { powerAt, stop };
}

/** Return the window of one landing: the cap cast, then at most two bisections along the final leg. */
function measure(level: WindowCourse, walls: Segment[], thrown: ThrowResult, target: Vec, options: ThrowOptions): ReleaseWindow {
  const origin = level.thrower;
  const route = thrown.contacts.map(hit => wallIndex(walls, hit.wall));
  const cap = computeThrow(origin, aimPoint(origin, target, options.maxRange), walls, options);
  let probes = 1;
  const top = Math.max(options.minRange, cap.length);
  const { powerAt, stop } = outwardPass(level.seconds, options, top);
  if (stop <= FIRST_SAMPLE_MS || route.includes(-1)) return { windowMs: 0, firstMs: null, lastMs: null, probes };

  // The first sample past the thrown power. An equal power stays on the left.
  let below = FIRST_SAMPLE_MS - 1, right = stop;
  while (right - below > 1) {
    const mid = (below + right) >> 1;
    if ((powerAt(mid) ?? top) > thrown.length + EPS) right = mid;
    else below = mid;
  }

  const points = crossingSamples(level);
  /** Return true when this hold repeats the banks and leaves no open line. One cast. */
  const wins = (ms: number): boolean => {
    probes++;
    const shot = computeThrow(origin, aimPoint(origin, target, powerAt(ms) ?? top), walls, options);
    if (!sameContacts(walls, shot, route)) return false;
    return computeCoverage(level.watchers, points, walls, [{ center: shot.landing, radius: level.cloudRadius }]).open === 0;
  };
  /** Return the last winning sample from a winning one towards a limit that is never reached. */
  const edge = (inside: number, outside: number): number => {
    let good = inside, bad = outside;
    while (Math.abs(bad - good) > 1 && probes < MAX_WINDOW_PROBES) {
      const mid = (good + bad) >> 1;
      if (wins(mid)) good = mid;
      else bad = mid;
    }
    return good;
  };

  const left = right - 1;
  const leftWins = left >= FIRST_SAMPLE_MS && wins(left);
  const rightWins = right < stop && wins(right);
  if (!leftWins && !rightWins) return { windowMs: 0, firstMs: null, lastMs: null, probes };
  const firstMs = leftWins ? edge(left, FIRST_SAMPLE_MS - 1) : right;
  const lastMs = rightWins ? edge(right, stop) : left;
  return { windowMs: lastMs - firstMs, firstMs, lastMs, probes };
}

/**
 * Return the release window of a landed throw: how long the same bearing and banks keep every line
 * closed on the first outward pass. Zero for a timeout, an open line or a throw with no stored target.
 * `coverage` is the real one from `resolveRound`. Live play and replay share this one function.
 */
export function releaseWindow(
  level: WindowCourse, walls: Segment[], thrown: ThrowResult, coverage: Coverage, timeLeft: number, options: ThrowOptions,
): ReleaseWindow {
  const target = thrown.target;
  if (!(timeLeft > 0) || coverage.open !== 0 || !target || !Number.isFinite(target.x) || !Number.isFinite(target.y)) {
    return { windowMs: 0, firstMs: null, lastMs: null, probes: 0 };
  }
  const known = cache.get(thrown);
  if (known && known.level === level && known.walls === walls && known.options === options) return known.window;
  const window = Object.freeze(measure(level, walls, thrown, target, options));
  cache.set(thrown, { level, walls, options, window });
  return window;
}
