import type { Vec } from './types';
import { scoreThrow, type RoundResolution, type RoundResult } from './resolution';

export function mastery(results: readonly RoundResult[]) {
  let best: RoundResult | null = null;
  let saved = 0, perfect = 0, chain = 0, cover = 0, speed = 0, banks = 0, extra = 0;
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
    extra += r.points - r.basePoints - r.timeBonus - r.styleBonus;
  }
  return { best, saved, perfect, chain, cover, speed, banks, extra };
}

/** A scoring ceiling, not a prediction of how quickly a route can be found.
 * A tie belongs to the earlier tag. Remaining includes the current throw. */
export function chase(score: number, leader: number | null, remaining: number, hasFinal: boolean, timeShare = 1) {
  const target = leader === null ? null : leader + 1;
  const need = target === null ? 0 : Math.max(0, target - score);
  let ceiling = 0;
  for (let i = 0; i < remaining; i++) {
    ceiling += scoreThrow(1, 2, i === 0 ? timeShare : 1, hasFinal && i === remaining - 1).points;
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
}

/** Highest scoring banked perfect cover. Longer chain breaks a tie,
 * then the first throw stands. Only a committed run can claim it. */
export function selectShot(previous: Shot | null, round: RoundResolution, index: number, timeLeft: number): Shot | null {
  const { grade, bounces, points, levelId, pro } = round.result;
  const target = round.thrown.target;
  if (!target || grade !== 3 || !bounces || (previous && (previous.points > points ||
      (previous.points === points && previous.banks >= bounces)))) return previous;
  return { levelId, target, timeLeft, index, pro, points, banks: bounces };
}
