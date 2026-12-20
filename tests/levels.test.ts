import { describe, expect, it } from 'vitest';
import { chargeAt, CHARGE_SPEED, TAP_SECONDS } from '../src/core/charge';
import { EPS, segmentCircleEntry } from '../src/core/geom';
import { resolveRound } from '../src/core/resolution';
import { computeThrow } from '../src/core/throw';
import type { SightLine, Vec } from '../src/core/types';
import { computeCoverage, crossingSamples } from '../src/core/vision';
import { analyzeLevel } from '../src/game/levelcheck';
import { LEVELS, THROW, wallsOf, type Level, type Tier } from '../src/game/levels';

const MINIMUM_MS: Record<Tier, number> = { 1: 350, 2: 200, 3: 150, 4: 100, 5: 80 };
const POWER_STEP = 5;
const ANGLE_STEPS = 14400; // 0.025 degrees, including the wraparound at zero.

interface Window {
  deg: number;
  start: number;
  end: number;
  top: number;
}

interface Report {
  dangerous: number;
  distanceMs: number;
  playableMs: number;
  bestDirect: number;
  bestNear: number;
  bestOneBank: number;
  bestMultiBank: number;
}

/** Return the ratio of originally open scoring lines blocked by a landing. */
function ratioAt(lines: SightLine[], landing: Vec, radius: number): number {
  let blocked = 0;
  for (const line of lines) if (segmentCircleEntry(line.from, line.to, landing, radius)) blocked++;
  return blocked / lines.length;
}

/** Return a full route and a fast sampler for its 5-unit power grid. */
function route(level: Level, deg: number) {
  const walls = wallsOf(level);
  const radians = deg * Math.PI / 180;
  const dir = { x: Math.cos(radians), y: Math.sin(radians) };
  const throwAt = (power: number) => computeThrow(level.thrower, {
    x: level.thrower.x + dir.x * power, y: level.thrower.y + dir.y * power,
  }, walls, THROW);
  const full = throwAt(THROW.maxRange);
  const top = Math.max(THROW.minRange, full.length);
  const lengths = [0];
  for (let i = 1; i < full.path.length; i++) {
    const a = full.path[i - 1], b = full.path[i];
    lengths.push(lengths[i - 1] + Math.hypot(b.x - a.x, b.y - a.y));
  }
  const sample = (power: number) => {
    let i = 1;
    while (i < lengths.length - 1 && power >= lengths[i] - EPS) i++;
    const a = full.path[i - 1], b = full.path[i];
    const span = lengths[i] - lengths[i - 1];
    if (span < EPS || Math.abs(power - lengths[i]) < EPS || Math.abs(power - lengths[i - 1]) < EPS) {
      const thrown = throwAt(power);
      return { landing: thrown.landing, bounces: thrown.bounces };
    }
    const t = Math.max(0, Math.min(1, (power - lengths[i - 1]) / span));
    return { landing: { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }, bounces: i - 1 };
  };
  return { throwAt, top, sample };
}

/** Return the first outward-pass time at which the marker reaches a power. */
function timeAtPower(power: number, top: number): number {
  const span = Math.max(0, top - THROW.minRange);
  let lo = 0, hi = (span + Math.min(90, span * 0.25)) / CHARGE_SPEED;
  for (let i = 0; i < 45; i++) {
    const mid = (lo + hi) / 2;
    if (chargeAt(mid, THROW.minRange, top).power < power) lo = mid;
    else hi = mid;
  }
  return hi;
}

/** Return a continuously perfect, actually resolved release interval in milliseconds. */
function playableWindow(level: Level, windows: Window[]): number {
  const walls = wallsOf(level);
  const candidates = windows.map(window => ({
    ...window,
    from: Math.max(TAP_SECONDS, timeAtPower(window.start, window.top)),
    to: Math.min(level.seconds, timeAtPower(window.end, window.top)),
  })).filter(window => window.to > window.from)
    .sort((a, b) => (b.to - b.from) - (a.to - a.from));
  let best = 0;
  for (const window of candidates) {
    if ((window.to - window.from) * 1000 <= best + EPS) break;
    const { throwAt } = route(level, window.deg);
    const perfect = (seconds: number) => {
      const charge = chargeAt(seconds, THROW.minRange, window.top);
      const round = resolveRound(level, walls, throwAt(charge.power), level.seconds - seconds, false);
      return charge.direction === 1 && round.coverage.open === 0 && round.result.ratio === 1;
    };
    const edge = (inside: number, outside: number) => {
      while (Math.abs(inside - outside) > 1e-7) {
        const mid = (inside + outside) / 2;
        if (perfect(mid)) inside = mid;
        else outside = mid;
      }
      return inside;
    };
    let start: number | null = null;
    let previous = window.from;
    for (let n = 0; ; n++) {
      const time = Math.min(window.from + n / 1000, window.to);
      const good = perfect(time);
      if (good && start === null) start = time === window.from ? time : edge(time, previous);
      if (start !== null && (!good || time === window.to)) {
        const end = good ? time : edge(previous, time);
        best = Math.max(best, (end - start) * 1000);
        start = null;
      }
      if (time === window.to) break;
      previous = time;
    }
    if (best >= MINIMUM_MS[level.tier]) break;
  }
  return best;
}

