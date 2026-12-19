import { flightPose } from '../core/flight';
import { aimPoint, computeThrow } from '../core/throw';
import { computeCoverage, crossingSamples } from '../core/vision';
import { createGame, makePuffs } from './game';
import { THROW, wallsOf, type Level } from './levels';
import type { LiveView } from './live';
import { renderWorld } from './render';
import { isProRound } from './run';
import { posesAt } from './squad';
import { TIMING, type GameState } from './state';

export function spectatorCoverage(level: Level, view: LiveView) {
  if (view.resolution) return view.resolution.coverage;
  const cloud = view.cloud ?? (view.charging && view.marker ? { center: view.marker, radius: level.cloudRadius } : null);
  return computeCoverage(level.watchers, crossingSamples(level), wallsOf(level), cloud ? [cloud] : []);
}

export function spectatorPoses(level: Level, view: LiveView, now: number) {
  const elapsed = view.lastResult ? TIMING.reveal : view.elapsed ?? (now - view.landedAt) / 1000;
  return posesAt(level.crossing, view.resolution?.runners, elapsed, 1, view.resolution);
}

// Use the same lightweight arena as safe mode. The board owns no timer,
// physics steps, game hooks or audio. Only the player's clock advances play.
let scene: GameState | undefined;
export function drawSpectator(ctx: CanvasRenderingContext2D, level: Level, view: LiveView, clock: number, reduced = false) {
  if (scene?.level !== level) scene = createGame({}, { maps: [level] }).state;
  const s = scene;
  s.clock = clock;
  s.roundIndex = view.roundIndex ?? 0;
  s.pro = isProRound(s.roundIndex, view.roundTotal);
  s.phase = view.status === 'intro' ? 'intro' : view.status === 'aiming' ? 'aim' :
    view.status === 'flying' ? 'flight' : view.status === 'crossing' ? 'reveal' : 'result';
  s.phaseTime = view.elapsed ?? Math.max(0, (Date.now() - view.landedAt) / 1000);
  s.flight = view.flight;
  if (s.resolution !== view.resolution) {
    s.resolution = view.resolution;
    const p = view.resolution?.cloud.center;
    s.puffs = p ? makePuffs(level.cloudRadius, s.roundIndex * 977 + Math.round(p.x * 3 + p.y)) : [];
  }
  const sample = view.sample;
  s.charging = view.charging;
  s.live = view.charging ? spectatorCoverage(level, view) : null;
  if (sample && s.aim !== sample.aim) {
    s.aim = sample.aim;
    s.charge = sample.charge;
    s.chargeDir = sample.direction;
    s.marker = view.marker ?? level.thrower;
    const o = level.thrower;
    const path = (range: number) => computeThrow(o, aimPoint(o, s.aim, range), s.walls, THROW);
    s.preview = path(THROW.maxRange);
    s.charged = !s.charging ? null : s.charge >= s.preview.length ? s.preview : path(s.charge);
  }
  renderWorld(ctx, s, reduced, false, true);
  // The queue can trace a fast bank. Reveal the route only as the
  // capsule travels it, never the rest of the prediction.
  if (s.flight && s.phase === 'flight') {
    ctx.save();
    ctx.lineJoin = 'round';
    const current = flightPose(s.flight, s.phaseTime);
    const src = s.flight.legs[0].from;
    ctx.beginPath();
    ctx.moveTo(src.x,src.y);
    for (const leg of s.flight.legs) {
      if (leg.end > s.phaseTime) break;
      ctx.lineTo(leg.to.x,leg.to.y);
    }
    ctx.lineTo(current.point.x,current.point.y);
    ctx.globalAlpha = 0.78;
    ctx.strokeStyle = '#072953';
    ctx.lineWidth = 8;
    ctx.stroke();
    ctx.strokeStyle = '#23ecff';
    ctx.lineWidth = 4;
    ctx.stroke();
    for (const hit of s.flight.impacts) {
      if (hit.at > s.phaseTime) break;
      ctx.beginPath();
      ctx.arc(hit.point.x,hit.point.y,10,0,Math.PI*2);
      ctx.fillStyle = '#ffce42';
      ctx.fill();
      ctx.strokeStyle = '#082455';
      ctx.stroke();
    }
    ctx.restore();
  }
  return spectatorPoses(level, view, Date.now());
}
