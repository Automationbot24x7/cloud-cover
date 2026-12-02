import smokeAUrl from '../assets/smoke-a.png';
import smokeBUrl from '../assets/smoke-b.png';
import type { SightLine, Vec } from '../core/types';
import { ARENA, WORLD } from './levels';
import { SQUAD_SIZE, TIMING, type GameState, LIVE_READOUT_ROUNDS } from './state';

export const COLOR = {
  bgTop: '#06122a',
  bgBottom: '#0c2347',
  grid: 'rgba(130, 180, 255, 0.05)',
  arenaEdge: 'rgba(120, 180, 255, 0.35)',
  blockTop: '#2b4b80',
  blockBottom: '#1f3a68',
  blockEdge: '#6f9fe6',
  blockShadow: 'rgba(2, 8, 20, 0.5)',
  blue: '#19a7ff',
  cyan: '#7fe0ff',
  white: '#f4f9ff',
  coral: '#ff5a6a',
  mint: '#3df2b4',
  amber: '#ffc857',
} as const;

// Generated bitmap art (prompts in art-prompts/). Drawing falls back to flat colour until each image has loaded.
function loadImage(url: string): HTMLImageElement {
  const img = new Image();
  img.decoding = 'async';
  img.src = url;
  return img;
}
const ART = {
  smoke: [loadImage(smokeAUrl), loadImage(smokeBUrl)],
};

/** The flat safe mode's daylight palette: the same sunlit sky-deck as the 3D view, seen from straight above. */
const DAY = {
  skyTop: '#a9cdee',
  skyBottom: '#e4f0fb',
  sand: '#e3d7bf',
  sandEdge: '#d3c5a8',
  tile: 'rgba(70, 64, 52, 0.2)',
  rail: '#f2f5f8',
  railGlass: 'rgba(90, 170, 240, 0.55)',
  slateTop: '#6d798d',
  slateBottom: '#4d586c',
  slateEdge: '#dfe6ee',
  shadow: 'rgba(70, 52, 24, 0.3)',
  ink: '#0b2a55',
  blue: '#1479ff',
  orange: '255, 122, 46',
  green: '#0c9c74',
} as const;

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
const easeOutCubic = (t: number): number => 1 - Math.pow(1 - clamp01(t), 3);
const easeOutBack = (t: number): number => {
  const c = 1.9;
  const x = clamp01(t) - 1;
  return 1 + (c + 1) * x * x * x + c * x * x;
};
const mix = (a: Vec, b: Vec, t: number): Vec => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });

function poly(ctx: CanvasRenderingContext2D, pts: Vec[], dx = 0, dy = 0): void {
  ctx.beginPath();
  pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x + dx, p.y + dy) : ctx.lineTo(p.x + dx, p.y + dy)));
  ctx.closePath();
}

function drawBackdrop(ctx: CanvasRenderingContext2D, clock: number): void {
  const g = ctx.createLinearGradient(0, 0, 0, WORLD.h);
  g.addColorStop(0, DAY.skyTop);
  g.addColorStop(1, DAY.skyBottom);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, WORLD.w, WORLD.h);

  // Slow clouds below the deck: cheap life around the play field.
  for (let i = 0; i < 5; i++) {
    const y = 90 + i * 190 + Math.sin(clock * 0.1 + i * 2.1) * 24;
    const x = ((clock * (7 + i * 3) + i * 520) % (WORLD.w + 900)) - 450;
    const puff = ctx.createRadialGradient(x, y, 20, x, y, 330);
    puff.addColorStop(0, 'rgba(255, 255, 255, 0.75)');
    puff.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = puff;
    ctx.fillRect(x - 330, y - 330, 660, 660);
  }

  // The deck's drop shadow on the clouds.
  ctx.fillStyle = 'rgba(40, 70, 110, 0.18)';
  ctx.beginPath();
  ctx.roundRect(ARENA.x + 14, ARENA.y + 20, ARENA.w, ARENA.h, 10);
  ctx.fill();

  ctx.save();
  ctx.beginPath();
  ctx.roundRect(ARENA.x, ARENA.y, ARENA.w, ARENA.h, 6);
  ctx.clip();
  // Sand tiles, a touch brighter in the middle like a sunlit floor.
  const sand = ctx.createRadialGradient(WORLD.w / 2, WORLD.h / 2, 120, WORLD.w / 2, WORLD.h / 2, 1000);
  sand.addColorStop(0, DAY.sand);
  sand.addColorStop(1, DAY.sandEdge);
  ctx.fillStyle = sand;
  ctx.fillRect(ARENA.x, ARENA.y, ARENA.w, ARENA.h);
  ctx.strokeStyle = DAY.tile;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  for (let x = ARENA.x; x <= ARENA.x + ARENA.w; x += 100) {
    ctx.moveTo(x, ARENA.y);
    ctx.lineTo(x, ARENA.y + ARENA.h);
  }
  for (let y = ARENA.y + 40; y <= ARENA.y + ARENA.h; y += 100) {
    ctx.moveTo(ARENA.x, y);
    ctx.lineTo(ARENA.x + ARENA.w, y);
  }
  ctx.stroke();
  ctx.restore();

  // The glass edge you bank off: a pale rail with a blue glass line inside it.
  ctx.strokeStyle = DAY.rail;
  ctx.lineWidth = 9;
  ctx.beginPath();
  ctx.roundRect(ARENA.x - 3, ARENA.y - 3, ARENA.w + 6, ARENA.h + 6, 8);
  ctx.stroke();
  ctx.strokeStyle = DAY.railGlass;
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.roundRect(ARENA.x + 2, ARENA.y + 2, ARENA.w - 4, ARENA.h - 4, 5);
  ctx.stroke();
}

