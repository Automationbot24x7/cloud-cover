import { REVEAL_SECONDS, RUN_LENGTH, RUN_START, type RoundResolution, type RoundResult } from '../core/resolution';
export { SQUAD_SIZE, type Grade, type RoundResult } from '../core/resolution';
import type { Flight } from '../core/flight';
import type { Coverage, RunMode, Segment, ThrowResult, Vec } from '../core/types';
import { THROW, type Level } from './levels';

export type Phase = 'attract' | 'intro' | 'aim' | 'flight' | 'reveal' | 'result' | 'summary';

export interface Puff {
  dx: number;
  dy: number;
  r: number;
  phase: number;
  /** Seconds after landing before this puff starts to swell. */
  delay: number;
  /** Which smoke sprite to draw (0 or 1). */
  sprite: number;
  /** Starting rotation and slow spin, radians and radians per second. */
  angle: number;
  spin: number;
}

export interface Particle {
  x: number;
  y: number;
  spark: boolean;
  vx: number;
  vy: number;
  life: number;
  max: number;
  size: number;
  color: string;
}

export interface Ring {
  x: number;
  y: number;
  life: number;
  max: number;
  from: number;
  to: number;
  color: string;
}

export interface GameState {
  phase: Phase;
  /** Seconds since the current phase began. */
  phaseTime: number;
  /** Seconds since the page loaded. Drives idle animation. */
  clock: number;

  /** The rules of this run. Normal on the title, in the demo and in house play. */
  mode: RunMode;
  roundIndex: number;
  /** The final round of a full run: the hardest map, worth more. */
  pro: boolean;
  /** The six maps of the current run, in order; the last is the Map of the Day. */
  run: Level[];
  level: Level;
  walls: Segment[];
  /** Points along the crossing that the watchers are tested against. */
  samples: Vec[];
  /** Sight lines with no cloud on the field: what the watchers can see right now. */
  baseline: Coverage;

  /** Mouse position in world units. */
  aim: Vec;
  /** True once the player has moved the pointer this round. */
  aimed: boolean;
  /** The longest possible throw in the aimed direction. The charge marker travels along it. */
  preview: ThrowResult;
  /** A press held during the fly-in starts at minimum power when aim opens. */
  queued: boolean;
  /** True while the button is held and power is building. */
  charging: boolean;
  /** Touch point in logical stage coordinates, for keeping the label clear. */
  touch: Vec | null;
  charged: ThrowResult | null;
  /** Current throw distance in world units while charging. */
  charge: number;
  /** +1 while power is rising, -1 while it swings back. */
  chargeDir: 1 | -1;
  /** Where the canister would land if released now. */
  marker: Vec;
  /** While charging: the sight lines as they would be with a cloud at `marker`. */
  live: Coverage | null;
  timeLeft: number;

  thrown: ThrowResult | null;
  flight: Flight | null;
  flightDuration: number;
  bouncesHeard: number;
  canister: Vec;

  resolution: RoundResolution | null;
  puffs: Puff[];
  blocksHeard: number;

  results: RoundResult[];
  score: number;
  /** Score shown in the HUD, eased towards `score`. */
  shownScore: number;

  particles: Particle[];
  rings: Ring[];
  shake: number;
  /** 0..1 white flash over the whole field, for a perfect cover. */
  flash: number;
}

/** World units of throw distance gained per second of holding. */
export { CHARGE_SPEED } from '../core/charge';

/** Seconds each scripted phase lasts. */
/** The live "% hidden" number shows while charging on this many opening maps, then only the ring and beams. */
export const LIVE_READOUT_ROUNDS = 2;

export const TIMING = {
  intro: 1.25,
  bloom: 0.38,
  sweepStart: 0.22,
  sweepLength: 0.75,
  runStart: RUN_START,
  runLength: RUN_LENGTH,
  reveal: REVEAL_SECONDS,
  result: 1.45,
} as const;

/** Return how far the throw is charged. Hard reads the fixed ruler, Normal the aimed route. */
export function pullShare(s: GameState): number {
  return s.charge / (s.mode === 'hard' ? THROW.maxRange : Math.max(1, s.preview.length));
}

export const smooth = (t: number) => {
  const k = Math.max(0, Math.min(1, t));
  return k * k * (3 - 2 * k);
};

export function arrival(s: GameState, delay: number, span: number) {
  return s.phase === 'intro' ? smooth((s.phaseTime - delay) / span) : 1;
}

/** Follow the scored last arrival across the reveal to result transition. */
export function finaleAge(s: GameState) {
  const round = s.resolution;
  if (!s.pro || round?.result.grade !== 3 || (s.phase !== 'reveal' && s.phase !== 'result')) return -1;
  return s.phaseTime + (s.phase === 'result' ? TIMING.reveal : 0) - round.runners.at(-1)!.eventAt;
}

export const finalePush = (s: GameState) => smooth((finaleAge(s) - 0.1) / 1.12);
