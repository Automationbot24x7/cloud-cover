import { HARD_SPEED_POINTS, releaseWindow, windowBonusFor, type WindowCourse } from './hard';
import type { Cloud, Coverage, RunMode, Segment, SightLine, ThrowOptions, ThrowResult, Vec } from './types';
import { CHECK_SAMPLES, computeCoverage, crossingSamples } from './vision';

export const SQUAD_SIZE = 5;
export const PRO_MULTIPLIER = 1.5;
export const RUN_START = 0.95;
export const RUN_LENGTH = 0.73;
export const RUN_GAP = 0.135;
const FINAL_BEAT = 0.12;
export const REVEAL_SECONDS = RUN_START + RUN_LENGTH + (SQUAD_SIZE - 1) * RUN_GAP + FINAL_BEAT + 0.44;

/** 0 exposed, 1 thin cover, 2 covered, 3 perfect cover. */
export type Grade = 0 | 1 | 2 | 3;

export interface RoundResult {
  levelId: string;
  ratio: number;
  grade: Grade;
  points: number;
  basePoints: number;
  timeBonus: number;
  styleBonus: number;
  saved: number;
  bounces: number;
  /** Scored as the pro round (points multiplied). */
  pro: boolean;
  /** Set on Hard results only. A missing mode is Normal. */
  mode?: RunMode;
  /** Hard only. Whole ms of the release window, never capped. */
  windowMs?: number;
  /** Hard only. Window points before the final multiplier. */
  windowBonus?: number;
}

export interface Runner {
  start: number;
  /** Seconds after landing when the runner arrives or is spotted. */
  eventAt: number;
  position: Vec;
  /** The actual scored line that caught this runner. Null means safe. */
  exposure: SightLine | null;
}

export interface RoundResolution {
  thrown: ThrowResult;
  cloud: Cloud;
  coverage: Coverage;
  runners: Runner[];
  result: RoundResult;
}

export function gradeFor(ratio: number): Grade {
  if (ratio === 1) return 3;
  if (ratio >= 0.7) return 2;
  if (ratio >= 0.35) return 1;
  return 0;
}

export const GRADE_LABEL: Record<Grade, string> = {
  0: 'EXPOSED',
  1: 'THIN COVER',
  2: 'COVERED',
  3: 'PERFECT COVER',
};

const FORMATION = [[16, -19], [16, 19], [54, -38], [54, 0], [54, 38]];

/** Sample the scored lane under a moving runner. An open view from even one
 * watcher wins over any number of blocked views. The pads are outside play. */
export function laneCover({ a, b }: Segment, round: RoundResolution, point: Vec) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const along = (point.x - a.x) * dx + (point.y - a.y) * dy;
  if (along < 0 || along > dx * dx + dy * dy) return 'pad';
  const { lines } = round.coverage;
  if (!lines.length) return 'clear';
  const first = lines[0].to, last = lines[CHECK_SAMPLES - 1].to;
  const span = (last.x - first.x) * dx + (last.y - first.y) * dy;
  const t = ((point.x - first.x) * dx + (point.y - first.y) * dy) / (span || 1);
  const sample = Math.round(Math.max(0, Math.min(1, t)) * (CHECK_SAMPLES - 1));
  let screened = false;
  for (let i = sample; i < lines.length; i += CHECK_SAMPLES) {
    if (lines[i].state === 'open') return 'exposed';
    if (lines[i].state === 'cloud') screened = true;
  }
  if (!screened) return 'clear';
  const { center, radius } = round.cloud;
  return Math.hypot(point.x - center.x, point.y - center.y) <= radius ? 'inside' : 'behind';
}

export function padPosition({ a, b }: Segment, index: number, finish: boolean, spread = 1): Vec {
  const [back, side] = FORMATION[index];
  const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const ux = (b.x - a.x) / len;
  const uy = (b.y - a.y) / len;
  const pad = finish ? b : a;
  const along = finish ? back : -back;
  return {
    x: pad.x + (ux * along - uy * side) * spread,
    y: pad.y + (uy * along + ux * side) * spread,
  };
}

/** Only full cover earns the second bank bonus. Further contacts
 * count towards the chain, never towards an unlimited style score. */
