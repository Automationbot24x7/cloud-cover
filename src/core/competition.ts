import { WINDOW_CAP_MS, modeOf } from './hard';
import type { RunMode, Vec } from './types';
import { scoreHardThrow, scoreThrow, type RoundResolution, type RoundResult } from './resolution';

/** Return the run totals. Cover, speed, banks, window and extra always sum to the score. */
export function mastery(results: readonly RoundResult[]) {
  let best: RoundResult | null = null;
  let saved = 0, perfect = 0, chain = 0, cover = 0, speed = 0, banks = 0, window = 0, extra = 0;
  for (const r of results) {
    if (!best || r.points > best.points) best = r;
    saved += r.saved;
    if (r.grade === 3) {
      perfect++;
      chain = Math.max(chain, r.bounces);
    }
    cover += r.basePoints;
    speed += r.timeBonus;
    banks += r.styleBonus;
    // Hard only. Counted once here, so the final extra holds the multiplier alone.
    const bonus = r.windowBonus ?? 0;
    window += bonus;
    extra += r.points - r.basePoints - r.timeBonus - r.styleBonus - bonus;
  }
  return { best, saved, perfect, chain, cover, speed, banks, window, extra };
}

/** A scoring ceiling, not a prediction of how quickly a route can be found.
 * A tie belongs to the earlier tag. Remaining includes the current throw. */
export function chase(
  score: number, leader: number | null, remaining: number, hasFinal: boolean, timeShare = 1, mode: RunMode = 'normal',
) {
  const target = leader === null ? null : leader + 1;
  const need = target === null ? 0 : Math.max(0, target - score);
  let ceiling = 0;
  for (let i = 0; i < remaining; i++) {
    const share = i === 0 ? timeShare : 1;
    const final = hasFinal && i === remaining - 1;
    ceiling += (mode === 'hard' ? scoreHardThrow(1, share, WINDOW_CAP_MS, final) : scoreThrow(1, 2, share, final)).points;
  }
  return { target, need, ceiling, outOfReach: need > ceiling };
}

export function nextTarget(score: number, par = 0) {
  return Math.max(score+1, par);
}

export function chainName(count: number) {
  return ['', 'BANK SHOT', 'DOUBLE BANK', 'TRIPLE BANK'][count] ?? count + ' BANKS';
}

export interface Shot {
  levelId: string;
  target: Vec;
  timeLeft: number;
  index: number;
  pro: boolean;
  points: number;
  banks: number;
  /** Set on Hard shots only. A missing mode is Normal. */
  mode?: RunMode;
  /** Hard only. Whole ms of the release window, never capped. */
  windowMs?: number;
}

/** Return true when a shot takes the day from the holder. More points win, then in Hard the wider
 * uncapped window, then more banks. An equal shot never replaces the first. A holder from the
 * other mode is no rival. */
export function outranks(shot: Shot, holder: Shot | null): boolean {
  if (!holder || modeOf(holder) !== modeOf(shot)) return true;
  if (shot.points !== holder.points) return shot.points > holder.points;
  if (modeOf(shot) === 'hard') {
    const wider = (shot.windowMs ?? 0) - (holder.windowMs ?? 0);
    if (wider !== 0) return wider > 0;
  }
  return shot.banks > holder.banks;
}

/** Highest scoring banked perfect cover. Longer chain breaks a tie,
 * then the first throw stands. Only a committed run can claim it.
 * A Hard shot also needs a manual throw and ranks its window before its chain. */
export function selectShot(previous: Shot | null, round: RoundResolution, index: number, timeLeft: number): Shot | null {
  const { grade, bounces, points, levelId, pro } = round.result;
  const target = round.thrown.target;
  const mode = modeOf(round.result);
  const holder = previous && modeOf(previous) === mode ? previous : null;
  if (!target || grade !== 3 || !bounces || (mode === 'hard' && !(timeLeft > 0))) return holder;
  const shot: Shot = mode === 'hard'
    ? { levelId, target, timeLeft, index, pro, points, banks: bounces, mode, windowMs: round.result.windowMs ?? 0 }
    : { levelId, target, timeLeft, index, pro, points, banks: bounces };
  return outranks(shot, holder) ? shot : holder;
}