/** Return independent full-precision shortcut maxima and perfect-window measurements. */
function checkLevel(level: Level): Report {
  const walls = wallsOf(level);
  const dangerous = computeCoverage(level.watchers, crossingSamples(level), walls, []).lines
    .filter(line => line.state === 'open');
  if (!dangerous.length) return { dangerous: 0, distanceMs: 0, playableMs: 0, bestDirect: 0, bestNear: 0, bestOneBank: 0, bestMultiBank: 0 };
  let bestDirect = 0, bestNear = 0, bestOneBank = 0, bestMultiBank = 0;
  const windows: Window[] = [];
  const promising = new Set<number>();

  const scan = (index: number, checkWindows: boolean, collectPromising: boolean) => {
    const deg = index * 360 / ANGLE_STEPS;
    const { throwAt, top, sample } = route(level, deg);
    const perfect = (power: number) => ratioAt(dangerous, throwAt(power).landing, level.cloudRadius) === 1;
    const edge = (inside: number, outside: number) => {
      while (Math.abs(inside - outside) > 0.001) {
        const mid = (inside + outside) / 2;
        if (perfect(mid)) inside = mid;
        else outside = mid;
      }
      return inside;
    };
    let start: number | null = null, previous = THROW.minRange;
    for (let power = THROW.minRange; ; power = Math.min(power + POWER_STEP, top)) {
      const { landing, bounces } = sample(power);
      const near = level.tier >= 2 && level.watchers.some(w => Math.hypot(w.x - landing.x, w.y - landing.y) <= level.cloudRadius + 90 + EPS);
      const needsRatio = checkWindows || near || (level.tier >= 3 && bounces === 0)
        || ((level.id === 'south-arc' || level.id === 'reverse-arc') && bounces <= 1);
      let ratio = needsRatio ? ratioAt(dangerous, landing, level.cloudRadius) : 0;
      if ((checkWindows && ratio === 1) || (bounces === 0 && ratio > bestDirect)
        || (near && ratio > bestNear) || (bounces === 1 && ratio > bestOneBank)
        || (bounces >= 2 && ratio > bestMultiBank)) {
        const actual = throwAt(power);
        ratio = ratioAt(dangerous, actual.landing, level.cloudRadius);
        if (actual.bounces === 0) bestDirect = Math.max(bestDirect, ratio);
        if (level.tier >= 2 && level.watchers.some(w => Math.hypot(w.x - actual.landing.x, w.y - actual.landing.y) <= level.cloudRadius + 90 + EPS)) {
          bestNear = Math.max(bestNear, ratio);
        }
        if (actual.bounces === 1) bestOneBank = Math.max(bestOneBank, ratio);
        if (actual.bounces >= 2) bestMultiBank = Math.max(bestMultiBank, ratio);
      }
      if (checkWindows) {
        if (collectPromising && ratio >= 0.97) promising.add(index);
        if (ratio === 1 && start === null) start = edge(power, previous);
        if (start !== null && (ratio < 1 || power === top)) {
          const end = ratio === 1 ? top : edge(previous, power);
          windows.push({ deg, start, end, top });
          start = null;
        }
      }
      if (power === top) break;
      previous = power;
    }
  };

  // Match the solver's distance search, then check every fine angle for shortcuts.
  for (let index = 0; index < ANGLE_STEPS; index += 10) scan(index, true, true);
  const refined = new Set<number>();
  for (const index of promising) {
    for (let offset = -9; offset <= 9; offset++) {
      if (offset !== 0) refined.add((index + offset + ANGLE_STEPS) % ANGLE_STEPS);
    }
  }
  for (const index of refined) scan(index, true, false);
  if (level.tier >= 2) {
    for (let index = 0; index < ANGLE_STEPS; index++) {
      if (index % 10 !== 0 && !refined.has(index)) scan(index, false, false);
    }
  }
  const distanceMs = Math.max(0, ...windows.map(window => (window.end - window.start) * 1000 / CHARGE_SPEED));
  return { dangerous: dangerous.length, distanceMs, playableMs: playableWindow(level, windows), bestDirect, bestNear, bestOneBank, bestMultiBank };
}

describe('map pool', () => {
  it('has unique map ids', () => {
    expect(new Set(LEVELS.map(level => level.id)).size).toBe(LEVELS.length);
  });

  it('has at least three maps in every tier, so runs vary', () => {
    for (const tier of [1, 2, 3, 4, 5]) {
      expect(LEVELS.filter(level => level.tier === tier).length, `tier ${tier}`).toBeGreaterThanOrEqual(3);
    }
  });
});

