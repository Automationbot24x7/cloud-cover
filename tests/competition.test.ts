import { describe, expect, it } from 'vitest';
import { chase, mastery, nextTarget, outranks, selectShot, type Shot } from '../src/core/competition';
import { resolveRound, scoreHardThrow, scoreThrow, type RoundResolution, type RoundResult } from '../src/core/resolution';
import { aimPoint, computeThrow } from '../src/core/throw';
import { LEVELS, THROW, wallsOf, type Level } from '../src/game/levels';
import { RUN_TIERS, parFor, todaysRun } from '../src/game/run';

/** Return a Hard result with these saved chicks, window and clock share. */
function hard(saved: number, windowMs: number, share: number, pro = false, bounces = 1): RoundResult {
  const ratio = saved / 5;
  return { levelId: 'over-the-top', saved, ratio, grade: saved === 5 ? 3 : 0, pro, bounces, mode: 'hard', windowMs,
    ...scoreHardThrow(ratio, share, windowMs, pro) };
}

/** Return a Normal result in the shape stored before Hard existed. */
function normal(saved: number, bounces: number, share: number, pro = false): RoundResult {
  const ratio = saved / 5;
  return { levelId: 'over-the-top', saved, ratio, grade: saved === 5 ? 3 : 0, pro, bounces,
    ...scoreThrow(ratio, bounces, share, pro) };
}

/** Return the first map of each run tier. */
function tierRun(): Level[] {
  return RUN_TIERS.map(tier => {
    const level = LEVELS.find(item => item.tier === tier);
    if (!level) throw new Error(`No map in tier ${tier}`);
    return level;
  });
}

/** Return a real Off The Wall round held for 950 ms on this bearing. */
function offTheWall(deg: number, mode: 'normal' | 'hard', timeLeft = 5, pro = false): RoundResolution {
  const level = LEVELS.find(item => item.id === 'over-the-top');
  if (!level) throw new Error('Missing Off The Wall');
  const walls = wallsOf(level);
  const rad = deg * Math.PI / 180;
  const aim = { x: level.thrower.x + Math.cos(rad), y: level.thrower.y + Math.sin(rad) };
  const thrown = computeThrow(level.thrower, aimPoint(level.thrower, aim, 1152.5), walls, THROW);
  return mode === 'hard' ? resolveRound(level, walls, thrown, timeLeft, pro, 'hard', THROW)
    : resolveRound(level, walls, thrown, timeLeft, pro);
}

describe('Par', () => {
  it('keeps Normal at 6300 and sets Hard to five safe at half time with a 40 ms window', () => {
    const run = tierRun();
    expect(parFor(run)).toBe(6300);
    expect(parFor(run, 'normal')).toBe(6300);
    expect(parFor(run, 'hard')).toBe(5 * 975 + 1463);
    expect(parFor(run, 'hard')).toBe(6338);
    expect(parFor(run.slice(0, 1), 'hard')).toBe(975);
    expect(parFor(run.slice(0, 5), 'hard')).toBe(4875);
    expect(parFor([], 'hard')).toBe(0);
  });

  it('gives every daily run the same Hard Par whatever maps are drawn', () => {
    for (const day of ['2026-12-26', '2026-12-27', '2027-01-05', '2027-02-28']) {
      expect(parFor(todaysRun(LEVELS, day), 'hard')).toBe(6338);
    }
  });

  it('points a leader at the Par of their own mode', () => {
    expect(nextTarget(6300, parFor(tierRun(), 'hard'))).toBe(6338);
    expect(nextTarget(6338, parFor(tierRun(), 'hard'))).toBe(6339);
    expect(nextTarget(6300, parFor(tierRun()))).toBe(6301);
  });
});

