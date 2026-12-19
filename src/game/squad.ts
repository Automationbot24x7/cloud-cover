import { laneCover, padPosition, type Runner, type RoundResolution } from '../core/resolution';
import type { Segment, SightLine } from '../core/types';
import { SQUAD_SIZE, TIMING, type GameState } from './state';

/** Where one squad member is this frame, in world units. */
export interface SquadPose {
  x: number;
  y: number;
  /** Heading in radians (0 = +x), the direction the runner faces. */
  heading: number;
  cover: ReturnType<typeof laneCover>;
  spotted: boolean;
  exposure: SightLine | null;
  sinceSpotted: number;
  /** Only the latest tag speaks. Its badge sits beside the lane. */
  outLabel: boolean;
  alpha: number;
  /** Height of a celebration hop, world units (0 when standing). */
  hop: number;
  running: boolean;
  stride: number;
  cheer: number;
  glance: number;
  tumble: number;
  ready: number;
  last: boolean;
  /** True once a runner who made it has reached the far pad. */
  arrived: boolean;
}

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Positions of the five squad members for the current frame (same timing as the 2D renderer). */
export function squadPoses(state: GameState, spread = 1): SquadPose[] {
  const elapsed = state.phase === 'reveal' ? state.phaseTime : TIMING.reveal + state.phaseTime;
  return posesAt(state.level.crossing, state.resolution?.runners, elapsed, spread, state.resolution);
}

export function posesAt(crossing: Segment, runners: Runner[] | undefined, elapsed: number, spread = 1, round?: RoundResolution | null): SquadPose[] {
  const { a, b } = crossing;
  const heading = Math.atan2(b.y - a.y, b.x - a.x);
  return Array.from({ length: SQUAD_SIZE }, (_, i) => {
    const start = padPosition(crossing, i, false, spread);
    const runner = runners?.[i];
    const done = !!runner && elapsed >= runner.eventAt;
    const exposure = done ? runner.exposure : null;
    // A push off the line, then carry speed to the actual event. Easing out
    // over the full run made the figure look stationary before it was scored.
    const t = runner ? clamp01((elapsed - runner.start) / (runner.eventAt - runner.start)) : 0;
    const progress = t * (0.8 + 0.2 * t);
    const last = !!runners && i === SQUAD_SIZE - 1 && elapsed >= runners[i - 1].eventAt && !done;
    const target = runner?.position ?? start;
    const sinceSpotted = done && exposure ? elapsed - runner.eventAt : -1;
    const final = runners?.[SQUAD_SIZE - 1];
    const party = final && !final.exposure ? elapsed - final.eventAt : -1;
    const arrival = done && !exposure ? elapsed - runner.eventAt : -1;
    const jump = (time: number, duration: number) => Math.sin(Math.PI * clamp01(time / duration));
    const hop = party >= 0
      ? 32 * jump(party, 0.28) + 11 * jump(party - 0.28, 0.15)
      : 14 * jump(arrival, 0.22);
    const travel = Math.hypot(target.x - start.x, target.y - start.y) * progress;
    const point = done ? target : {
      x: start.x + (target.x - start.x) * progress,
      y: start.y + (target.y - start.y) * progress,
    };
    return {
      ...point,
      cover: exposure ? 'exposed' : round && progress && !done ? laneCover(crossing, round, point) : 'pad',
      heading, exposure, sinceSpotted,
      outLabel: sinceSpotted >= 0 && sinceSpotted < 0.48 && elapsed < (runners?.[i + 1]?.eventAt ?? Infinity),
      spotted: !!exposure,
      alpha: exposure ? Math.max(0.35, 1 - sinceSpotted * 1.2) : 1,
      hop,
      last,
      cheer: arrival < 0 ? 0 : Math.min(1, arrival * 8) * (1 + 0.15 * Math.sin(elapsed * 9 + i)),
      glance: !done && !progress ? 0.46 * Math.sin(elapsed * 5 + i * 1.9) : 0,
      tumble: clamp01(sinceSpotted / 0.38),
      stride: done ? 0 : Math.sin(travel / 11),
      ready: runner && elapsed < runner.start ? clamp01(1 - (runner.start - elapsed) / 0.15) : 0,
      running: progress > 0 && !done,
      arrived: done && !exposure,
    };
  });
}

export const CRESTS = ['#ff4d68', '#70ffda', '#ff81e6', '#c4f943', '#a893ff'];
