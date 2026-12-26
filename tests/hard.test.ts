import { describe, expect, it } from 'vitest';
import { chargeAt, CHARGE_SPEED, retimeCharge } from '../src/core/charge';
import {
  FIRST_SAMPLE_MS, MAX_WINDOW_PROBES, WINDOW_CAP_MS, modeOf, releaseWindow, windowBonusFor, windowShare,
} from '../src/core/hard';
import { resolveRound, scoreHardThrow, scoreThrow } from '../src/core/resolution';
import { aimPoint, computeThrow } from '../src/core/throw';
import type { ThrowResult, Vec } from '../src/core/types';
import { computeCoverage, crossingSamples } from '../src/core/vision';
import { LEVELS, THROW, wallsOf, type Level } from '../src/game/levels';

const min = THROW.minRange;

interface Sample { ms: number; power: number; key: string; open: number }

/** Return the map with this id. */
function levelOf(id: string): Level {
  const level = LEVELS.find(item => item.id === id);
  if (!level) throw new Error(`Unknown map ${id}`);
  return level;
}

/** Return an aim point on a bearing in degrees from +x toward +y. */
function bearing(level: Level, deg: number, distance = 320): Vec {
  const rad = deg * Math.PI / 180;
  return { x: level.thrower.x + Math.cos(rad) * distance, y: level.thrower.y + Math.sin(rad) * distance };
}

/** Return one fixed bearing with the game's release rule and a slow 1 ms scan computed once. */
function lane(level: Level, aim: Vec) {
  const walls = wallsOf(level);
  const points = crossingSamples(level);
  const cap = computeThrow(level.thrower, aimPoint(level.thrower, aim, THROW.maxRange), walls, THROW);
  const top = Math.max(min, cap.length);
  const span = top - min;
  const end = Math.min(level.seconds, (span + Math.min(90, span * 0.25)) / CHARGE_SPEED);
  const throwAt = (power: number) => computeThrow(level.thrower, aimPoint(level.thrower, aim, power), walls, THROW);
  const keyOf = (shot: ThrowResult) => shot.contacts.map(hit => walls.indexOf(hit.wall)).join(',');
  let slow: Sample[] | null = null;
  /** Return every outward sample below the cap, one real cast and coverage each. */
  function scan(): Sample[] {
    if (slow) return slow;
    slow = [];
    for (let ms = FIRST_SAMPLE_MS; ms / 1000 < end; ms++) {
      const charge = chargeAt(ms / 1000, min, top);
      if (charge.direction !== 1 || charge.power >= top) break;
      const shot = throwAt(charge.power);
      const open = computeCoverage(level.watchers, points, walls, [{ center: shot.landing, radius: level.cloudRadius }]).open;
      slow.push({ ms, power: charge.power, key: keyOf(shot), open });
    }
    return slow;
  }
  /** Return the throw the game commits after this many seconds of holding. */
  function release(seconds: number): ThrowResult {
    const { power } = chargeAt(seconds, min, top);
    return power >= top ? cap : throwAt(power);
  }
  /** Return the continuous winning run next to the thrown power, walking 1 ms at a time. */
  function oracle(thrown: ThrowResult) {
    const samples = scan();
    const key = keyOf(thrown);
    const wins = (i: number) => i >= 0 && i < samples.length && samples[i].key === key && samples[i].open === 0;
    let right = samples.findIndex(sample => sample.power > thrown.length);
    if (right < 0) right = samples.length;
    let lo = right, hi = right - 1;
    while (wins(lo - 1)) lo--;
    while (wins(hi + 1)) hi++;
    return lo > hi ? { windowMs: 0, firstMs: null, lastMs: null }
      : { windowMs: samples[hi].ms - samples[lo].ms, firstMs: samples[lo].ms, lastMs: samples[hi].ms };
  }
  /** Return the Hard resolution of a throw on this bearing. */
  function hard(thrown: ThrowResult, timeLeft = level.seconds / 2, pro = false) {
    return resolveRound(level, walls, thrown, timeLeft, pro, 'hard', THROW);
  }
  /** Return the bounded measurement for a throw that already resolved. */
  function measure(thrown: ThrowResult, timeLeft = level.seconds / 2) {
    const round = resolveRound(level, walls, thrown, timeLeft, false);
    return releaseWindow(level, walls, thrown, round.coverage, timeLeft, THROW);
  }
  return { level, walls, cap, top, end, throwAt, keyOf, scan, release, oracle, hard, measure };
}