describe('mastery', () => {
  it('sums Hard cover, speed, window and final bonus to the score with no bank points', () => {
    const results = [hard(5, 105, 0.5), hard(5, 35, 0.9), hard(4, 0, 0.7), hard(2, 0, 0.9), hard(5, 79, 0.31, false, 3),
      hard(5, 41, 0.55, true, 2)];
    const stats = mastery(results);
    const total = results.reduce((sum, r) => sum + r.points, 0);
    expect(results.map(r => r.points)).toEqual([1135, 967, 661, 320, 1125, 1472]);
    expect(stats.cover + stats.speed + stats.window + stats.extra).toBe(total);
    expect(stats).toMatchObject({
      cover: 800 + 800 + 640 + 320 + 800 + 800, speed: 15 + 27 + 21 + 0 + 9 + 17,
      window: 320 + 140 + 0 + 0 + 316 + 164, banks: 0, extra: 1472 - 981,
      saved: 26, perfect: 4, chain: 3, best: results[5],
    });
  });

  it('counts the window once in the final extra and keeps the first best on a tie', () => {
    const final = hard(5, 80, 1, true);
    expect(final.points).toBe(1725);
    expect(mastery([final])).toMatchObject({ cover: 800, speed: 30, window: 320, banks: 0, extra: 575 });
    const first = hard(5, 80, 0.5), second = hard(5, 200, 0.5);
    expect(mastery([first, second]).best).toBe(first);
  });

  it('leaves Normal totals as they were and reports no window', () => {
    const results = [normal(5, 2, 0.6), normal(4, 5, 0.6), normal(5, 1, 0.505, true)];
    const stats = mastery(results);
    expect(stats).toMatchObject({ cover: 2240, speed: 341, banks: 300, window: 0, extra: 488, saved: 14, perfect: 2, chain: 2 });
    expect(stats.cover + stats.speed + stats.banks + stats.extra).toBe(results.reduce((sum, r) => sum + r.points, 0));
  });
});

describe('chase', () => {
  it('keeps the Normal ceiling and defaults', () => {
    expect(chase(2000, 2000, 2, true)).toEqual({ target: 2001, need: 1, ceiling: 2875, outOfReach: false });
    expect(chase(2000, 2000, 2, true, 1, 'normal')).toEqual(chase(2000, 2000, 2, true));
    expect(chase(2000, 3724, 1, true, 0.5)).toMatchObject({ ceiling: 1575, outOfReach: true });
    expect(chase(0, null, 6, true).ceiling).toBe(7475);
  });

  it('uses the Hard speed rule, the partial clock and one final rounding', () => {
    expect(chase(0, null, 6, true, 1, 'hard')).toEqual({ target: null, need: 0, ceiling: 7475, outOfReach: false });
    expect(chase(2000, 2000, 2, true, 1, 'hard')).toEqual({ target: 2001, need: 1, ceiling: 2875, outOfReach: false });
    expect(chase(2000, 3702, 1, true, 0.5, 'hard')).toMatchObject({ ceiling: 1703, need: 1703, outOfReach: false });
    expect(chase(2000, 3703, 1, true, 0.5, 'hard')).toMatchObject({ ceiling: 1703, outOfReach: true });
    expect(chase(2000, 3702, 1, true, 0.5)).toMatchObject({ ceiling: 1575, outOfReach: true });
    expect(chase(0, 9000, 2, false, 0.5, 'hard').ceiling).toBe(1135 + 1150);
    expect(chase(0, 9000, 3, true, 0, 'hard').ceiling).toBe(1120 + 1150 + 1725);
    expect(chase(0, 9000, 1, false, -2, 'hard').ceiling).toBe(1120);
  });

  it('leaves a tie with the earlier tag and chases no record without a leader', () => {
    expect(chase(6338, 6338, 0, true, 1, 'hard')).toMatchObject({ target: 6339, need: 1, outOfReach: true });
    expect(chase(6339, 6338, 0, true, 1, 'hard')).toMatchObject({ need: 0, outOfReach: false });
    expect(chase(500, null, 3, true, 1, 'hard')).toMatchObject({ target: null, need: 0, outOfReach: false });
  });
});