export function scoreThrow(ratio: number, bounces: number, timeShare: number, pro: boolean) {
  const basePoints = Math.round(ratio * 800);
  const timeBonus = ratio >= 0.5 ? Math.round(200 * Math.max(0, Math.min(1, timeShare))) : 0;
  const styleBonus = ratio >= 0.7 ? 75 * Math.min(bounces, ratio === 1 ? 2 : 1) : 0;
  const points = Math.round((basePoints + timeBonus + styleBonus) * (pro ? PRO_MULTIPLIER : 1));
  return { basePoints, timeBonus, styleBonus, points };
}

/** Return the Hard score parts. No bank points, and the window pays 4 points per ms up to 320. */
export function scoreHardThrow(ratio: number, timeShare: number, windowMs: number, pro: boolean) {
  const basePoints = Math.round(800 * ratio);
  const timeBonus = ratio >= 0.5 ? Math.round(HARD_SPEED_POINTS * Math.max(0, Math.min(1, timeShare))) : 0;
  const windowBonus = windowBonusFor(windowMs);
  const points = Math.round((basePoints + windowBonus + timeBonus) * (pro ? PRO_MULTIPLIER : 1));
  return { basePoints, timeBonus, styleBonus: 0, windowBonus, points };
}

interface Course {
  id: string;
  crossing: Segment;
  watchers: Vec[];
  cloudRadius: number;
  seconds: number;
}

/** Return true when a course carries the thrower a release window is measured from. */
function hasThrower(level: Course & Partial<WindowCourse>): level is Course & WindowCourse {
  return level.thrower !== undefined;
}

/** Return the real landing, lines, runners and score. Normal unless Hard is given with the throw options. */
export function resolveRound(
  level: Course, walls: Segment[], thrown: ThrowResult, timeLeft: number, pro: boolean,
): RoundResolution;
export function resolveRound(
  level: Course & WindowCourse, walls: Segment[], thrown: ThrowResult, timeLeft: number, pro: boolean,
  mode: RunMode, options: ThrowOptions,
): RoundResolution;
export function resolveRound(
  level: Course & Partial<WindowCourse>, walls: Segment[], thrown: ThrowResult, timeLeft: number, pro: boolean,
  mode: RunMode = 'normal', options?: ThrowOptions,
): RoundResolution {
  const cloud = { center: thrown.landing, radius: level.cloudRadius };
  const samples = crossingSamples(level);
  const coverage = computeCoverage(level.watchers, samples, walls, [cloud]);
  const { ratio, open } = coverage;
  // Multiple watchers can see the same sample. Keep one real source per exposed point,
  // then space the falls along the crossing without moving them off those points.
  const visible = new Map<Vec, SightLine>();
  for (const line of coverage.lines) {
    if (line.state === 'open') visible.set(line.to, line);
  }
  const exposed = samples.filter(p => visible.has(p));
  const saved = open === 0 ? SQUAD_SIZE : Math.min(SQUAD_SIZE - 1, Math.round(SQUAD_SIZE * ratio));
  const runners = Array.from({ length: SQUAD_SIZE }, (_, i): Runner => {
    const start = RUN_START + i * RUN_GAP;
    const eventAt = start + RUN_LENGTH + (i === SQUAD_SIZE - 1 ? FINAL_BEAT : 0);
    if (i < saved) {
      return { start, eventAt, position: padPosition(level.crossing, i, true), exposure: null };
    }
    const index = Math.floor((i - saved + 0.5) * exposed.length / (SQUAD_SIZE - saved));
    const position = exposed[index];
    return { start, eventAt, position, exposure: visible.get(position)! };
  });

  const common = { levelId: level.id, ratio, grade: gradeFor(ratio), saved, pro, bounces: thrown.bounces };
  if (mode !== 'hard') {
    const result = { ...common, ...scoreThrow(ratio, thrown.bounces, timeLeft / level.seconds, pro) };
    return { thrown, cloud, coverage, runners, result };
  }
  const windowMs = options && hasThrower(level) ? releaseWindow(level, walls, thrown, coverage, timeLeft, options).windowMs : 0;
  const share = level.seconds > 0 ? timeLeft / level.seconds : 0;
  const result: RoundResult = { ...common, mode, windowMs, ...scoreHardThrow(ratio, share, windowMs, pro) };
  return { thrown, cloud, coverage, runners, result };
}
