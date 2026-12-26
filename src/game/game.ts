import { chargeAt, retimeCharge, TAP_SECONDS } from '../core/charge';
import { flightPose, makeFlight } from '../core/flight';
import { aimPoint, computeThrow } from '../core/throw';
import { resolveRound } from '../core/resolution';
import type { RunMode, ThrowResult, Vec } from '../core/types';
import { computeCoverage, crossingSamples } from '../core/vision';
import { chargeTone, sfx } from './audio';
import { LEVELS, THROW, wallsOf, type Level } from './levels';
import { RUN_TIERS, dayKey, isProRound, todaysRun } from './run';
import { COLOR } from './render';
import { openingTarget } from './aim';
import { TIMING, type GameState, type Puff, type RoundResult } from './state';

export { TAP_SECONDS } from '../core/charge';

export interface GameHooks {
  /** A new round is on screen (intro banner). */
  onRound?(index: number, level: Level): void;
  /** Aiming has started. */
  onAim?(): void;
  /** The round timer ran out (an automatic throw follows). */
  onTimeUp?(): void;
  /** The button was let go too quickly to count as a throw (the player tapped instead of holding). */
  onTap?(): void;
  /** The canister has left the hand. */
  onThrow?(): void;
  onLand?(timeLeft: number): void;
  /** The round has been scored. */
  onResult?(result: RoundResult): void;
  /** The last round is over. */
  onSummary?(results: RoundResult[], score: number): void;
}

