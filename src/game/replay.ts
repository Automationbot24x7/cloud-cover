import { createDemo } from './demo';
import { initialLiveView, type LiveView } from './live';
import { TIMING } from './state';
import { makeFlight } from '../core/flight';
import { resolveRound } from '../core/resolution';
import { computeThrow } from '../core/throw';
import type { Shot } from '../core/competition';
export { selectShot, type Shot } from '../core/competition';
import { LEVELS, THROW, wallsOf } from './levels';
import { dayKey } from './run';
import { SHOT_KEY } from './store';

export interface DailyShot extends Shot { day: string; tag: string }

/** Never trust a stored path or outcomes. Reconstruct from the original
 * floating point input and throw clock with the real wall and scoring rules. */
export function reconstruct(s: Shot) {
  const level = LEVELS.find(l => l.id === s.levelId);
  if (!level || !Number.isFinite(s.target?.x) || !Number.isFinite(s.target?.y) ||
      !Number.isFinite(s.timeLeft) || s.timeLeft < 0 || s.timeLeft > level.seconds ||
      typeof s.pro !== 'boolean' || !Number.isInteger(s.index) || s.index < 0) return null;
  const walls = wallsOf(level);
  const thrown = computeThrow(level.thrower, s.target, walls, THROW);
  const round = resolveRound(level, walls, thrown, s.timeLeft, s.pro);
  if (!round.result.bounces || round.result.grade !== 3 || round.result.points !== s.points ||
      thrown.bounces !== s.banks) return null;
  return { level, round, flight: makeFlight(thrown) };
}

export function loadShot(day = dayKey()): DailyShot | null {
  try {
    const raw = localStorage.getItem(SHOT_KEY);
    if (!raw) return null;
    const s: DailyShot = JSON.parse(raw);
    if (s.day !== day || !/^[A-Z]{3}$/.test(s.tag) || !reconstruct(s)) return null;
    return s;
  } catch { return null; }
}

export function saveShot(shot: Shot, tag: string, day = dayKey()): boolean {
  try {
    const raw = localStorage.getItem(SHOT_KEY);
    const stored: DailyShot | null = raw ? JSON.parse(raw) : null;
    const other = stored?.day === day && /^[A-Z]{3}$/.test(stored.tag) && reconstruct(stored) ? stored : null;
    if (!/^[A-Z]{3}$/.test(tag) || !reconstruct(shot) || (other && (other.points > shot.points ||
        (other.points === shot.points && other.banks >= shot.banks)))) return false;
    localStorage.setItem(SHOT_KEY, JSON.stringify({ ...shot, day, tag }));
    return true;
  } catch { return false; }
}

/** A house example uses exactly the same controls as the player title. */
function house() {
  const demo = createDemo();
  demo.start();
  for (let i=0; i<360 && !demo.state.resolution; i++) demo.step(1/60);
  return { level: demo.state.level, round: demo.state.resolution!, flight: demo.state.flight! };
}

/** Slow the whole shot uniformly for the queue. No added time on the player clock. */
export function replayLoop(shot: DailyShot | null) {
  const saved = shot && reconstruct(shot);
  const { level, flight, round } = saved || house();
  const start: LiveView = { ...initialLiveView(), status: 'flying', flight, levelId: level.id,
    roundIndex: saved ? shot!.index : 0, roundTotal: round.result.pro ? shot!.index + 1 : 0 };
  const duration = flight.duration + TIMING.reveal;
  const speed = 0.62, lead = 0.45;
  return {
    // Open a newly connected display on a real crossing, exercising
    // smoke, contacts and the tally before anyone takes a turn.
    crossingAt: (lead + flight.duration + TIMING.runStart + 0.55) / speed,
    tag: saved ? shot!.tag : null,
    result: round.result,
    sample(seconds: number): LiveView {
      const t = seconds * speed % (duration + 1.35) - lead;
      // Bring the deck in before each replay. This also exercises the
      // entrance effects on the booth GPU before the first visitor plays.
      if (t < 0) return { ...start, status: 'intro', flight: null, elapsed: (1+t/lead)*TIMING.intro };
      if (t < flight.duration) return { ...start, elapsed: t };
      const landed = { ...start, resolution: round, cloud: round.cloud };
      if (t < duration) return { ...landed, status: 'crossing', elapsed: t - flight.duration };
      return { ...landed, status: 'result', elapsed: t-duration,
        lastResult: { ...round.result, score: round.result.points } };
    },
  };
}
