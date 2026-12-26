import { PerspectiveCamera, Plane, Raycaster, Vector2, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { chargeAt, CHARGE_SPEED } from '../src/core/charge';
import { FIRST_SAMPLE_MS, MAX_WINDOW_PROBES, WINDOW_CAP_MS, releaseWindow } from '../src/core/hard';
import { resolveRound } from '../src/core/resolution';
import { aimPoint, computeThrow } from '../src/core/throw';
import type { ThrowResult, Vec } from '../src/core/types';
import { at, rest } from '../src/game/camera';
import { LEVELS, THROW, WORLD, wallsOf, type Level, type Tier } from '../src/game/levels';

const min = THROW.minRange;
/** The unrounded task 009 floors by tier, for distance and playable time. */
const FLOOR_MS: Record<Tier, number> = { 1: 350, 2: 200, 3: 150, 4: 100, 5: 80 };

/** Browser windows of the pointer fixtures, in table order. The stage is a centred 16:9 box. */
const SCREENS = [
  { name: '1366x768 3D', width: 1366, height: 768, flat: false },
  { name: '1366x768 flat', width: 1366, height: 768, flat: true },
  { name: '1920x1080 3D', width: 1920, height: 1080, flat: false },
  { name: '1920x1080 flat', width: 1920, height: 1080, flat: true },
] as const;

type Screen = (typeof SCREENS)[number];

interface Fixture {
  /** The solver's best playable angle in degrees and its width in ms, rounded for display. */
  deg: number;
  ms: number;
  /** Client x, client y and outward hold in ms for each screen. */
  pointers: [number, number, number][];
  /** Wall indices in contact order, then the screens that take another route. */
  walls: number[];
  other?: Record<number, number[]>;
}

/** Test data only. Nothing in play reads these angles, positions or holds. */
const FIXTURES: Record<string, Fixture> = {
  'open-gap': { deg: 177.575, ms: 539.46, pointers: [[1255, 427, 750], [1317, 452, 750], [1768, 601, 750], [1854, 636, 750]], walls: [] },
  'slantwalk': { deg: 33.625, ms: 748.49, pointers: [[1229, 242, 798], [1320, 224, 798], [1729, 340, 798], [1856, 315, 798]], walls: [] },
  'low-bridge': { deg: 142.4, ms: 660.2, pointers: [[130, 274, 637], [47, 266, 637], [181, 385, 637], [65, 374, 637]], walls: [] },
  'doorway': { deg: 176.4, ms: 339.29, pointers: [[1260, 443, 577], [1322, 471, 577], [1772, 623, 578], [1856, 662, 578]], walls: [] },
  'wide-pincer': { deg: 210.925, ms: 221.19, pointers: [[1258, 426, 482], [1322, 451, 482], [1768, 599, 482], [1856, 634, 482]], walls: [] },
  'split-horizon': { deg: 254.875, ms: 227.86, pointers: [[101, 482, 442], [44, 516, 442], [140, 678, 442], [65, 725, 442]], walls: [] },
  'over-the-top': { deg: 197.3, ms: 165.2, pointers: [[565, 146, 976], [541, 99, 977], [796, 203, 977], [764, 134, 977]], walls: [0] },
  'side-pocket': { deg: 287.425, ms: 254.33, pointers: [[541, 146, 824], [516, 96, 824], [762, 205, 824], [727, 134, 825]], walls: [0] },
  'lower-return': { deg: 7.55, ms: 170.42, pointers: [[649, 673, 913], [614, 685, 913], [911, 945, 913], [869, 970, 913]], walls: [2] },
  'right-turn': { deg: 100.275, ms: 173.62, pointers: [[1241, 308, 669], [1320, 308, 668], [1743, 432, 668], [1854, 432, 669]], walls: [1] },
  'angle-shot': { deg: 64.15, ms: 163.51, pointers: [[1233, 275, 1329], [1320, 266, 1329], [1736, 386, 1329], [1856, 374, 1329]], walls: [10, 3, 6] },
  'left-hook': { deg: 152.75, ms: 147.2, pointers: [[122, 334, 979], [45, 342, 979], [168, 472, 980], [65, 479, 979]], walls: [3, 2] },
  'upper-elbow': { deg: 323.6, ms: 129.21, pointers: [[734, 147, 976], [744, 99, 976], [1031, 206, 976], [1044, 137, 976]], walls: [0] },
  'stone-wedge': { deg: 218.7, ms: 125.91, pointers: [[707, 149, 950], [718, 95, 949], [1001, 203, 949], [1005, 138, 949]], walls: [0] },
  'crossfire': { deg: 74.225, ms: 105.07, pointers: [[261, 675, 1776], [376, 98, 1197], [365, 945, 1783], [329, 972, 1780]], walls: [2, 0, 2], other: { 1: [0, 4, 0] } },
  'south-arc': { deg: 74.05, ms: 95.25, pointers: [[362, 671, 2208], [339, 686, 2207], [509, 949, 2212], [476, 966, 2212]], walls: [2, 6, 2, 0] },
  'far-shelf': { deg: 20.15, ms: 102.81, pointers: [[1236, 281, 1057], [1318, 274, 1057], [1740, 396, 1056], [1855, 440, 693]], walls: [1, 5, 1], other: { 3: [1] } },
  'reverse-arc': { deg: 108.775, ms: 83.71, pointers: [[985, 672, 2187], [1009, 687, 2186], [1384, 947, 2188], [1420, 961, 2188]], walls: [2, 6, 2, 0] },
};

/** Solver rows whose interval crosses a bank: the whole ms width of each same-contact leg, in order. */
const BANKED_ROWS: Record<string, number[]> = { 'side-pocket': [83, 169], 'slantwalk': [228, 140, 607] };

interface Sample { ms: number; power: number; key: string; open: number }

/** Return the world point under a client position, by the flat inverse or the resting camera. */
function worldAt(screen: Screen, clientX: number, clientY: number): Vec {
  const unit = Math.min(screen.width / WORLD.w, screen.height / WORLD.h);
  const box = { left: (screen.width - WORLD.w * unit) / 2, top: (screen.height - WORLD.h * unit) / 2,
    width: WORLD.w * unit, height: WORLD.h * unit };
  const u = (clientX - box.left) / box.width, v = (clientY - box.top) / box.height;
  if (screen.flat) return { x: u * WORLD.w, y: v * WORLD.h };
  // The same lens and resting pose the 3D view aims against.
  const camera = new PerspectiveCamera(30, 16 / 9, 10, 9000);
  camera.aspect = box.width / box.height;
  camera.updateProjectionMatrix();
  rest(camera);
  const ray = new Raycaster();
  ray.setFromCamera(new Vector2(u * 2 - 1, -v * 2 + 1), camera);
  const hit = new Vector3();
  if (!ray.ray.intersectPlane(new Plane(new Vector3(0, 1, 0), 0), hit)) throw new Error('The pointer misses the deck');
  const corner = at({ x: 0, y: 0 });
  return { x: hit.x - corner.x, y: hit.z - corner.z };
}

/** Return an aim point on a bearing in degrees from +x toward +y. */
function bearing(level: Level, deg: number): Vec {
  const rad = deg * Math.PI / 180;
  return { x: level.thrower.x + Math.cos(rad) * 320, y: level.thrower.y + Math.sin(rad) * 320 };
}

/** Return one fixed bearing with the game's release rule and a slow 1 ms scan that casts each hold once. */
function lane(level: Level, aim: Vec) {
  const walls = wallsOf(level);
  const cap = computeThrow(level.thrower, aimPoint(level.thrower, aim, THROW.maxRange), walls, THROW);
  const top = Math.max(min, cap.length);
  const span = top - min;
  const end = Math.min(level.seconds, (span + Math.min(90, span * 0.25)) / CHARGE_SPEED);
  const keyOf = (shot: ThrowResult) => shot.contacts.map(hit => walls.indexOf(hit.wall)).join(',');
  const seen = new Map<number, Sample | null>();
  /** Return the throw the game commits after this many seconds of holding. */
  function release(seconds: number): ThrowResult {
    const { power } = chargeAt(seconds, min, top);
    return power >= top ? cap : computeThrow(level.thrower, aimPoint(level.thrower, aim, power), walls, THROW);
  }
  /** Return the power of a whole ms outward sample below the cap, or null. */
  function powerAt(ms: number): number | null {
    if (ms < FIRST_SAMPLE_MS || !(ms / 1000 < end)) return null;
    const charge = chargeAt(ms / 1000, min, top);
    return charge.direction === 1 && charge.power < top ? charge.power : null;
  }
  /** Return the real contacts and open lines of one sample. Cast once, then remembered. */
  function sample(ms: number): Sample | null {
    const known = seen.get(ms);
    if (known !== undefined) return known;
    const power = powerAt(ms);
    let found: Sample | null = null;
    if (power !== null) {
      const shot = release(ms / 1000);
      found = { ms, power, key: keyOf(shot), open: resolveRound(level, walls, shot, level.seconds / 2, false).coverage.open };
    }
    seen.set(ms, found);
    return found;
  }
  /** Return every sample of the outward pass. */
  function scan(): Sample[] {
    const out: Sample[] = [];
    for (let ms = FIRST_SAMPLE_MS; ; ms++) {
      const next = sample(ms);
      if (!next) return out;
      out.push(next);
    }
  }
  /** Return the continuous winning run next to the thrown power, walking 1 ms at a time. */
  function oracle(thrown: ThrowResult) {
    const key = keyOf(thrown);
    const wins = (ms: number) => {
      const next = sample(ms);
      return next !== null && next.key === key && next.open === 0;
    };
    let right = FIRST_SAMPLE_MS;
    for (let power = powerAt(right); power !== null && power <= thrown.length; power = powerAt(right)) right++;
    let lo = right, hi = right - 1;
    while (wins(lo - 1)) lo--;
    while (wins(hi + 1)) hi++;
    return lo > hi ? { windowMs: 0, firstMs: null, lastMs: null } : { windowMs: hi - lo, firstMs: lo, lastMs: hi };
  }
  /** Return the Hard round and its bounded window with half the clock left. */
  function hard(thrown: ThrowResult, pro = false) {
    const round = resolveRound(level, walls, thrown, level.seconds / 2, pro, 'hard', THROW);
    return { round, window: releaseWindow(level, walls, thrown, round.coverage, level.seconds / 2, THROW) };
  }
  return { walls, top, keyOf, release, powerAt, scan, oracle, hard };
}

/** Return the maximal runs of zero open lines, optionally split where the contacts change. */
function runs(samples: Sample[], sameContacts: boolean): { from: Sample; to: Sample; ms: number }[] {
  const out: { from: Sample; to: Sample; ms: number }[] = [];
  let start = -1;
  for (let i = 0; i <= samples.length; i++) {
    const closed = i < samples.length && samples[i].open === 0;
    if (start >= 0 && (!closed || (sameContacts && samples[i].key !== samples[start].key))) {
      out.push({ from: samples[start], to: samples[i - 1], ms: samples[i - 1].ms - samples[start].ms });
      start = -1;
    }
    if (closed && start < 0) start = i;
  }
  return out;
}

it('has one fixture row for each of the 18 maps', () => {
  expect(LEVELS).toHaveLength(18);
  expect(Object.keys(FIXTURES).sort()).toEqual(LEVELS.map(level => level.id).sort());
  for (const fixture of Object.values(FIXTURES)) expect(fixture.pointers).toHaveLength(SCREENS.length);
});

describe.each(LEVELS)('map $id (tier $tier)', level => {
  const fixture = FIXTURES[level.id];
  const routeOn = (screen: number) => (fixture.other?.[screen] ?? fixture.walls).join(',');
  // One slow scan of the solver row serves both checks below.
  const solver = lane(level, bearing(level, fixture.deg));

  it('keeps the solver row and its tier floor under the real charge, throw and round rules', () => {
    const samples = solver.scan();
    expect(samples.map(sample => sample.ms)).toEqual(samples.map((_, i) => FIRST_SAMPLE_MS + i));
    const widest = Math.max(...runs(samples, false).map(run => run.ms));
    // A real interval of the listed width holds this many whole ms steps.
    expect(widest).toBeLessThanOrEqual(fixture.ms + 0.005);
    expect(widest).toBeGreaterThan(fixture.ms - 2);
    expect(fixture.ms).toBeGreaterThanOrEqual(FLOOR_MS[level.tier]);
    expect(widest).toBeGreaterThanOrEqual(FLOOR_MS[level.tier]);
  });

  it('has a same-contact window of at least 80 whole ms and matches the slow scan along the solver row', () => {
    const l = solver;
    const samples = l.scan();
    const legs = runs(samples, true);
    expect(Math.max(...legs.map(run => run.ms))).toBeGreaterThanOrEqual(WINDOW_CAP_MS);
    if (BANKED_ROWS[level.id]) {
      expect(legs.map(run => run.ms)).toEqual(BANKED_ROWS[level.id]);
      expect(legs.length).toBeGreaterThan(runs(samples, false).length);
    }
    for (const leg of legs) {
      const holds = new Set([leg.from.ms, leg.from.ms + 1, leg.to.ms - 1, leg.to.ms]);
      for (let part = 1; part < 8; part++) holds.add(leg.from.ms + Math.round(leg.ms * part / 8));
      for (const ms of holds) {
        if (ms < leg.from.ms || ms > leg.to.ms) continue;
        // A hold between two samples of the leg, as a real frame would land.
        for (const seconds of ms < leg.to.ms ? [ms / 1000, (ms + 0.43) / 1000] : [ms / 1000]) {
          const thrown = l.release(seconds);
          const { round, window } = l.hard(thrown);
          const label = `${level.id} at ${seconds}s`;
          expect(round.result.saved, label).toBe(5);
          expect(l.keyOf(thrown), label).toBe(leg.from.key);
          // Never bridged across a bank: the window is exactly this leg's run.
          expect(window, label).toMatchObject({ windowMs: leg.ms, firstMs: leg.from.ms, lastMs: leg.to.ms });
          expect(window, label).toMatchObject(l.oracle(thrown));
          expect(window.probes, label).toBeLessThanOrEqual(MAX_WINDOW_PROBES);
          expect(round.result, label).toMatchObject({ mode: 'hard', windowMs: leg.ms, windowBonus: 4 * Math.min(leg.ms, 80), styleBonus: 0 });
        }
      }
    }
    for (const miss of samples.filter(sample => sample.open > 0 && sample.ms % 53 === 0)) {
      const { round, window } = l.hard(l.release(miss.ms / 1000));
      expect(round.result).toMatchObject({ windowMs: 0, windowBonus: 0 });
      expect(round.result.saved).toBeLessThan(5);
      expect(window).toEqual({ windowMs: 0, firstMs: null, lastMs: null, probes: 0 });
    }
  });

  it.each(SCREENS.map((screen, index) => ({ ...screen, index })))(
    'reaches the full bonus at the $name centre on the frame nearest the hold at 30 and 60 Hz', ({ index }) => {
      const [x, y, hold] = fixture.pointers[index];
      const l = lane(level, worldAt(SCREENS[index], x, y));
      for (const hz of [30, 60]) {
        const seconds = Math.round(hold * hz / 1000) / hz;
        expect(Math.abs(seconds * 1000 - hold)).toBeLessThanOrEqual(500 / hz + 1e-9);
        const thrown = l.release(seconds);
        const label = `${level.id} ${SCREENS[index].name} at ${hz} Hz`;
        expect(l.keyOf(thrown), label).toBe(routeOn(index));
        const { round, window } = l.hard(thrown);
        expect(round.coverage.open, label).toBe(0);
        expect(window, label).toMatchObject(l.oracle(thrown));
        expect(window.windowMs, label).toBeGreaterThanOrEqual(WINDOW_CAP_MS);
        expect(window.probes, label).toBeLessThanOrEqual(MAX_WINDOW_PROBES);
        expect(round.result, label).toMatchObject({
          saved: 5, grade: 3, mode: 'hard', bounces: fixture.other?.[index]?.length ?? fixture.walls.length,
          basePoints: 800, timeBonus: 15, styleBonus: 0, windowMs: window.windowMs, windowBonus: 320, points: 1135,
        });
        expect(l.hard(thrown, true).round.result.points, label).toBe(1703);
      }
    });

  it.each(SCREENS.map((screen, index) => ({ ...screen, index })))(
    'saves five from 33 ms early to 33 ms late at all nine $name positions', ({ index }) => {
      const [x, y, hold] = fixture.pointers[index];
      let checked = 0;
      const failures: string[] = [];
      for (const dx of [-1, 0, 1]) for (const dy of [-1, 0, 1]) {
        const l = lane(level, worldAt(SCREENS[index], x + dx, y + dy));
        for (let ms = hold - 33; ms <= hold + 33; ms++) {
          const power = l.powerAt(ms);
          const thrown = l.release(ms / 1000);
          const round = resolveRound(level, l.walls, thrown, level.seconds / 2, false);
          checked++;
          if (power !== null && Math.abs(thrown.length - power) < 1e-6 && l.keyOf(thrown) === routeOn(index) &&
            round.coverage.open === 0 && round.result.saved === 5) continue;
          failures.push(`${x + dx},${y + dy} at ${ms} ms: power ${power}, walls ${l.keyOf(thrown)}, ` +
            `${round.coverage.open} open, ${round.result.saved} saved`);
        }
      }
      expect(failures).toEqual([]);
      expect(checked).toBe(9 * 67);
    });
});