/** Small deterministic generator so a cloud looks the same every time it is drawn. */
function mulberry(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The puffs that make up one cloud: a dense core, a ring of billows and a few stray wisps. */
export function makePuffs(radius: number, seed: number): Puff[] {
  const rand = mulberry(seed);
  const puffs: Puff[] = [];
  const puff = (dx: number, dy: number, r: number, delay: number, sprite: number): void => {
    puffs.push({ dx, dy, r, phase: rand() * 6.28, delay, sprite, angle: rand() * 6.28, spin: (rand() - 0.5) * 0.5 });
  };
  // One high crown and two shoulders, with a skirt of rolling curls.
  puff(0, 0, radius * 0.58, 0.10, 0);
  puff(-radius * 0.35, radius * 0.08, radius * 0.47, 0.13, 1);
  puff(radius * 0.34, -radius * 0.15, radius * 0.5, 0.12, 0);
  for (let i = 0; i < 9; i++) {
    const a = i * Math.PI * 2 / 9 + rand() * 0.15;
    const r = radius * (0.31 + rand() * 0.115);
    const d = radius - r;
    puff(Math.cos(a) * d, Math.sin(a) * d, r, 0.10 + rand() * 0.065, i % 2);
    const curl = radius * (0.105 + rand() * 0.101);
    puff(Math.cos(a + 0.3) * (d + 0.04 * radius), Math.sin(a + 0.3) * (d + 0.04 * radius),
      curl, 0.31 + rand() * 0.22, 1);
  }
  for (let i=0;i<6;i++) {
    const a = i*Math.PI/3;
    const d = radius*(0.43+rand()*0.08);
    puff(Math.cos(a)*d, Math.sin(a)*d, radius*(0.18+rand()*0.15),0.26+rand()*0.18,i%2);
  }
  return puffs;
}

export interface Game {
  state: GameState;
  /** Advance the simulation by `dt` seconds. */
  update(dt: number, now?: number): void;
  /** Pointer moved to this world position. */
  pointer(world: Vec): void;
  /** Button down: start building power. */
  press(now?: number): void;
  /** Button up: throw with the power built so far. */
  release(now?: number): void;
  cancel(): void;
  /** Begin a fresh run from round one. Normal unless Hard is asked for. */
  start(mode?: RunMode): void;
  /** Return to the idle attract screen. */
  reset(): void;
  totalRounds: number;
}

export interface GameOptions {
  /** Play these maps in this order instead of a random run (used for recorded demos and tests). */
  maps?: Level[];
}

/**
 * The run: a fixed list if one was given, otherwise today's six maps by tier, the same for every player
 * all day (seeded by the date) so the daily leaderboard is a fair contest. The set changes at midnight.
 */
function newRun(options: GameOptions): Level[] {
  if (options.maps && options.maps.length) return options.maps;
  const day = dayKey();
  return todaysRun(LEVELS, day);
}

/** Return where the thrower faces before any input. Hard looks level toward the middle of the deck, never at the crossing. */
export function restingAim(level: Level, index: number, mode: RunMode): Vec {
  const from = level.thrower;
  if (mode === 'hard') return { x: from.x + (from.x > 800 ? -320 : 320), y: from.y };
  const { a, b } = level.crossing;
  const mid = index === 0 && level.tier === 1 ? openingTarget(level) : { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const dx = mid.x - from.x;
  const dy = mid.y - from.y;
  const len = Math.hypot(dx, dy) || 1;
  return { x: from.x + (dx / len) * 320, y: from.y + (dy / len) * 320 };
}

export function createGame(hooks: GameHooks = {}, options: GameOptions = {}): Game {
  const firstRun = newRun(options);
  const first = firstRun[0];
  const state: GameState = {
    phase: 'attract',
    phaseTime: 0,
    clock: 0,
    mode: 'normal',
    roundIndex: 0,
    pro: false,
    run: firstRun,
    level: first,
    walls: [],
    samples: [],
    baseline: { lines: [], wall: 0, cloud: 0, open: 0, ratio: 1 },
    aim: { x: 0, y: 0 },
    aimed: false,
    preview: { path: [first.thrower, first.thrower], landing: first.thrower, bounces: 0, contacts: [], length: 0 },
    queued: false,
    charging: false,
    touch: null,
    charged: null,
    charge: THROW.minRange,
    chargeDir: 1,
    marker: { ...first.thrower },
    live: null,
    timeLeft: 0,
    thrown: null,
    flight: null,
    flightDuration: 0,
    bouncesHeard: 0,
    canister: { ...first.thrower },
    resolution: null,
    puffs: [],
    blocksHeard: 0,
    results: [],
    score: 0,
    shownScore: 0,
    particles: [],
    rings: [],
    shake: 0,
    flash: 0,
  };

  let timeAtThrow = 0;
  let lastTick = 0;
  let pressedAt = 0;
  let cycleStart = 0;
  let cycleTop = 0;
  /** Sound cues already played this round, so each fires once. */
  let goPlayed = false;
  let outcomesPlayed = 0;

  function setPhase(phase: GameState['phase']): void {
    state.phase = phase;
    state.phaseTime = 0;
  }

  function refreshPreview(): void {
    state.preview = computeThrow(state.level.thrower, aimPoint(state.level.thrower, state.aim, THROW.maxRange), state.walls, THROW);
    if (!state.charging) state.marker = aimPoint(state.level.thrower, state.aim, THROW.minRange);
  }

  function loadRound(index: number): void {
    const level = state.run[index];
    state.roundIndex = index;
    state.pro = isProRound(index, state.run.length);
    state.level = level;
    state.walls = wallsOf(level);
    state.samples = crossingSamples(level);
    state.baseline = computeCoverage(level.watchers, state.samples, state.walls, []);
    if (!state.aimed) state.aim = restingAim(level, index, state.mode);
    state.timeLeft = level.seconds;
    state.charging = false;
    state.charge = THROW.minRange;
    state.chargeDir = 1;
    state.live = null;
    state.queued = false;
    state.touch = null;
    state.charged = null;
    state.thrown = null;
    state.flight = null;
    state.resolution = null;
    state.puffs = [];
    state.bouncesHeard = 0;
    state.blocksHeard = 0;
    goPlayed = false;
    outcomesPlayed = 0;
    state.canister = { ...level.thrower };
    lastTick = Math.ceil(level.seconds);
    refreshPreview();
  }

  function burst(at: Vec, count: number, speed: number, color: string, size: number, normal?: Vec): void {
    for (let i = 0; i < count; i++) {
      const angle = normal
        ? Math.atan2(normal.y, normal.x) + (Math.random() - 0.5) * 2.72
        : Math.random() * Math.PI * 2;
      const v = speed * (0.35 + Math.random() * 0.65);
      const life = normal ? 0.13 + Math.random() * 0.13 : 0.35 + Math.random() * 0.45;
      state.particles.push({
        x: at.x,
        y: at.y,
        spark: !!normal,
        vx: Math.cos(angle) * v,
        vy: Math.sin(angle) * v,
        life,
        max: life,
        size: size * (0.6 + Math.random() * 0.8),
        color,
      });
    }
  }

  function land(delay: number): void {
    const thrown = state.thrown;
    if (!thrown) return;
    const level = state.level;
    state.resolution = state.mode === 'hard'
      ? resolveRound(level, state.walls, thrown, timeAtThrow, state.pro, 'hard', THROW)
      : resolveRound(level, state.walls, thrown, timeAtThrow, state.pro);
    state.puffs = makePuffs(level.cloudRadius, state.roundIndex * 977 + Math.round(thrown.landing.x * 3 + thrown.landing.y));

    sfx.bloom(delay);
    state.shake = 9;
    state.rings.push({
      x: thrown.landing.x,
      y: thrown.landing.y,
      life: 0.19,
      max: 0.19,
      from: 10,
      to: level.cloudRadius * 1.42,
      color: COLOR.cyan,
    });
    burst(thrown.landing, 28, 420, COLOR.white, 4);
    setPhase('reveal');
    hooks.onLand?.(timeAtThrow);
  }

  // Browser input and animation timestamps are monotonic seconds. Scripted
  // playback uses the same interface with the simulation clock by default.
  function press(now = state.clock): void {
    if (state.phase === 'intro') {
      state.queued = true;
      return;
    }
    if (state.phase !== 'aim' || state.charging) return;
    state.charging = true;
    pressedAt = cycleStart = now;
    cycleTop = Math.max(THROW.minRange, state.preview.length);
    state.charge = THROW.minRange;
    state.chargeDir = 1;
    chargeTone.start();
  }

  function cancel(): void {
    state.queued = false;
    state.touch = null;
    if (!state.charging) return;
    state.charging = false;
    state.charged = null;
    state.charge = THROW.minRange;
    state.chargeDir = 1;
    state.live = null;
    chargeTone.stop();
    refreshPreview();
  }

  function release(now = state.clock): void {
    state.queued = false;
    state.touch = null;
    if (state.phase !== 'aim' || !state.charging) return;
    if (now < pressedAt + TAP_SECONDS || !state.charged) {
      cancel();
      hooks.onTap?.();
      return;
    }
    // Commit the last displayed prediction, even if a move arrived between frames.
    fire(state.charged);
  }

  function fire(shot: ThrowResult): void {
    timeAtThrow = state.timeLeft;
    state.charging = false;
    state.touch = null;
    state.live = null;
    chargeTone.stop();
    state.thrown = shot;
    state.marker = shot.landing;
    state.flight = makeFlight(shot);
    state.flightDuration = state.flight.duration;
    state.bouncesHeard = 0;
    setPhase('flight');
    sfx.throw(state.flightDuration);
    hooks.onThrow?.();
  }

  function charge(now: number): void {
    const top = Math.max(THROW.minRange, state.preview.length);
    if (Math.abs(top - cycleTop) > 1e-6) {
      cycleStart = now - retimeCharge(now - cycleStart, THROW.minRange, cycleTop, top);
      cycleTop = top;
    }
    const { power, direction } = chargeAt(now - cycleStart, THROW.minRange, top);
    state.charge = power;
    state.chargeDir = direction;
    state.charged = power >= top ? state.preview : computeThrow(state.level.thrower, aimPoint(state.level.thrower, state.aim, power), state.walls, THROW);
    if (state.mode === 'hard') {
      // The preview stays private. Nothing shown or heard depends on where it lands.
      state.marker = aimPoint(state.level.thrower, state.aim, THROW.minRange);
      state.live = null;
      chargeTone.set(power / THROW.maxRange, direction);
      return;
    }
    state.marker = state.charged.landing;
    state.live = computeCoverage(state.level.watchers, state.samples, state.walls, [
      { center: state.marker, radius: state.level.cloudRadius },
    ]);
    chargeTone.set((power - THROW.minRange) / Math.max(1, top - THROW.minRange), direction);
  }

  function update(dt: number, now = state.clock + dt): void {
    state.clock += dt;
    state.phaseTime += dt;
    state.shownScore += (state.score - state.shownScore) * Math.min(1, dt * 9);
    if (Math.abs(state.score - state.shownScore) < 0.6) state.shownScore = state.score;
    state.shake = Math.max(0, state.shake - dt * 30);
    state.flash = Math.max(0, state.flash - dt * 2.2);

    for (const p of state.particles) {
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vx *= 1 - Math.min(1, dt * 3.5);
      p.vy *= 1 - Math.min(1, dt * 3.5);
      p.life -= dt;
    }
    state.particles = state.particles.filter((p) => p.life > 0);
    for (const r of state.rings) r.life -= dt;
    state.rings = state.rings.filter((r) => r.life > 0);

    switch (state.phase) {
      case 'intro':
        if (state.phaseTime >= TIMING.intro) {
          setPhase('aim');
          hooks.onAim?.();
          if (state.queued) {
            state.queued = false;
            press(now);
            charge(now);
          }
        }
        break;

      case 'aim': {
        state.timeLeft -= dt;
        const whole = Math.ceil(state.timeLeft);
        if (whole < lastTick && whole <= 3 && whole >= 1) sfx.tick();
        lastTick = whole;
        if (state.timeLeft <= 0) {
          state.timeLeft = 0;
          // Out of time: throw with whatever power is built, or a short lob if the button was never held.
          hooks.onTimeUp?.();
          fire(state.charged ?? computeThrow(state.level.thrower, aimPoint(state.level.thrower, state.aim, 420), state.walls, THROW));
        } else if (state.charging) charge(now);
        break;
      }

      case 'flight': {
        const flight = state.flight;
        if (!flight) break;
        state.canister = flightPose(flight, state.phaseTime).point;
        const first = flight.impacts[state.bouncesHeard]?.at ?? flight.duration;
        while (state.bouncesHeard < flight.impacts.length) {
          const hit = flight.impacts[state.bouncesHeard];
          if (state.phaseTime < hit.at) break;
          const index = state.bouncesHeard++;
          if (hit.at === first) sfx.bounce(index, hit.strength);
          else sfx.bounce(index, hit.strength, hit.at-first);
          burst(hit.point, 14, 690 * hit.strength, COLOR.amber, 3.5, hit.normal);
          state.rings.push({ ...hit.point, life: 0.23, max: 0.23, from: 5, to: 50, color: COLOR.amber });
          state.shake = Math.max(state.shake, 5 * hit.strength);
        }
        if (state.phaseTime >= flight.duration) land(flight.duration-first);
        break;
      }

      case 'reveal': {
        if (!state.resolution) break;
        const { coverage, runners, result, cloud } = state.resolution;
        // Usually exactly one event is due. During catch-up, give the
        // audio clock the real intervals instead of stacking attacks.
        const count = Math.min(6, coverage.cloud);
        const blockAt = () => state.blocksHeard < count ?
          TIMING.sweepStart + TIMING.sweepLength*(state.blocksHeard+1)/count : Infinity;
        const goAt = TIMING.runStart-0.35;
        const first = Math.min(blockAt(), goPlayed ? Infinity : goAt,
          runners[outcomesPlayed]?.eventAt ?? TIMING.reveal);
        while (state.phaseTime >= blockAt()) {
          sfx.block(state.blocksHeard, blockAt()-first);
          state.blocksHeard++;
        }
        if (!goPlayed && state.phaseTime >= goAt) {
          goPlayed = true;
          sfx.go(goAt-first);
        }
        while (outcomesPlayed < runners.length && state.phaseTime >= runners[outcomesPlayed].eventAt) {
          const { exposure, position, eventAt } = runners[outcomesPlayed];
          const last = outcomesPlayed === runners.length - 1;
          const color = exposure ? COLOR.coral : COLOR.mint;
          state.rings.push({ ...position, life: 0.32, max: 0.32, from: 10, to: last ? 74 : 43, color });
          const play = exposure ? sfx.spotted : sfx.safe;
          if (eventAt === first) play(outcomesPlayed);
          else play(outcomesPlayed, eventAt-first);
          if (exposure) {
            burst(position, 10, 215, color, 3.2);
            state.shake = last ? 5 : 2;
          } else {
            if (last) {
              const rare = result.grade === 3 && result.bounces >= 2;
              burst(state.level.crossing.b, 32, 400, rare ? COLOR.amber : color, 4);
              if (rare) {
                for (const runner of runners) burst(runner.position, 9, 480, COLOR.amber, 4);
                sfx.encore(eventAt-first);
              }
            }
          }
          outcomesPlayed++;
        }
        if (state.phaseTime >= TIMING.reveal) {
          state.results.push(result);
          state.score += result.points;
          sfx.result(result.grade, TIMING.reveal-first);
          if (result.grade === 3) {
            // Perfect cover: make it feel like one.
            state.flash = 0.55;
            state.shake = 12;
            const c = cloud.center;
            state.rings.push({ x: c.x, y: c.y, life: 0.8, max: 0.8, from: cloud.radius, to: cloud.radius * 3.2, color: COLOR.mint });
            burst(c, 46, 620, COLOR.mint, 4.5);
            const { b } = state.level.crossing;
            burst(b, 30, 380, COLOR.cyan, 3.5);
          }
          hooks.onResult?.(result);
          setPhase('result');
        }
        break;
      }

      case 'result':
        if (state.phaseTime >= TIMING.result) {
          if (state.roundIndex + 1 < state.run.length) {
            loadRound(state.roundIndex + 1);
            setPhase('intro');
            hooks.onRound?.(state.roundIndex, state.level);
          } else {
            setPhase('summary');
            hooks.onSummary?.(state.results, state.score);
          }
        }
        break;

      default:
        break;
    }
  }

  function pointer(world: Vec): void {
    state.aim = world;
    state.aimed = true;
    if (state.phase === 'aim' || state.phase === 'intro') refreshPreview();
  }

  function start(mode: RunMode = 'normal'): void {
    state.mode = mode;
    state.results = [];
    state.score = 0;
    state.shownScore = 0;
    state.particles = [];
    state.rings = [];
    state.run = newRun(options);
    loadRound(0);
    setPhase('intro');
    sfx.start();
    hooks.onRound?.(0, state.level);
  }

  function reset(): void {
    state.results = [];
    state.score = 0;
    state.shownScore = 0;
    state.aimed = false;
    state.mode = 'normal';
    chargeTone.stop();
    state.run = newRun(options);
    loadRound(0);
    setPhase('attract');
  }

  loadRound(0);

  return { state, update, pointer, press, release, cancel, start, reset, totalRounds: options.maps?.length || RUN_TIERS.length };
}