/** Compare the bounded window with the slow scan for these hold times. Returns the eligible count. */
function compare(l: ReturnType<typeof lane>, holds: number[]): number {
  let eligible = 0;
  const failures: string[] = [];
  for (const seconds of holds) {
    const thrown = l.release(seconds);
    const round = l.hard(thrown);
    const found = releaseWindow(l.level, l.walls, thrown, round.coverage, l.level.seconds / 2, THROW);
    const won = round.coverage.open === 0;
    const slow = won ? l.oracle(thrown) : { windowMs: 0, firstMs: null, lastMs: null };
    if (won) eligible++;
    // One assertion per run keeps thousands of holds fast. Every mismatch is listed.
    if (found.windowMs === slow.windowMs && found.firstMs === slow.firstMs && found.lastMs === slow.lastMs &&
      (won ? found.probes >= 1 && found.probes <= MAX_WINDOW_PROBES : found.probes === 0) &&
      round.result.windowMs === slow.windowMs && round.result.windowBonus === 4 * Math.min(slow.windowMs, 80)) continue;
    failures.push(`${l.level.id} at ${seconds}s: bounded ${JSON.stringify(found)}, slow ${JSON.stringify(slow)}, ` +
      `scored ${round.result.windowMs} ms +${round.result.windowBonus}`);
  }
  expect(failures).toEqual([]);
  return eligible;
}

/** An empty deck. The 0 degree line is always covered except close to the left rail. */
const OPEN_DECK: Level = {
  id: 'hard-fixture', tier: 1, title: '', brief: '', blocks: [],
  thrower: { x: 400, y: 450 }, watchers: [{ x: 1400, y: 450 }],
  crossing: { a: { x: 800, y: 430 }, b: { x: 800, y: 470 } },
  cloudRadius: 600, assist: 'full', seconds: 10,
};

describe('Hard score', () => {
  it('pays 4 points per ms up to the 80 ms cap', () => {
    expect([0, 1, 79, 80, 81, 105].map(windowBonusFor)).toEqual([0, 4, 316, 320, 320, 320]);
    expect([-5, Number.NaN, Number.POSITIVE_INFINITY].map(windowBonusFor)).toEqual([0, 0, 320]);
    expect([0, 40, 80, 105].map(windowShare)).toEqual([0, 0.5, 1, 1]);
    expect(WINDOW_CAP_MS).toBe(80);
    expect([79, 80, 81].map(ms => scoreHardThrow(1, 0.5, ms, false).points)).toEqual([1131, 1135, 1135]);
    expect([79, 80, 81].map(ms => scoreHardThrow(1, 0.5, ms, true).points)).toEqual([1697, 1703, 1703]);
  });

  it('cuts speed below half cover, clamps the clock and never pays bank points', () => {
    expect(scoreHardThrow(1, 1, 0, false)).toEqual({ basePoints: 800, timeBonus: 30, styleBonus: 0, windowBonus: 0, points: 830 });
    expect(scoreHardThrow(0.5, 1, 0, false)).toMatchObject({ basePoints: 400, timeBonus: 30, points: 430 });
    expect(scoreHardThrow(0.499, 1, 0, false)).toMatchObject({ basePoints: 399, timeBonus: 0, points: 399 });
    expect([-1, 0, 0.5, 0.55, 1, 3].map(share => scoreHardThrow(1, share, 0, false).timeBonus)).toEqual([0, 0, 15, 17, 30, 30]);
    expect(scoreHardThrow(1, 1, 80, false).styleBonus).toBe(0);
  });

  it('rounds the final once and keeps the 1150, 1725 and 7475 ceilings', () => {
    expect(scoreHardThrow(1, 1, 80, false).points).toBe(1150);
    expect(scoreHardThrow(1, 1, 500, true).points).toBe(1725);
    expect(5 * scoreHardThrow(1, 1, 80, false).points + scoreHardThrow(1, 1, 80, true).points).toBe(7475);
    expect(scoreHardThrow(1, 0.5, 40, false).points).toBe(975);
    expect(scoreHardThrow(1, 0.5, 40, true).points).toBe(1463);
    expect(scoreHardThrow(1, 0.5, 1, true).points).toBe(1229);
    expect(scoreThrow(1, 2, 1, false).points).toBe(1150);
    expect(scoreThrow(1, 2, 1, true).points).toBe(1725);
  });

  it('reads a missing mode as Normal', () => {
    expect([modeOf({}), modeOf({ mode: 'normal' }), modeOf({ mode: 'hard' })]).toEqual(['normal', 'normal', 'hard']);
  });
});

