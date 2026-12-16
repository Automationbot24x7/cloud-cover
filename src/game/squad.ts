import { padPosition, type Runner } from '../core/resolution';
import type { Segment, SightLine } from '../core/types';
import { SQUAD_SIZE, TIMING, type GameState } from './state';

/** Where one squad member is this frame, in world units. */
export interface SquadPose {
  x: number;
  y: number;
  /** Heading in radians (0 = +x), the direction the runner faces. */
  heading: number;
  spotted: boolean;
  exposure: SightLine | null;
  sinceSpotted: number;
  alpha: number;
  /** Height of a celebration hop, world units (0 when standing). */
  hop: number;
  running: boolean;
  /** True once a runner who made it has reached the far pad. */
  arrived: boolean;
}

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
const easeOutCubic = (t: number): number => 1 - Math.pow(1 - clamp01(t), 3);

/** Positions of the five squad members for the current frame (same timing as the 2D renderer). */
export function squadPoses(state: GameState, spread = 1): SquadPose[] {
  const elapsed = state.phase === 'reveal' ? state.phaseTime : TIMING.reveal + state.phaseTime;
  return posesAt(state.level.crossing, state.resolution?.runners, elapsed, spread);
}

export function posesAt(crossing: Segment, runners: Runner[] | undefined, elapsed: number, spread = 1): SquadPose[] {
  const { a, b } = crossing;
  const heading = Math.atan2(b.y - a.y, b.x - a.x);
  return Array.from({ length: SQUAD_SIZE }, (_, i) => {
    const start = padPosition(crossing, i, false, spread);
    const runner = runners?.[i];
    const done = !!runner && elapsed >= runner.eventAt;
    const exposure = done ? runner.exposure : null;
    const progress = runner ? easeOutCubic((elapsed - runner.start) / (runner.eventAt - runner.start)) : 0;
    const target = runner?.position ?? start;
    const sinceSpotted = done && exposure ? elapsed - runner.eventAt : -1;
    const hopTime = done && !exposure ? elapsed - runner.eventAt - TIMING.runLength * 0.15 : 0;
    return {
      x: done ? target.x : start.x + (target.x - start.x) * progress,
      y: done ? target.y : start.y + (target.y - start.y) * progress,
      heading, exposure, sinceSpotted,
      spotted: !!exposure,
      alpha: exposure ? Math.max(0.35, 1 - sinceSpotted * 1.2) : 1,
      hop: hopTime > 0 ? Math.abs(Math.sin(hopTime * 9 + i)) * 14 * Math.max(0, 1 - hopTime / 1.6) : 0,
      running: progress > 0 && !done,
      arrived: done && !exposure,
    };
  });
}
