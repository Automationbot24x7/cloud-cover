import type { Cloud, Coverage, Segment, SightLine, ThrowResult, Vec } from './types';
import { computeCoverage, crossingSamples } from './vision';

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

const FORMATION = [[19, -15], [19, 15], [51, -30], [51, 0], [51, 30]];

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

interface Course {
  id: string;
  crossing: Segment;
  watchers: Vec[];
  cloudRadius: number;
  seconds: number;
}

export function resolveRound(
  level: Course, walls: Segment[], thrown: ThrowResult, timeLeft: number, pro: boolean,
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

  const result = {
    levelId: level.id, ratio, grade: gradeFor(ratio), saved, pro, bounces: thrown.bounces,
    ...scoreThrow(ratio, thrown.bounces, timeLeft / level.seconds, pro),
  };
  return { thrown, cloud, coverage, runners, result };
}