describe('Off The Wall', () => {
  const level = levelOf('over-the-top');
  const cases = [
    { deg: 300.3, firstMs: 919, lastMs: 954, hard: 955 },
    { deg: 304.65, firstMs: 924, lastMs: 1029, hard: 1135 },
  ];

  it.each(cases)('a 950 ms hold at $deg degrees saves five and pays $hard in Hard, 975 in Normal', ({ deg, firstMs, lastMs, hard }) => {
    const l = lane(level, bearing(level, deg));
    const thrown = l.release(0.95);
    expect(thrown.length).toBeCloseTo(1152.5, 6);
    expect(l.keyOf(thrown)).toBe('0');
    const normal = resolveRound(level, l.walls, thrown, 5, false);
    expect(normal.result).toMatchObject({ saved: 5, grade: 3, basePoints: 800, timeBonus: 100, styleBonus: 75, points: 975 });
    expect(normal.result).not.toHaveProperty('mode');
    expect(normal.result).not.toHaveProperty('windowMs');
    expect(normal.result).not.toHaveProperty('windowBonus');
    const round = l.hard(thrown, 5);
    const windowMs = lastMs - firstMs;
    expect(round.result).toEqual({
      levelId: 'over-the-top', ratio: 1, grade: 3, saved: 5, bounces: 1, pro: false, mode: 'hard',
      basePoints: 800, timeBonus: 15, styleBonus: 0, windowMs, windowBonus: 4 * Math.min(windowMs, 80), points: hard,
    });
    expect(round.coverage).toEqual(normal.coverage);
    expect(round.runners).toEqual(normal.runners);
    expect(round.cloud).toEqual(normal.cloud);
    expect(l.measure(thrown, 5)).toMatchObject({ windowMs, firstMs, lastMs });
    expect(l.oracle(thrown)).toEqual({ windowMs, firstMs, lastMs });
  });

  it('a 970 ms hold leaves four open lines on the narrow line and still saves five on the wide one', () => {
    const narrow = lane(level, bearing(level, 300.3));
    const late = narrow.release(0.97);
    const miss = narrow.hard(late, 5);
    expect(miss.coverage.open).toBe(4);
    expect(miss.result).toMatchObject({ saved: 4, mode: 'hard', windowMs: 0, windowBonus: 0, styleBonus: 0 });
    expect(miss.result.points).toBe(miss.result.basePoints + 15);
    expect(resolveRound(level, narrow.walls, late, 5, false).result.saved).toBe(4);
    const wide = lane(level, bearing(level, 304.65));
    const kept = wide.release(0.97);
    expect(wide.hard(kept, 5).result).toMatchObject({ saved: 5, windowMs: 105, windowBonus: 320, points: 1135 });
    expect(resolveRound(level, wide.walls, kept, 5, false).result).toMatchObject({ saved: 5, points: 975 });
  });

  it.each(cases)('matches the slow 1 ms scan for every outward hold at $deg degrees', ({ deg, firstMs, lastMs }) => {
    const l = lane(level, bearing(level, deg));
    const samples = l.scan();
    expect(samples.map(sample => sample.ms)).toEqual(samples.map((_, i) => FIRST_SAMPLE_MS + i));
    const last = samples[samples.length - 1];
    expect(last.ms / 1000).toBeLessThan(l.end);
    expect((last.ms + 2) / 1000).toBeGreaterThan(l.end);
    const holds = samples.flatMap(sample => [sample.ms / 1000, (sample.ms + 0.37) / 1000]);
    expect(compare(l, holds)).toBeGreaterThanOrEqual(2 * (lastMs - firstMs));
  });

  it('gives a return release the first-pass window of the same power', () => {
    const l = lane(level, bearing(level, 304.65));
    const half = l.top - min + 90;
    const back = (2 * half + 0.095 * CHARGE_SPEED - (1152.5 - min)) / CHARGE_SPEED;
    const charge = chargeAt(back, min, l.top);
    expect(charge.direction).toBe(-1);
    expect(charge.power).toBeCloseTo(1152.5, 6);
    expect(l.hard(l.release(back), 5).result).toMatchObject({ saved: 5, windowMs: 105, windowBonus: 320, points: 1135 });
  });

  it('scores a timeout for cover only', () => {
    const l = lane(level, bearing(level, 304.65));
    const thrown = l.release(0.95);
    expect(l.hard(thrown, 0).result).toMatchObject({ saved: 5, basePoints: 800, timeBonus: 0, windowMs: 0, windowBonus: 0, points: 800 });
    expect(l.measure(thrown, 0)).toEqual({ windowMs: 0, firstMs: null, lastMs: null, probes: 0 });
    expect(l.hard(thrown, 0, true).result.points).toBe(1200);
  });

  it('uses the committed target, never the cursor distance or a steered charge clock', () => {
    const l = lane(level, bearing(level, 304.65));
    const expected = l.hard(l.release(0.95), 5).result;
    for (const distance of [0.5, 37, 2000, 9000]) {
      const other = lane(level, bearing(level, 304.65, distance));
      expect(other.hard(other.release(0.95), 5).result).toEqual(expected);
    }
    // Steer from the narrow line onto the wide one mid-hold, as the game retimes the charge.
    const from = lane(level, bearing(level, 300.3));
    const elapsed = retimeCharge(0.9, min, from.top, l.top) + 0.05;
    const steered = l.release(elapsed);
    expect(steered.length).toBeCloseTo(l.release(0.95).length, 6);
    expect(l.hard(steered, 5).result).toEqual(expected);
    const unaimed: ThrowResult = { ...l.release(0.95), target: undefined };
    expect(l.hard(unaimed, 5).result).toMatchObject({ saved: 5, windowMs: 0, windowBonus: 0, points: 815 });
    const broken = { ...unaimed, target: { x: Number.NaN, y: 0 } };
    expect(l.hard(broken, 5).result).toMatchObject({ windowMs: 0, windowBonus: 0 });
  });

  it('replays to the same result from the stored target alone and caches a repeated query', () => {
    const l = lane(level, bearing(level, 300.3));
    const thrown = l.release(0.95);
    const round = l.hard(thrown, 5, true);
    expect(round.result).toMatchObject({ windowMs: 35, windowBonus: 140, points: 1433, pro: true });
    const stored: Vec = JSON.parse(JSON.stringify(thrown.target));
    const walls = wallsOf(level);
    const again = computeThrow(level.thrower, stored, walls, THROW);
    expect(resolveRound(level, walls, again, 5, true, 'hard', THROW)).toEqual(round);
    // Contacts made against another copy of the same walls still compare by position.
    expect(resolveRound(level, walls, thrown, 5, true, 'hard', THROW).result).toEqual(round.result);
    expect(l.measure(thrown, 5)).toBe(l.measure(thrown, 5));
    expect(resolveRound(level, l.walls, thrown, 5, true, 'normal', THROW)).toEqual(resolveRound(level, l.walls, thrown, 5, true));
  });
});

