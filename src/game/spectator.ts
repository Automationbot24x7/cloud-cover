import { posesAt } from './squad';
import { TIMING } from './state';
import type { Coverage, Vec } from '../core/types';
import { computeCoverage, crossingSamples } from '../core/vision';
import { COLOR, drawFlight } from './render';
import { ARENA, WORLD, wallsOf, type Level } from './levels';
import type { LiveView } from './live';


/** Draw a top-down spectator view of the current level and live run state. */
export function drawSpectator(ctx: CanvasRenderingContext2D, level: Level, view: LiveView, clock: number) {
  ctx.clearRect(0, 0, WORLD.w, WORLD.h);
  drawBackdrop(ctx, clock);
  drawCrossing(ctx, level, clock);
  drawFans(ctx, spectatorCoverage(level, view));
  drawBlocks(ctx, level);
  drawThrower(ctx, level.thrower);
  drawWatchers(ctx, level.watchers, clock);
  if (view.cloud) drawCloud(ctx, view.cloud.center, view.cloud.radius, clock);
  const poses = spectatorPoses(level, view, Date.now());
  drawSquad(ctx, poses);
  if (view.status === 'flying' && view.flight) {
    drawFlight(ctx, view.flight, (view.elapsed ?? 0) + (view.cloud ? view.flight.duration : 0));
  } else if (view.status === 'aiming' && view.charging && view.marker) {
    drawMarker(ctx, view.marker, level.cloudRadius, clock);
  } else if (view.status === 'flying' && view.marker) {
    drawCanister(ctx, view.marker);
  }
  return poses;
}

function drawBackdrop(ctx: CanvasRenderingContext2D, clock: number): void {
  const gradient = ctx.createLinearGradient(0, 0, 0, WORLD.h);
  gradient.addColorStop(0, COLOR.bgTop);
  gradient.addColorStop(1, COLOR.bgBottom);
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, WORLD.w, WORLD.h);
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(ARENA.x, ARENA.y, ARENA.w, ARENA.h, 8);
  ctx.clip();
  ctx.fillStyle = 'rgba(25, 167, 255, 0.035)';
  ctx.fillRect(ARENA.x, ARENA.y, ARENA.w, ARENA.h);
  ctx.strokeStyle = COLOR.grid;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = ARENA.x; x <= ARENA.x + ARENA.w; x += 50) {
    ctx.moveTo(x, ARENA.y);
    ctx.lineTo(x, ARENA.y + ARENA.h);
  }
  for (let y = ARENA.y; y <= ARENA.y + ARENA.h; y += 50) {
    ctx.moveTo(ARENA.x, y);
    ctx.lineTo(ARENA.x + ARENA.w, y);
  }
  ctx.stroke();
  const glow = ctx.createRadialGradient(WORLD.w / 2, WORLD.h / 2, 30, WORLD.w / 2, WORLD.h / 2, 900);
  glow.addColorStop(0, `rgba(40, 110, 200, ${0.1 + 0.025 * Math.sin(clock)})`);
  glow.addColorStop(1, 'rgba(40, 110, 200, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(ARENA.x, ARENA.y, ARENA.w, ARENA.h);
  ctx.restore();
  ctx.strokeStyle = COLOR.arenaEdge;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.roundRect(ARENA.x, ARENA.y, ARENA.w, ARENA.h, 8);
  ctx.stroke();
}