describe('Shot of the Day', () => {
  const narrow = offTheWall(300.3, 'hard');
  const wide = offTheWall(304.65, 'hard');

  it('stores the mode, exact target and uncapped window of a Hard throw', () => {
    expect(narrow.result).toMatchObject({ points: 955, windowMs: 35 });
    expect(wide.result).toMatchObject({ points: 1135, windowMs: 105 });
    expect(selectShot(null, wide, 2, 5)).toEqual({
      levelId: 'over-the-top', target: wide.thrown.target, timeLeft: 5, index: 2, pro: false,
      points: 1135, banks: 1, mode: 'hard', windowMs: 105,
    });
  });

  it('needs a manual throw, five safe and a bank in Hard', () => {
    expect(selectShot(null, wide, 0, 0)).toBeNull();
    expect(selectShot(null, offTheWall(304.65, 'hard', 0), 0, 0)).toBeNull();
    expect(selectShot(null, { ...wide, result: { ...wide.result, bounces: 0 } }, 0, 5)).toBeNull();
    expect(selectShot(null, { ...wide, result: { ...wide.result, grade: 2, saved: 4 } }, 0, 5)).toBeNull();
    expect(selectShot(null, { ...wide, thrown: { ...wide.thrown, target: undefined } }, 0, 5)).toBeNull();
    const held = selectShot(null, narrow, 0, 5);
    expect(selectShot(held, offTheWall(304.65, 'hard', 0), 1, 0)).toBe(held);
  });

  it('ranks Hard by points, then the wider uncapped window, then banks, then the first', () => {
    const first = selectShot(null, narrow, 0, 5);
    const better = selectShot(first, wide, 1, 5);
    expect(better).toMatchObject({ index: 1, points: 1135, windowMs: 105 });
    expect(selectShot(better, narrow, 2, 5)).toBe(better);
    const withWindow = (windowMs: number, bounces = 1): RoundResolution =>
      ({ ...wide, result: { ...wide.result, windowMs, bounces } });
    expect(selectShot(better, withWindow(104, 5), 2, 5)).toBe(better);
    expect(selectShot(better, withWindow(106), 2, 5)).toMatchObject({ index: 2, windowMs: 106 });
    expect(selectShot(better, withWindow(105), 2, 5)).toBe(better);
    expect(selectShot(better, withWindow(105, 2), 2, 5)).toMatchObject({ index: 2, banks: 2 });
    expect(selectShot(selectShot(null, withWindow(105, 2), 0, 5), withWindow(105), 1, 5)).toMatchObject({ index: 0, banks: 2 });
  });

  it('ranks the same way across saves', () => {
    const shot = (points: number, windowMs: number, banks: number): Shot =>
      ({ levelId: 'over-the-top', target: { x: 1, y: 2 }, timeLeft: 5, index: 0, pro: false, points, banks, mode: 'hard', windowMs });
    expect(outranks(shot(1135, 80, 1), null)).toBe(true);
    expect(outranks(shot(1136, 80, 1), shot(1135, 300, 5))).toBe(true);
    expect(outranks(shot(1135, 300, 5), shot(1136, 80, 1))).toBe(false);
    expect(outranks(shot(1135, 81, 1), shot(1135, 80, 5))).toBe(true);
    expect(outranks(shot(1135, 80, 5), shot(1135, 81, 1))).toBe(false);
    expect(outranks(shot(1135, 80, 2), shot(1135, 80, 1))).toBe(true);
    expect(outranks(shot(1135, 80, 1), shot(1135, 80, 1))).toBe(false);
    const old = (points: number, banks: number): Shot =>
      ({ levelId: 'over-the-top', target: { x: 1, y: 2 }, timeLeft: 5, index: 0, pro: false, points, banks });
    expect(outranks(old(975, 1), old(975, 1))).toBe(false);
    expect(outranks(old(975, 2), old(975, 1))).toBe(true);
    expect(outranks(old(976, 1), old(975, 2))).toBe(true);
    expect(outranks(old(975, 2), old(976, 1))).toBe(false);
    expect(outranks({ ...old(975, 2), windowMs: 500 }, old(975, 2))).toBe(false);
  });

  it('keeps Normal selection and its stored shape unchanged', () => {
    const round = offTheWall(304.65, 'normal');
    const shot = selectShot(null, round, 3, 5);
    expect(shot).toEqual({ levelId: 'over-the-top', target: round.thrown.target, timeLeft: 5, index: 3, pro: false, points: 975, banks: 1 });
    expect(selectShot(shot, round, 4, 5)).toBe(shot);
    expect(selectShot(shot, { ...round, result: { ...round.result, bounces: 2 } }, 4, 5)).toMatchObject({ index: 4, banks: 2 });
    expect(selectShot(null, offTheWall(304.65, 'normal', 0), 0, 0)).toMatchObject({ points: 875, timeLeft: 0 });
    expect(selectShot(null, { ...round, result: { ...round.result, bounces: 0 } }, 0, 5)).toBeNull();
  });

  it('never carries a candidate from one mode into the other', () => {
    const normalRound = offTheWall(304.65, 'normal');
    const hardShot = selectShot(null, wide, 0, 5);
    const normalShot = selectShot(null, normalRound, 0, 5);
    if (!hardShot || !normalShot) throw new Error('Expected a shot in each mode');
    expect(selectShot(hardShot, normalRound, 1, 5)).toEqual({ ...normalShot, index: 1 });
    expect(selectShot(normalShot, narrow, 1, 5)).toMatchObject({ mode: 'hard', index: 1, points: 955 });
    expect(selectShot(hardShot, { ...normalRound, result: { ...normalRound.result, bounces: 0 } }, 1, 5)).toBeNull();
    expect(selectShot(normalShot, { ...wide, result: { ...wide.result, bounces: 0 } }, 1, 5)).toBeNull();
    expect(outranks(hardShot, normalShot)).toBe(true);
    expect(outranks(normalShot, hardShot)).toBe(true);
  });
});