describe('release window edges', () => {
  const l = lane(OPEN_DECK, bearing(OPEN_DECK, 0));
  const samples = l.scan();
  const bank = samples.findIndex(sample => sample.key !== '');

  it('counts direct throws and stops at the first bank even when the cover continues', () => {
    expect(l.top).toBe(THROW.maxRange);
    expect(bank).toBeGreaterThan(0);
    expect(samples[bank - 1].open).toBe(0);
    expect(samples[bank]).toMatchObject({ key: '1', open: 0 });
    const direct = l.release(0.5);
    expect(l.hard(direct).result).toMatchObject({ saved: 5, bounces: 0, windowMs: samples[bank - 1].ms - 250, windowBonus: 320 });
    expect(l.measure(direct)).toMatchObject({ firstMs: 250, lastMs: samples[bank - 1].ms });
    const banked = l.release((samples[bank].ms + 20) / 1000);
    expect(l.keyOf(banked)).toBe('1');
    expect(l.measure(banked).firstMs).toBe(samples[bank].ms);
    expect(compare(l, samples.flatMap(sample => sample.ms % 7 ? [] : [sample.ms / 1000, (sample.ms + 0.61) / 1000]))).toBeGreaterThan(200);
    const edges = [bank - 2, bank - 1, bank, bank + 1].map(i => samples[i].ms);
    expect(compare(l, edges.flatMap(ms => [ms / 1000, (ms + 0.5) / 1000]))).toBe(8);
  });

  it('compares a cap release and the dwell with the last outward samples', () => {
    const last = samples[samples.length - 1];
    expect(last).toMatchObject({ key: '1,3', open: 0 });
    for (const seconds of [l.end, l.end + 0.05, l.end + 0.094]) {
      const thrown = l.release(seconds);
      expect(thrown).toBe(l.cap);
      const found = l.measure(thrown);
      expect(found).toMatchObject(l.oracle(thrown));
      expect(found.lastMs).toBe(last.ms);
      expect(found.windowMs).toBeGreaterThan(80);
      expect(found.probes).toBeLessThanOrEqual(MAX_WINDOW_PROBES);
    }
  });

  it('measures a return release below the 250 ms power against the first pass', () => {
    const back = (2 * (l.top - min + 90) + 0.095 * CHARGE_SPEED - 140) / CHARGE_SPEED;
    expect(chargeAt(back, min, l.top)).toMatchObject({ direction: -1 });
    const thrown = l.release(back);
    expect(thrown.length).toBeGreaterThan(min + 50);
    expect(thrown.length).toBeLessThan(samples[0].power - 50);
    expect(l.measure(thrown)).toMatchObject({ ...l.oracle(thrown), firstMs: 250, lastMs: samples[bank - 1].ms });
  });

  it('never samples a tap, the timeout or a second pass', () => {
    const walls = wallsOf(OPEN_DECK);
    const window = (seconds: number) => {
      const level = { ...OPEN_DECK, seconds };
      const thrown = computeThrow(level.thrower, aimPoint(level.thrower, bearing(level, 0), 500), walls, THROW);
      return resolveRound(level, walls, thrown, seconds / 2, false, 'hard', THROW).result;
    };
    expect(window(0.25)).toMatchObject({ saved: 5, windowMs: 0, windowBonus: 0 });
    expect(window(0.251)).toMatchObject({ windowMs: 0, windowBonus: 0 });
    expect(window(0.3)).toMatchObject({ windowMs: 49, windowBonus: 196 });
    expect(window(0.33)).toMatchObject({ windowMs: 79, windowBonus: 316, points: 1131 });
    expect(window(0.331)).toMatchObject({ windowMs: 80, windowBonus: 320, points: 1135 });
    expect(window(0.332)).toMatchObject({ windowMs: 81, windowBonus: 320, points: 1135 });
    expect(window(10).windowMs).toBe(samples[bank - 1].ms - 250);
  });

  it('stays inside the probe budget on the longest possible pass', () => {
    expect(samples.length).toBeGreaterThan(2200);
    let most = 0;
    for (const sample of samples) {
      if (sample.open !== 0 || sample.ms % 3) continue;
      most = Math.max(most, l.measure(l.throwAt(sample.power)).probes);
    }
    expect(most).toBeGreaterThan(10);
    expect(most).toBeLessThanOrEqual(MAX_WINDOW_PROBES);
  });
});