function drawCrossing(ctx: CanvasRenderingContext2D, level: Level, clock: number): void {
  const { a, b } = level.crossing;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = Math.hypot(dx, dy) || 1;
  ctx.save();
  ctx.translate(a.x, a.y);
  ctx.rotate(Math.atan2(dy, dx));
  ctx.fillStyle = 'rgba(25, 167, 255, 0.10)';
  ctx.fillRect(0, -30, length, 60);
  ctx.strokeStyle = 'rgba(127, 224, 255, 0.48)';
  ctx.lineWidth = 2;
  ctx.setLineDash([10, 10]);
  ctx.beginPath();
  ctx.moveTo(0, -30);
  ctx.lineTo(length, -30);
  ctx.moveTo(0, 30);
  ctx.lineTo(length, 30);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.strokeStyle = 'rgba(127, 224, 255, 0.48)';
  ctx.lineWidth = 3;
  for (let x = (clock * 40) % 46; x < length - 10; x += 46) {
    ctx.beginPath();
    ctx.moveTo(x - 7, -9);
    ctx.lineTo(x + 5, 0);
    ctx.lineTo(x - 7, 9);
    ctx.stroke();
  }
  for (const x of [-70, length + 4]) {
    ctx.fillStyle = 'rgba(25, 167, 255, 0.12)';
    ctx.strokeStyle = 'rgba(127, 224, 255, 0.7)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(x, -42, 66, 84, 9);
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();
}

/** Before landing the board follows the same marker and inset samples as the game. */
export function spectatorCoverage(level: Level, view: LiveView): Coverage {
  if (view.resolution) return view.resolution.coverage;
  const cloud = view.cloud ?? (view.charging && view.marker ? { center: view.marker, radius: level.cloudRadius } : null);
  return computeCoverage(level.watchers, crossingSamples(level), wallsOf(level), cloud ? [cloud] : []);
}

function drawFans(ctx: CanvasRenderingContext2D, coverage: Coverage): void {
  ctx.save();
  ctx.lineWidth = 2;
  for (const line of coverage.lines) {
    if (line.state === 'wall') continue;
    ctx.strokeStyle = line.state === 'open' ? 'rgba(255, 90, 106, 0.55)' : 'rgba(61, 242, 180, 0.45)';
    ctx.beginPath();
    ctx.moveTo(line.from.x, line.from.y);
    ctx.lineTo(line.end.x, line.end.y);
    ctx.stroke();
  }
  ctx.restore();
}

function drawBlocks(ctx: CanvasRenderingContext2D, level: Level): void {
  for (const block of level.blocks) {
    ctx.beginPath();
    block.forEach((point, index) => {
      if (index === 0) ctx.moveTo(point.x + 10, point.y + 13);
      else ctx.lineTo(point.x + 10, point.y + 13);
    });
    ctx.closePath();
    ctx.fillStyle = COLOR.blockShadow;
    ctx.fill();
  }
  for (const block of level.blocks) {
    let minY = Infinity;
    let maxY = -Infinity;
    for (const point of block) {
      minY = Math.min(minY, point.y);
      maxY = Math.max(maxY, point.y);
    }
    const gradient = ctx.createLinearGradient(0, minY, 0, maxY);
    gradient.addColorStop(0, COLOR.blockTop);
    gradient.addColorStop(1, COLOR.blockBottom);
    ctx.beginPath();
    block.forEach((point, index) => (index === 0 ? ctx.moveTo(point.x, point.y) : ctx.lineTo(point.x, point.y)));
    ctx.closePath();
    ctx.fillStyle = gradient;
    ctx.fill();
    ctx.strokeStyle = COLOR.blockEdge;
    ctx.globalAlpha = 0.78;
    ctx.lineWidth = 3;
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
}

function drawThrower(ctx: CanvasRenderingContext2D, point: Vec): void {
  ctx.save();
  ctx.fillStyle = 'rgba(2, 8, 20, 0.55)';
  ctx.beginPath();
  ctx.ellipse(point.x, point.y + 12, 24, 10, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = COLOR.blue;
  ctx.strokeStyle = COLOR.white;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(point.x, point.y, 15, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = COLOR.white;
  ctx.beginPath();
  ctx.arc(point.x, point.y - 3, 5, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawWatchers(ctx: CanvasRenderingContext2D, watchers: Vec[], clock: number): void {
  for (let i = 0; i < watchers.length; i++) {
    const point = watchers[i];
    const pulse = 1 + 0.12 * Math.sin(clock * 3 + i);
    ctx.fillStyle = 'rgba(255, 90, 106, 0.18)';
    ctx.beginPath();
    ctx.arc(point.x, point.y, 29 * pulse, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = COLOR.coral;
    ctx.strokeStyle = COLOR.white;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(point.x, point.y, 13, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
}

export function spectatorPoses(level: Level, view: LiveView, now: number) {
  const elapsed = view.lastResult ? TIMING.reveal : view.elapsed ?? (now - view.landedAt) / 1000;
  return posesAt(level.crossing, view.resolution?.runners, elapsed);
}

function drawSquad(ctx: CanvasRenderingContext2D, poses: ReturnType<typeof spectatorPoses>): void {
  for (const point of poses) {
    if (point.exposure) {
      ctx.strokeStyle = COLOR.coral;
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(point.exposure.from.x, point.exposure.from.y);
      ctx.lineTo(point.x, point.y);
      ctx.stroke();
    }
    ctx.fillStyle = point.spotted ? COLOR.coral : point.arrived ? COLOR.mint : COLOR.cyan;
    ctx.strokeStyle = 'rgba(4, 12, 28, 0.9)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(point.x, point.y - point.hop * 0.56, point.last ? 17 : 11, 0, Math.PI * 2);
    if (point.last) ctx.strokeStyle = COLOR.white;
    ctx.fill();
    ctx.stroke();
    if (point.outLabel) {
      ctx.save();
      if (Math.abs(Math.sin(point.heading)) > 0.6) ctx.translate(-67, 25);
      ctx.font = '800 32px "Barlow Condensed", sans-serif';
      ctx.textAlign = 'center';
      ctx.strokeText('OUT', point.x, point.y - 28 - point.sinceSpotted * 62);
      ctx.fillText('OUT', point.x, point.y - 28 - point.sinceSpotted * 62);
      ctx.restore();
    }
  }
}

function drawCloud(ctx: CanvasRenderingContext2D, center: Vec, radius: number, clock: number): void {
  const size = radius * (1 + 0.025 * Math.sin(clock * 1.8));
  const cloud = ctx.createRadialGradient(center.x - size * 0.25, center.y - size * 0.3, size * 0.08, center.x, center.y, size);
  cloud.addColorStop(0, 'rgba(244, 249, 255, 0.86)');
  cloud.addColorStop(0.62, 'rgba(210, 230, 255, 0.64)');
  cloud.addColorStop(1, 'rgba(127, 224, 255, 0.08)');
  ctx.fillStyle = cloud;
  ctx.beginPath();
  ctx.arc(center.x, center.y, size, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = 'rgba(244, 249, 255, 0.42)';
  ctx.lineWidth = 2;
  ctx.stroke();
}

function drawMarker(ctx: CanvasRenderingContext2D, center: Vec, radius: number, clock: number): void {
  ctx.save();
  ctx.strokeStyle = COLOR.cyan;
  ctx.lineWidth = 3;
  ctx.setLineDash([12, 9]);
  ctx.beginPath();
  ctx.arc(center.x, center.y, radius, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.strokeStyle = `rgba(127, 224, 255, ${0.45 + 0.25 * Math.sin(clock * 4)})`;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(center.x, center.y, radius + 10, 0, Math.PI * 2);
  ctx.stroke();
  ctx.fillStyle = COLOR.white;
  ctx.beginPath();
  ctx.arc(center.x, center.y, 5, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

/** Draws the moving canister while it is in flight. */
function drawCanister(ctx: CanvasRenderingContext2D, center: Vec): void {
  ctx.fillStyle = COLOR.amber;
  ctx.strokeStyle = COLOR.white;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(center.x, center.y, 13, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
}