describe('route sampler', () => {
  it('matches real throws along every map, including both sides of wall contacts', () => {
    for (const level of LEVELS) {
      for (const deg of [0, 37.25, 91.5, 183.75, 267.125]) {
        const { sample, throwAt, top } = route(level, deg);
        const full = throwAt(THROW.maxRange);
        let distance = 0;
        const powers = [THROW.minRange, 500, 1000, 2000, top];
        for (let i = 1; i < full.path.length; i++) {
          const a = full.path[i - 1], b = full.path[i];
          distance += Math.hypot(b.x - a.x, b.y - a.y);
          powers.push(distance - 1e-5, distance, distance + 1e-5);
        }
        for (const power of powers.filter(value => value >= THROW.minRange && value <= top)) {
          const fast = sample(power), actual = throwAt(power);
          expect(fast.bounces, `${level.id}, ${deg}°, ${power}`).toBe(actual.bounces);
          expect(Math.hypot(fast.landing.x - actual.landing.x, fast.landing.y - actual.landing.y),
            `${level.id}, ${deg}°, ${power}`).toBeLessThan(EPS);
        }
      }
    }
  });
});

describe('playable window replay', () => {
  it('rejects tap-only, timed-out and non-perfect releases', () => {
    const level: Level = {
      id: 'replay-fixture', tier: 1, title: '', brief: '', blocks: [],
      thrower: { x: 400, y: 450 }, watchers: [{ x: 1400, y: 450 }],
      crossing: { a: { x: 800, y: 430 }, b: { x: 800, y: 470 } },
      cloudRadius: 200, assist: 'full', seconds: 10,
    };
    const top = route(level, 0).top;
    const window = { deg: 0, start: 200, end: 1000, top };
    expect(playableWindow(level, [window])).toBeGreaterThan(0);
    expect(playableWindow({ ...level, seconds: TAP_SECONDS }, [window])).toBe(0);
    expect(playableWindow({ ...level, cloudRadius: 0 }, [window])).toBe(0);
    expect(playableWindow(level, [{ ...window, start: THROW.minRange,
      end: chargeAt(TAP_SECONDS - 0.01, THROW.minRange, top).power }])).toBe(0);
  });

  it('reports a real perfect interval and rejects an expired charge', () => {
    const level: Level = {
      id: 'solver-fixture', tier: 1, title: '', brief: '', blocks: [],
      thrower: { x: 400, y: 450 }, watchers: [{ x: 1400, y: 450 }],
      crossing: { a: { x: 800, y: 430 }, b: { x: 800, y: 470 } },
      cloudRadius: 200, assist: 'full', seconds: 10,
    };
    const report = analyzeLevel(level, 5, 20, false);
    expect(report.dangerousLines).toBeGreaterThan(0);
    expect(report.playable).not.toBeNull();
    const window = report.playable;
    if (!window) throw new Error('Expected a playable fixture');
    const { throwAt, top } = route(level, window.deg);
    for (let time = window.time[0]; time < window.time[1]; time += 0.001) {
      const charge = chargeAt(time, THROW.minRange, top);
      expect(charge.direction).toBe(1);
      expect(resolveRound(level, wallsOf(level), throwAt(charge.power), level.seconds - time, false).coverage.open).toBe(0);
    }
    expect(analyzeLevel({ ...level, seconds: TAP_SECONDS }, 5, 20, false).playable).toBeNull();
  });
});

describe.each(LEVELS)('map $id (tier $tier)', level => {
  const report = checkLevel(level);
  const minimum = MINIMUM_MS[level.tier];

  it('has at least one dangerous scoring line before the throw', () => {
    expect(report.dangerous).toBeGreaterThan(0);
  });

  it('meets the unrounded 100% distance-window minimum', () => {
    expect(report.distanceMs, `${level.id}: ${report.distanceMs} ms, minimum ${minimum} ms`).toBeGreaterThanOrEqual(minimum);
  });

  it('meets the unrounded playable 100% window minimum on one outward pass', () => {
    expect(report.playableMs, `${level.id}: ${report.playableMs} ms, minimum ${minimum} ms`).toBeGreaterThanOrEqual(minimum);
  });

  if (level.tier >= 3) {
    it('needs a bank shot at full search precision', () => {
      expect(report.bestDirect).toBeLessThan(0.6);
    });
  }
  if (level.tier >= 2) {
    it('cannot be beaten by parking smoke on a watcher at full search precision', () => {
      expect(report.bestNear).toBeLessThanOrEqual(0.6);
    });
  }
  if (level.id === 'south-arc' || level.id === 'reverse-arc') {
    it('requires at least two banks for perfect cover', () => {
      expect(report.bestDirect).toBeLessThan(1);
      expect(report.bestOneBank).toBeLessThan(1);
      expect(report.bestMultiBank).toBe(1);
    });
  }
});
