import { createDemo } from './demo';
import { initialLiveView, type LiveView } from './live';
import { TIMING } from './state';
import { makeFlight } from '../core/flight';
import { modeOf } from '../core/hard';
import { resolveRound } from '../core/resolution';
import { computeThrow } from '../core/throw';
import type { RunMode } from '../core/types';
import { outranks, type Shot } from '../core/competition';
export { selectShot, type Shot } from '../core/competition';
import { LEVELS, THROW, wallsOf } from './levels';
import { dayKey, isProRound, todaysRun } from './run';
import { loadToday, shotKey, type ScoreEntry } from './store';

export interface DailyShot extends Shot { day: string; tag: string }

/** Seconds of Hard standings on the idle board when no Hard shot exists today. */
const STANDINGS_SECONDS = 7;

/** Return true when a value is a stored tag: a real string of three capitals. An array would coerce. */
function isTag(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Z]{3}$/.test(value);
}

/** Return the stored record when it is this day's well-formed, rebuildable shot of this mode, or null. */
function holder(stored: unknown, day: string, mode: RunMode): DailyShot | null {
  if (typeof stored !== 'object' || stored === null || Array.isArray(stored)) return null;
  const s = stored as DailyShot;
  return s.day === day && modeOf(s) === mode && isTag(s.tag) && reconstruct(s) ? s : null;
}

/** Return true when a Hard shot sits on its day's map at its index, with the final flag that index earns. */
function onDay(s: Shot, day: string): boolean {
  const run = todaysRun(LEVELS, day);
  return run[s.index]?.id === s.levelId && s.pro === isProRound(s.index, run.length);
}

/** Never trust a stored path or outcomes. Reconstruct from the original
 * floating point input and throw clock with the real wall and scoring rules.
 * A Hard shot also needs a manual throw, its exact window and, given a day, that day's map. */
export function reconstruct(s: Shot & { day?: string }) {
  const level = LEVELS.find(l => l.id === s.levelId);
  if (!level || !Number.isFinite(s.target?.x) || !Number.isFinite(s.target?.y) ||
      !Number.isFinite(s.timeLeft) || s.timeLeft < 0 || s.timeLeft > level.seconds ||
      typeof s.pro !== 'boolean' || !Number.isInteger(s.index) || s.index < 0) return null;
  const hard = s.mode === 'hard';
  if (s.mode !== undefined && !hard) return null;
  if (hard ? !(s.timeLeft > 0) || !Number.isInteger(s.windowMs) || (s.day !== undefined && !onDay(s, s.day))
    : s.windowMs !== undefined) return null;
  const walls = wallsOf(level);
  const thrown = computeThrow(level.thrower, s.target, walls, THROW);
  const round = hard
    ? resolveRound(level, walls, thrown, s.timeLeft, s.pro, 'hard', THROW)
    : resolveRound(level, walls, thrown, s.timeLeft, s.pro);
  if (!round.result.bounces || round.result.grade !== 3 || round.result.points !== s.points ||
      thrown.bounces !== s.banks || (hard && round.result.windowMs !== s.windowMs)) return null;
  return { level, round, flight: makeFlight(thrown) };
}

/** Return the day's valid shot of a mode, or null. A record from the other mode is never accepted. */
export function loadShot(day = dayKey(), mode: RunMode = 'normal'): DailyShot | null {
  try {
    const raw = localStorage.getItem(shotKey(mode));
    if (!raw) return null;
    const s: unknown = JSON.parse(raw);
    const shot = holder(s, day, mode);
    return shot && shot.mode === (mode === 'hard' ? 'hard' : undefined) ? shot : null;
  } catch { return null; }
}

/** Return true when the shot was stored as the day's best of its own mode.
 * A shot that already names a day is never relabelled to another, even when the map repeats. */
export function saveShot(shot: Shot, tag: string, day = dayKey()): boolean {
  try {
    const own: unknown = (shot as Shot & { day?: unknown }).day;
    if (own !== undefined && own !== day) return false;
    const mode = modeOf(shot);
    const key = shotKey(mode);
    const raw = localStorage.getItem(key);
    const other = holder(raw ? JSON.parse(raw) : null, day, mode);
    if (!isTag(tag) || !reconstruct({ ...shot, day }) || !outranks(shot, other)) return false;
    localStorage.setItem(key, JSON.stringify({ ...shot, day, tag }));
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

/** A replay view that names the rules it was thrown under. */
export type ReplayView = LiveView & { mode: RunMode };

/** Slow the whole shot uniformly for the queue. No added time on the player clock. */
export function replayLoop(shot: DailyShot | null) {
  const saved = shot && reconstruct(shot);
  const { level, flight, round } = saved || house();
  // A house throw is always Normal.
  const mode: RunMode = saved && shot ? modeOf(shot) : 'normal';
  const start: ReplayView = { ...initialLiveView(), mode, status: 'flying', flight, levelId: level.id,
    roundIndex: saved ? shot!.index : 0, roundTotal: round.result.pro ? shot!.index + 1 : 0 };
  const duration = flight.duration + TIMING.reveal;
  const speed = 0.62, lead = 0.45;
  return {
    // Open a newly connected display on a real crossing, exercising
    // smoke, contacts and the tally before anyone takes a turn.
    crossingAt: (lead + flight.duration + TIMING.runStart + 0.55) / speed,
    /** Seconds of one full pass: intro, flight, crossing and result. */
    period: (duration + 1.35) / speed,
    tag: saved ? shot!.tag : null,
    mode,
    result: round.result,
    sample(seconds: number): ReplayView {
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

export type ReplayLoop = ReturnType<typeof replayLoop>;

/** One idle board slot: a full replay, or Hard standings with the best tag when there is no Hard shot. */
export interface StandbySlot {
  mode: RunMode;
  loop: ReplayLoop | null;
  seconds: number;
  best: ScoreEntry | null;
}

/** Return the idle board plan: Normal first, then Hard only when Hard scores exist today. */
export function standby(day = dayKey(), now = Date.now()): StandbySlot[] {
  const normal = replayLoop(loadShot(day));
  const slots: StandbySlot[] = [{ mode: 'normal', loop: normal, seconds: normal.period, best: loadToday(now)[0] ?? null }];
  const hardScores = loadToday(now, 'hard');
  if (hardScores.length === 0) return slots;
  const shot = loadShot(day, 'hard');
  const hard = shot ? replayLoop(shot) : null;
  slots.push({ mode: 'hard', loop: hard, seconds: hard ? hard.period : STANDINGS_SECONDS, best: hardScores[0] });
  return slots;
}

/** Return the slot playing `seconds` into the plan and the seconds into that slot. Slots change only at their ends. */
export function standbyAt(slots: readonly StandbySlot[], seconds: number): { index: number; seconds: number } {
  const cycle = slots.reduce((sum, slot) => sum + slot.seconds, 0);
  if (!(cycle > 0) || !Number.isFinite(seconds)) return { index: 0, seconds: 0 };
  let left = Math.max(0, seconds - Math.floor(seconds / cycle) * cycle);
  let index = 0;
  while (index < slots.length - 1 && left >= slots[index].seconds) left -= slots[index++].seconds;
  // Drop float noise from the subtraction so a whole second reads as one.
  return { index, seconds: Math.round(left * 1e6) / 1e6 };
}