function drawBlocks(ctx: CanvasRenderingContext2D, state: GameState): void {
  for (const block of state.level.blocks) {
    poly(ctx, block, 12, 16);
    ctx.fillStyle = DAY.shadow;
    ctx.fill();
  }
  for (const block of state.level.blocks) {
    let minY = Infinity;
    let maxY = -Infinity;
    for (const p of block) {
      minY = Math.min(minY, p.y);
      maxY = Math.max(maxY, p.y);
    }
    const g = ctx.createLinearGradient(0, minY, 0, maxY);
    g.addColorStop(0, DAY.slateTop);
    g.addColorStop(1, DAY.slateBottom);
    poly(ctx, block);
    ctx.fillStyle = g;
    ctx.fill();

    // Roof hatching, clipped to the block.
    ctx.save();
    ctx.clip();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.07)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let k = -900; k < 1700; k += 26) {
      ctx.moveTo(k, minY - 10);
      ctx.lineTo(k + (maxY - minY) + 20, maxY + 10);
    }
    ctx.stroke();
    ctx.restore();

    poly(ctx, block);
    ctx.strokeStyle = DAY.slateEdge;
    ctx.globalAlpha = 0.95;
    ctx.lineWidth = 2.5;
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
}

function drawCrossing(ctx: CanvasRenderingContext2D, state: GameState): void {
  const { a, b } = state.level.crossing;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const half = 30;

  ctx.save();
  ctx.translate(a.x, a.y);
  ctx.rotate(Math.atan2(uy, ux));

  ctx.fillStyle = 'rgba(47, 140, 230, 0.3)';
  ctx.fillRect(0, -half, len, half * 2);
  ctx.strokeStyle = 'rgba(20, 100, 200, 0.7)';
  ctx.lineWidth = 2;
  ctx.setLineDash([10, 10]);
  ctx.beginPath();
  ctx.moveTo(0, -half);
  ctx.lineTo(len, -half);
  ctx.moveTo(0, half);
  ctx.lineTo(len, half);
  ctx.stroke();
  ctx.setLineDash([]);

  // Chevrons flowing in the direction the squad will run.
  const gap = 44;
  const offset = (state.clock * 60) % gap;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.95)';
  ctx.lineWidth = 3;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (let x = offset; x < len - 6; x += gap) {
    const fade = Math.min(1, x / 30, (len - x) / 30);
    ctx.globalAlpha = 0.25 + 0.5 * fade;
    ctx.beginPath();
    ctx.moveTo(x - 7, -11);
    ctx.lineTo(x + 5, 0);
    ctx.lineTo(x - 7, 11);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;

  // Safe pads: where the squad waits and where it is headed.
  for (const x0 of [-70, len + 4]) {
    ctx.fillStyle = 'rgba(159, 178, 198, 0.85)';
    ctx.strokeStyle = 'rgba(20, 100, 200, 0.8)';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.roundRect(x0, -44, 66, 88, 10);
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();
}

/** What each watcher can currently see of the crossing, as a translucent fan. */
function drawDangerFans(ctx: CanvasRenderingContext2D, state: GameState, alpha: number): void {
  if (alpha <= 0) return;
  const perWatcher = state.samples.length;
  // While charging, show the view as it would be with the cloud at the marker, so the
  // red fans shrink live and the fan learns cause and effect before letting go.
  const lines = state.charging && state.live ? state.live.lines : state.baseline.lines;
  if (state.charging && state.live) drawLiveBlocked(ctx, state, alpha);
  for (let w = 0; w < state.level.watchers.length; w++) {
    const from = state.level.watchers[w];
    const pulse = 0.85 + 0.15 * Math.sin(state.clock * 3 + w * 1.7);
    ctx.fillStyle = `rgba(${DAY.orange}, ${0.26 * alpha * pulse})`;
    ctx.strokeStyle = `rgba(${DAY.orange}, ${0.7 * alpha})`;
    ctx.lineWidth = 1.5;
    let runStart = -1;
    for (let i = 0; i <= perWatcher; i++) {
      const open = i < perWatcher && lines[w * perWatcher + i].state === 'open';
      if (open && runStart < 0) runStart = i;
      if (!open && runStart >= 0) {
        const first = state.samples[runStart];
        const last = state.samples[i - 1];
        ctx.beginPath();
        ctx.moveTo(from.x, from.y);
        ctx.lineTo(first.x, first.y);
        ctx.lineTo(last.x, last.y);
        ctx.closePath();
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(first.x, first.y);
        ctx.lineTo(from.x, from.y);
        ctx.lineTo(last.x, last.y);
        ctx.stroke();
        runStart = -1;
      }
    }
  }
}

/** A bright scan beam per watcher, sweeping across the part of the crossing it can still see. */
function drawScanBeams(ctx: CanvasRenderingContext2D, state: GameState, alpha: number): void {
  if (alpha <= 0) return;
  const perWatcher = state.samples.length;
  const lines = state.charging && state.live ? state.live.lines : state.baseline.lines;
  ctx.save();
  ctx.lineCap = 'round';
  for (let w = 0; w < state.level.watchers.length; w++) {
    const open: number[] = [];
    for (let i = 0; i < perWatcher; i++) if (lines[w * perWatcher + i].state === 'open') open.push(i);
    if (!open.length) continue;
    const from = state.level.watchers[w];
    const t = 0.5 + 0.5 * Math.sin(state.clock * 1.8 + w * 2.1);
    const idx = open[Math.min(open.length - 1, Math.floor(t * open.length))];
    const to = state.samples[idx];
    const g = ctx.createLinearGradient(from.x, from.y, to.x, to.y);
    g.addColorStop(0, `rgba(${DAY.orange}, ${alpha})`);
    g.addColorStop(1, `rgba(${DAY.orange}, ${0.35 * alpha})`);
    ctx.strokeStyle = g;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    ctx.stroke();
    ctx.fillStyle = `rgba(${DAY.orange}, ${0.9 * alpha})`;
    ctx.beginPath();
    ctx.arc(to.x, to.y, 5, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

/** Sight lines the marker cloud would cut, as faint green rays stopping at the cloud edge. */
function drawLiveBlocked(ctx: CanvasRenderingContext2D, state: GameState, alpha: number): void {
  const live = state.live;
  if (!live) return;
  ctx.save();
  ctx.strokeStyle = `rgba(12, 156, 116, ${0.5 * alpha})`;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  for (const line of live.lines) {
    if (line.state !== 'cloud') continue;
    ctx.moveTo(line.from.x, line.from.y);
    ctx.lineTo(line.end.x, line.end.y);
  }
  ctx.stroke();
  ctx.restore();
}

/** Live "% hidden" readout beside the landing ring while charging. */
function drawLiveReadout(ctx: CanvasRenderingContext2D, state: GameState): void {
  const live = state.live;
  if (state.phase !== 'aim' || !state.charging || !live || state.roundIndex >= LIVE_READOUT_ROUNDS) return;
  const pct = Math.round(live.ratio * 100);
  const m = state.marker;
  const r = state.level.cloudRadius;
  const color = pct >= 97 ? COLOR.mint : pct >= 70 ? COLOR.cyan : pct >= 35 ? COLOR.amber : COLOR.coral;
  ctx.save();
  ctx.font = '800 italic 34px "Barlow Condensed", sans-serif';
  const label = `${pct}%`;
  const w = Math.max(ctx.measureText(label).width, 52) + 28;
  const h = 62;
  // Sit outside the ring, on whichever side has room.
  const right = m.x + r + 14 + w < WORLD.w - 40;
  const x = right ? m.x + r + 14 : m.x - r - 14 - w;
  const y = Math.min(Math.max(m.y - h / 2, 120), WORLD.h - 60 - h);
  ctx.fillStyle = 'rgba(4, 12, 28, 0.88)';
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, 8);
  ctx.fill();
  ctx.stroke();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = color;
  ctx.fillText(label, x + w / 2, y + 36);
  ctx.font = '700 14px "Barlow Condensed", sans-serif';
  ctx.fillStyle = 'rgba(244, 249, 255, 0.8)';
  ctx.fillText('HIDDEN', x + w / 2, y + 53);
  ctx.restore();
}

/** "GO!" pops over the waiting squad just before it runs, and safe runners hop on arrival. */
function drawSquadBeat(ctx: CanvasRenderingContext2D, state: GameState): void {
  if (state.phase !== 'reveal') return;
  const t = state.phaseTime - (TIMING.runStart - 0.35);
  if (t < 0 || t > 0.75) return;
  const { a, b } = state.level.crossing;
  const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const x = a.x - ((b.x - a.x) / len) * 36;
  const y = a.y - ((b.y - a.y) / len) * 36 - 46;
  const pop = easeOutBack(t / 0.25);
  ctx.save();
  ctx.globalAlpha = t > 0.55 ? Math.max(0, 1 - (t - 0.55) / 0.2) : 1;
  ctx.translate(x, y);
  ctx.scale(pop, pop);
  ctx.font = '800 italic 40px "Barlow Condensed", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = 6;
  ctx.strokeStyle = 'rgba(4, 12, 28, 0.9)';
  ctx.strokeText('GO!', 0, 0);
  ctx.fillStyle = COLOR.cyan;
  ctx.fillText('GO!', 0, 0);
  ctx.restore();
}

function drawWatchers(ctx: CanvasRenderingContext2D, state: GameState): void {
  const { a, b } = state.level.crossing;
  const mid = mix(a, b, 0.5);
  state.level.watchers.forEach((w, i) => {
    const angle = Math.atan2(mid.y - w.y, mid.x - w.x);
    const pulse = 0.5 + 0.5 * Math.sin(state.clock * 3 + i * 1.7);
    ctx.save();
    ctx.translate(w.x, w.y);

    ctx.strokeStyle = `rgba(${DAY.orange}, ${0.45 + 0.3 * pulse})`;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(0, 0, 30 + pulse * 6, 0, Math.PI * 2);
    ctx.stroke();

    ctx.rotate(angle);
    // Barrel pointing at the crossing.
    ctx.fillStyle = `rgb(${DAY.orange})`;
    ctx.beginPath();
    ctx.roundRect(8, -5, 34, 10, 3);
    ctx.fill();
    ctx.fillStyle = '#f6f6f2';
    ctx.strokeStyle = DAY.slateBottom;
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    ctx.arc(0, 0, 17, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    // The eye.
    ctx.fillStyle = `rgb(${DAY.orange})`;
    ctx.beginPath();
    ctx.arc(4, 0, 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  });
}

function drawThrower(ctx: CanvasRenderingContext2D, state: GameState): void {
  const t = state.level.thrower;
  const dir = Math.atan2(state.aim.y - t.y, state.aim.x - t.x);
  const breathe = 0.5 + 0.5 * Math.sin(state.clock * 2.4);
  ctx.save();
  ctx.translate(t.x, t.y);
  ctx.strokeStyle = `rgba(20, 121, 255, ${0.5 + 0.25 * breathe})`;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(0, 0, 32 + breathe * 5, 0, Math.PI * 2);
  ctx.stroke();

  ctx.fillStyle = DAY.ink;
  ctx.beginPath();
  ctx.arc(0, 0, 22, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = DAY.blue;
  ctx.strokeStyle = COLOR.white;
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.arc(0, 0, 18, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  if (state.phase === 'aim' || state.phase === 'intro') {
    ctx.rotate(dir);
    ctx.fillStyle = DAY.ink;
    ctx.beginPath();
    ctx.moveTo(30, 0);
    ctx.lineTo(20, -7);
    ctx.lineTo(20, 7);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();

  ctx.font = '700 15px "Barlow Condensed", sans-serif';
  ctx.textAlign = 'center';
  ctx.fillStyle = DAY.ink;
  ctx.fillText('YOU', t.x, t.y + 52);
}

function dottedPath(ctx: CanvasRenderingContext2D, pts: Vec[], clock: number, color: string, alpha: number): void {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.globalAlpha = alpha;
  ctx.lineWidth = 4;
  ctx.lineCap = 'round';
  ctx.setLineDash([2, 14]);
  ctx.lineDashOffset = -clock * 40;
  ctx.beginPath();
  pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
  ctx.stroke();
  ctx.restore();
}

/** The points of `path` from its start up to `distance` along it. */
function pathUpTo(path: Vec[], distance: number): Vec[] {
  const out: Vec[] = [path[0]];
  let left = distance;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1];
    const b = path[i];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (left <= len) {
      const t = len > 0 ? left / len : 0;
      out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
      return out;
    }
    out.push(b);
    left -= len;
  }
  return out;
}

function drawAimGuide(ctx: CanvasRenderingContext2D, state: GameState): void {
  if (state.phase !== 'aim') return;
  const path = state.preview.path;
  const full = state.level.assist === 'full';
  const radius = state.level.cloudRadius;

  // The planned route. With full assist the whole bank is drawn; otherwise only the
  // first leg and a short stub of the rebound, and the rest is the player's read.
  if (full || path.length <= 2) {
    // At most three legs: a long zig-zag preview would cover the whole map.
    dottedPath(ctx, path.slice(0, 4), state.clock, DAY.ink, state.charging ? 0.45 : 0.85);
  } else {
    dottedPath(ctx, [path[0], path[1]], state.clock, DAY.ink, state.charging ? 0.45 : 0.85);
    const next = path[2];
    const dx = next.x - path[1].x;
    const dy = next.y - path[1].y;
    const len = Math.hypot(dx, dy) || 1;
    const stub = Math.min(110, len);
    const end = { x: path[1].x + (dx / len) * stub, y: path[1].y + (dy / len) * stub };
    const g = ctx.createLinearGradient(path[1].x, path[1].y, end.x, end.y);
    g.addColorStop(0, 'rgba(226, 132, 0, 1)');
    g.addColorStop(1, 'rgba(226, 132, 0, 0)');
    ctx.save();
    ctx.strokeStyle = g;
    ctx.lineWidth = 4;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(path[1].x, path[1].y);
    ctx.lineTo(end.x, end.y);
    ctx.stroke();
    ctx.restore();
  }

  // Bounce markers on the visible part of the route.
  const lastMarker = full ? Math.min(3, path.length - 1) : Math.min(2, path.length - 1);
  for (let i = 1; i < lastMarker; i++) {
    const p = path[i];
    ctx.fillStyle = COLOR.amber;
    ctx.strokeStyle = DAY.ink;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(p.x, p.y, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.strokeStyle = 'rgba(226, 132, 0, 0.7)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(p.x, p.y, 13 + 3 * Math.sin(state.clock * 6), 0, Math.PI * 2);
    ctx.stroke();
  }

  if (!state.charging) return;

  // Live power: a solid line runs out along the route and the ring shows the landing right now.
  const live = pathUpTo(path, state.charge);
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.shadowColor = 'rgba(20, 121, 255, 0.5)';
  ctx.shadowBlur = 10;
  ctx.strokeStyle = DAY.blue;
  ctx.lineWidth = 5;
  ctx.beginPath();
  live.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
  ctx.stroke();
  ctx.restore();

  const m = state.marker;
  ctx.save();
  ctx.fillStyle = 'rgba(20, 121, 255, 0.14)';
  ctx.strokeStyle = DAY.blue;
  ctx.lineWidth = 3.5;
  ctx.setLineDash([10, 9]);
  ctx.lineDashOffset = state.clock * 30;
  ctx.beginPath();
  ctx.arc(m.x, m.y, radius, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = DAY.blue;
  ctx.beginPath();
  ctx.arc(m.x, m.y, 8, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Power gauge around the thrower.
  const t = state.level.thrower;
  const top = Math.max(1, state.preview.length);
  const share = Math.max(0, Math.min(1, state.charge / top));
  ctx.save();
  ctx.lineCap = 'round';
  ctx.strokeStyle = 'rgba(11, 42, 85, 0.22)';
  ctx.lineWidth = 7;
  ctx.beginPath();
  ctx.arc(t.x, t.y, 44, 0, Math.PI * 2);
  ctx.stroke();
  ctx.strokeStyle = share > 0.85 ? '#e28400' : DAY.blue;
  ctx.beginPath();
  ctx.arc(t.x, t.y, 44, -Math.PI / 2, -Math.PI / 2 + share * Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}

function drawCanister(ctx: CanvasRenderingContext2D, state: GameState): void {
  if (state.phase !== 'flight' || !state.thrown) return;
  const p = state.canister;
  const spin = state.phaseTime * 22;
  ctx.save();
  ctx.translate(p.x, p.y);
  const halo = ctx.createRadialGradient(0, 0, 2, 0, 0, 34);
  halo.addColorStop(0, 'rgba(244, 249, 255, 0.55)');
  halo.addColorStop(1, 'rgba(244, 249, 255, 0)');
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(0, 0, 34, 0, Math.PI * 2);
  ctx.fill();
  ctx.rotate(spin);
  ctx.fillStyle = COLOR.white;
  ctx.strokeStyle = DAY.ink;
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.roundRect(-11, -7, 22, 14, 5);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = COLOR.blue;
  ctx.fillRect(-3, -7, 6, 14);
  ctx.restore();
}

function drawCloud(ctx: CanvasRenderingContext2D, state: GameState): void {
  const cloud = state.cloud;
  if (!cloud) return;
  const age = state.phase === 'reveal' ? state.phaseTime : TIMING.reveal + state.phaseTime;
  const { center, radius } = cloud;
  const sprites = ART.smoke;
  const ready = sprites.every((img) => img.complete && img.naturalWidth > 0);

  ctx.save();
  ctx.translate(center.x, center.y);

  // Ground shadow under the cloud so it sits on the map, not on the glass.
  const shadow = ctx.createRadialGradient(10, 14, radius * 0.3, 10, 14, radius * 1.25);
  shadow.addColorStop(0, `rgba(70, 52, 24, ${0.5 * clamp01(age / TIMING.bloom)})`);
  shadow.addColorStop(1, 'rgba(70, 52, 24, 0)');
  ctx.fillStyle = shadow;
  ctx.beginPath();
  ctx.arc(10, 14, radius * 1.25, 0, Math.PI * 2);
  ctx.fill();

  // Solid core at the true blocking radius, so what you see is what counts.
  const grow = easeOutBack(age / TIMING.bloom);
  const core = ctx.createRadialGradient(0, 0, radius * 0.2, 0, 0, radius * grow);
  core.addColorStop(0, 'rgba(250, 252, 255, 0.96)');
  core.addColorStop(0.82, 'rgba(226, 238, 252, 0.9)');
  core.addColorStop(0.97, 'rgba(120, 170, 230, 0.55)');
  core.addColorStop(1, 'rgba(120, 170, 230, 0)');
  ctx.fillStyle = core;
  ctx.beginPath();
  ctx.arc(0, 0, Math.max(1, radius * grow), 0, Math.PI * 2);
  ctx.fill();

  for (const puff of state.puffs) {
    const k = easeOutBack((age - puff.delay) / (TIMING.bloom * 1.4));
    if (k <= 0) continue;
    // Puffs burst outward from the canister and then drift and breathe.
    const drift = Math.min(1, age / 4);
    const x = puff.dx * k + Math.sin(state.clock * 0.9 + puff.phase) * 4 * drift;
    const y = puff.dy * k + Math.cos(state.clock * 0.7 + puff.phase) * 3 * drift;
    const r = puff.r * k * (1 + 0.04 * Math.sin(state.clock * 1.6 + puff.phase));
    if (ready) {
      const img = sprites[puff.sprite % sprites.length];
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(puff.angle + puff.spin * age);
      ctx.globalAlpha = 0.92;
      ctx.drawImage(img, -r * 1.25, -r * 1.25, r * 2.5, r * 2.5);
      ctx.restore();
    } else {
      const g = ctx.createRadialGradient(x - r * 0.25, y - r * 0.3, r * 0.1, x, y, r);
      g.addColorStop(0, 'rgba(255, 255, 255, 0.95)');
      g.addColorStop(0.7, 'rgba(232, 243, 255, 0.75)');
      g.addColorStop(1, 'rgba(210, 230, 255, 0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  ctx.restore();
}

function drawSweep(ctx: CanvasRenderingContext2D, state: GameState): void {
  const coverage = state.coverage;
  if (!coverage || (state.phase !== 'reveal' && state.phase !== 'result')) return;
  const t = state.phase === 'reveal' ? state.phaseTime : TIMING.reveal;
  const p = easeOutCubic((t - TIMING.sweepStart) / TIMING.sweepLength);
  if (p <= 0) return;
  const fade = state.phase === 'result' ? Math.max(0, 1 - state.phaseTime / 0.5) : 1;

  ctx.save();
  ctx.lineCap = 'round';
  for (const line of coverage.lines) {
    if (line.state === 'wall') continue;
    const tip = mix(line.from, line.end, p);
    const blocked = line.state === 'cloud';
    ctx.strokeStyle = blocked ? DAY.green : COLOR.coral;
    ctx.globalAlpha = (blocked ? 0.6 : 0.9) * fade;
    ctx.lineWidth = blocked ? 2 : 3;
    ctx.beginPath();
    ctx.moveTo(line.from.x, line.from.y);
    ctx.lineTo(tip.x, tip.y);
    ctx.stroke();
    if (p >= 1) drawLineEnd(ctx, line, fade);
  }
  ctx.restore();
}

function drawLineEnd(ctx: CanvasRenderingContext2D, line: SightLine, fade: number): void {
  ctx.globalAlpha = fade;
  ctx.fillStyle = line.state === 'cloud' ? DAY.green : COLOR.coral;
  ctx.beginPath();
  ctx.arc(line.end.x, line.end.y, line.state === 'cloud' ? 4 : 5.5, 0, Math.PI * 2);
  ctx.fill();
}

/** Where each squad member stands while waiting in cover: [distance behind the line, sideways offset]. */
const FORMATION: ReadonlyArray<readonly [number, number]> = [
  [22, -13],
  [22, 13],
  [48, -26],
  [48, 0],
  [48, 26],
];

function drawSquad(ctx: CanvasRenderingContext2D, state: GameState): void {
  const { a, b } = state.level.crossing;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const nx = -uy;
  const ny = ux;

  const running = state.phase === 'reveal' || state.phase === 'result';
  const t = state.phase === 'reveal' ? state.phaseTime : TIMING.reveal + state.phaseTime;

  for (let i = 0; i < SQUAD_SIZE; i++) {
    const runner = state.runners[i];
    const [back, side] = FORMATION[i];
    let along = -back;
    let lane = side;
    let alpha = 1;
    let spotted = false;
    if (running && runner) {
      const local = (t - TIMING.runStart - runner.delay) / TIMING.runLength;
      const progress = easeOutCubic(local);
      const safe = runner.stopAt >= 1;
      const target = safe ? len + back : runner.stopAt * len;
      along = along + (target - along) * progress;
      if (!safe) {
        lane = side * (1 - progress) + runner.lane * progress;
        if (local > 0.8) {
          spotted = true;
          alpha = Math.max(0.3, 1 - (local - 0.8) * 1.2);
        }
      }
    }
    let bob = running ? 0 : Math.sin(state.clock * 3 + i * 1.3) * 1.5;
    if (running && runner && runner.stopAt >= 1) {
      const arrived = t - TIMING.runStart - runner.delay - TIMING.runLength * 0.85;
      if (arrived > 0) bob = -Math.abs(Math.sin(arrived * 9 + i)) * 7 * Math.max(0, 1 - arrived / 1.6);
    }
    const x = a.x + ux * along + nx * lane;
    const y = a.y + uy * along + ny * lane + bob;

    ctx.save();
    ctx.globalAlpha = alpha;
    // The same runner as the 3D view, seen from straight above: navy pack, white shoulder pads, blue helmet with
    // a paler crown. Drawn in code so it stays sharp at any size. "Up" in local space is the way the runner faces.
    ctx.translate(x, y);
    ctx.rotate(Math.atan2(uy, ux) + Math.PI / 2);
    if (running && !spotted) ctx.rotate(Math.sin(state.clock * 22 + i) * 0.08);
    if (spotted) {
      // A coral mark under a runner who has been tagged out.
      ctx.fillStyle = 'rgba(255, 90, 106, 0.45)';
      ctx.beginPath();
      ctx.arc(0, 0, 17, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = 'rgba(11, 42, 85, 0.55)';
    ctx.fillStyle = '#12305c';
    ctx.beginPath();
    ctx.roundRect(-6.5, 3, 13, 10, 3);
    ctx.fill();
    ctx.fillStyle = spotted ? '#ffc2c7' : '#ffffff';
    for (const side of [-1, 1]) {
      ctx.beginPath();
      ctx.arc(side * 9.5, 1, 4.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    ctx.fillStyle = spotted ? COLOR.coral : '#2f8ef0';
    ctx.beginPath();
    ctx.arc(0, -1, 8.6, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = spotted ? '#ff9aa3' : '#9fd6ff';
    ctx.beginPath();
    ctx.arc(0, -1.5, 4.6, 0, Math.PI * 2);
    ctx.fill();
    if (!spotted) {
      ctx.fillStyle = COLOR.cyan;
      ctx.beginPath();
      ctx.arc(0, 10, 1.8, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
    ctx.save();
    ctx.globalAlpha = alpha;
    if (spotted) {
      ctx.strokeStyle = COLOR.coral;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(x - 7, y - 7);
      ctx.lineTo(x + 7, y + 7);
      ctx.moveTo(x + 7, y - 7);
      ctx.lineTo(x - 7, y + 7);
      ctx.stroke();
    }
    ctx.restore();
  }
}

function drawEffects(ctx: CanvasRenderingContext2D, state: GameState): void {
  for (const ring of state.rings) {
    const k = 1 - ring.life / ring.max;
    ctx.strokeStyle = ring.color;
    ctx.globalAlpha = (1 - k) * 0.8;
    ctx.lineWidth = 5 * (1 - k) + 1;
    ctx.beginPath();
    ctx.arc(ring.x, ring.y, ring.from + (ring.to - ring.from) * easeOutCubic(k), 0, Math.PI * 2);
    ctx.stroke();
  }
  for (const p of state.particles) {
    ctx.globalAlpha = Math.max(0, p.life / p.max);
    ctx.fillStyle = p.color;
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

/** Draw one frame of the world. The context is already scaled to world units. */
export function renderWorld(ctx: CanvasRenderingContext2D, state: GameState): void {
  ctx.save();
  if (state.shake > 0) {
    ctx.translate((Math.random() - 0.5) * state.shake, (Math.random() - 0.5) * state.shake);
  }
  drawBackdrop(ctx, state.clock);
  drawCrossing(ctx, state);

  const fanAlpha =
    state.phase === 'aim' || state.phase === 'intro' || state.phase === 'attract'
      ? 1
      : state.phase === 'flight'
        ? 0.7
        : state.phase === 'reveal'
          ? Math.max(0, 0.7 - state.phaseTime * 2.5)
          : 0;
  drawDangerFans(ctx, state, fanAlpha);
  drawScanBeams(ctx, state, state.phase === 'aim' || state.phase === 'intro' || state.phase === 'attract' ? 1 : 0);
  drawBlocks(ctx, state);
  drawSquad(ctx, state);
  drawSquadBeat(ctx, state);
  drawWatchers(ctx, state);
  drawThrower(ctx, state);
  drawSweep(ctx, state);
  drawCloud(ctx, state);
  drawAimGuide(ctx, state);
  drawLiveReadout(ctx, state);
  drawCanister(ctx, state);
  drawEffects(ctx, state);
  ctx.restore();
  if (state.flash > 0) {
    ctx.fillStyle = `rgba(220, 255, 240, ${state.flash * 0.45})`;
    ctx.fillRect(0, 0, WORLD.w, WORLD.h);
  }
}
