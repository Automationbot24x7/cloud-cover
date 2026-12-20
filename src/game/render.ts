import { drawLaunch, followThrough } from './launch';
import { drawFeathers } from './celebration';
import { EDGE_SECONDS, flightPose, flightTrail, type Flight } from '../core/flight';
import { drawAim } from './aim';
import { billow, contacts, smokeScale } from './bloom';
import { deckPrint, blockPrint } from './deck';
import seaUrl from '../assets/cloud-sea.jpg';
import smokeAUrl from '../assets/smoke-a.png';
import smokeBUrl from '../assets/smoke-b.png';
import type { SightLine, Vec } from '../core/types';
import { ARENA, WORLD } from './levels';
import { padPosition } from '../core/resolution';
import { CRESTS, squadPoses } from './squad';
import { TIMING, arrival, smooth, finalePush, type GameState } from './state';

export const COLOR = {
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
let deck: HTMLCanvasElement, cap: CanvasPattern | null;
/** Create heavy paint sources once, before the first flat frame. */
export function prepareDeck(ctx: CanvasRenderingContext2D) {
  deck ??= deckPrint();
  cap ??= ctx.createPattern(blockPrint(),'repeat');
  cap?.setTransform(new DOMMatrix().scale(0.375));
}

const ART = {
  sea: loadImage(seaUrl),
  smoke: [loadImage(smokeAUrl), loadImage(smokeBUrl)],
};

export function flatArtReady() {
  return Promise.allSettled([ART.sea, ...ART.smoke].map(image => image.decode()));
}

/** The flat safe mode's daylight palette: the same sunlit sky-deck as the 3D view, seen from straight above. */
const DAY = {
  skyTop: '#a9cdee',
  skyBottom: '#e4f0fb',
  rail: '#f2f5f8',
  railGlass: 'rgba(90, 170, 240, 0.55)',
  slateTop: '#27466b',
  slateBottom: '#0d203f',
  slateEdge: '#dfe6ee',
  shadow: 'rgba(28, 47, 85, 0.3)',
  ink: '#0b2a55',
  blue: '#1479ff',
  orange: '255, 122, 46',
  green: '#0c9c74',
} as const;

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
const easeOutCubic = (t: number): number => 1 - Math.pow(1 - clamp01(t), 3);
const mix = (a: Vec, b: Vec, t: number): Vec => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });

function poly(ctx: CanvasRenderingContext2D, pts: Vec[], dx = 0, dy = 0): void {
  ctx.beginPath();
  pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x + dx, p.y + dy) : ctx.lineTo(p.x + dx, p.y + dy)));
  ctx.closePath();
}

function drawBackdrop(ctx: CanvasRenderingContext2D, clock: number, pro: boolean): void {
  const g = ctx.createLinearGradient(0, 0, 0, WORLD.h);
  g.addColorStop(0, DAY.skyTop);
  g.addColorStop(1, DAY.skyBottom);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, WORLD.w, WORLD.h);

  if (ART.sea.naturalWidth) {
    const offset = Math.sin(clock*.09)*76;
    ctx.drawImage(ART.sea,-100+offset,-40,1800,pro ? 1120 : 1000);
  }
  ctx.beginPath();
  if (pro) {
    const sky = ctx.createLinearGradient(0,0,0,900);
    sky.addColorStop(0,'#5837a3bf');
    sky.addColorStop(.56,'#ffb149af');
    sky.addColorStop(1,'#bb3d71c0');
    ctx.fillStyle = sky;
    ctx.fillRect(0,0,1600,1080);
  }
  ctx.roundRect(32,92,1536,778,22);
  ctx.fillStyle = DAY.slateBottom;
  ctx.fill();
  ctx.strokeStyle = pro ? '#ffbe28' : '#dffaff';
  ctx.lineWidth = 9;
  ctx.stroke();
  if (deck) ctx.drawImage(deck,ARENA.x,ARENA.y,ARENA.w,ARENA.h);
  else {
    ctx.fillStyle = '#cedfec';
    ctx.fillRect(ARENA.x,ARENA.y,ARENA.w,ARENA.h);
  }

  // The glass edge you bank off: a pale rail with a blue glass line inside it.
  if (pro) {
    const dusk = ctx.createLinearGradient(80,100,1520,840);
    dusk.addColorStop(0,'#ffa75459');
    dusk.addColorStop(1,'#4c389f77');
    ctx.fillStyle = dusk;
    ctx.fillRect(ARENA.x,ARENA.y,ARENA.w,ARENA.h);
  }
  ctx.strokeStyle = pro ? '#ffb536' : DAY.rail;
  ctx.lineWidth = 9;
  ctx.beginPath();
  ctx.roundRect(ARENA.x - 3, ARENA.y - 3, ARENA.w + 6, ARENA.h + 6, 8);
  ctx.stroke();
  ctx.strokeStyle = pro ? '#fff6ca' : DAY.railGlass;
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.roundRect(ARENA.x + 2, ARENA.y + 2, ARENA.w - 4, ARENA.h - 4, 5);
  ctx.stroke();
}

function drawBlocks(ctx: CanvasRenderingContext2D, state: GameState): void {

  state.level.blocks.forEach((block,i) => {
    const k = arrival(state,i*0.075,0.49);
    ctx.save();
    ctx.globalAlpha = 0.3 + k*0.7;
    poly(ctx,block,k*14,k*20);
    ctx.fillStyle = DAY.shadow;
    ctx.fill();
    poly(ctx,block);
    ctx.clip();
    ctx.fillStyle = DAY.slateBottom;
    ctx.fill();
    ctx.translate(0,(1-k)*20);
    poly(ctx,block);
    ctx.fillStyle = cap ?? DAY.slateTop;
    ctx.fill();
    ctx.strokeStyle = '#0b1c35';
    ctx.lineWidth = 21;
    ctx.stroke();
    ctx.strokeStyle = state.pro ? '#ffbf35' : '#aed6ed';
    ctx.lineWidth = 13;
    ctx.stroke();
    ctx.strokeStyle = '#173964';
    ctx.lineWidth = 5;
    ctx.stroke();
    ctx.restore();
  });
}

function drawCrossing(ctx: CanvasRenderingContext2D, state: GameState, poses: ReturnType<typeof squadPoses>): void {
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

  ctx.fillStyle = '#0f69c8';
  ctx.fillRect(0, -half, len, half * 2);
  ctx.strokeStyle = '#5cfbff';
  ctx.lineWidth = 4;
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
    ctx.globalAlpha = (0.4 + 0.6 * fade)*arrival(state,0.52,0.39);
    ctx.beginPath();
    ctx.moveTo(x - 7, -11);
    ctx.lineTo(x + 5, 0);
    ctx.lineTo(x - 7, 11);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;

  // Safe pads: where the squad waits and where it is headed.
  for (const x0 of [-70, len]) {
    ctx.fillStyle = DAY.ink;
    ctx.strokeStyle = 'rgba(20, 100, 200, 0.8)';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.roundRect(x0, -54, 70, 108, 10);
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();
  poses.forEach((pose,i) => {
    for (const finish of [false,true]) {
      const p = padPosition(state.level.crossing,i,finish);
      ctx.beginPath();
      ctx.arc(p.x,p.y,10,0,Math.PI*2);
      ctx.strokeStyle = finish && pose.arrived ? COLOR.mint : COLOR.cyan;
      ctx.stroke();
    }
  });
}

/** What each watcher can currently see of the crossing, as a translucent fan. */
function drawDangerFans(ctx: CanvasRenderingContext2D, state: GameState, alpha: number): void {
  if (alpha <= 0) return;
  const perWatcher = state.samples.length;
  // While charging, show the view as it would be with the cloud at the marker, so the
  // red fans shrink live and the fan learns cause and effect before letting go.
  const lines = (state.resolution?.coverage ?? state.live ?? state.baseline).lines;
  ctx.beginPath();
  for (const l of lines) {
    if (l.state === 'open') continue;
    ctx.moveTo(l.from.x,l.from.y);
    ctx.lineTo(l.end.x,l.end.y);
  }
  ctx.strokeStyle = `rgba(${DAY.orange}, ${0.44*alpha})`;
  ctx.lineWidth = 2.5;
  ctx.stroke();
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
  const lines = (state.resolution?.coverage ?? state.live ?? state.baseline).lines;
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

function drawWatchers(ctx: CanvasRenderingContext2D, state: GameState): void {
  const { a, b } = state.level.crossing;
  const mid = mix(a, b, 0.5);
  state.level.watchers.forEach((w, i) => {
    const angle = Math.atan2(mid.y - w.y, mid.x - w.x);
    const pulse = 0.5 + 0.5 * Math.sin(state.clock * 3 + i * 1.7);
    ctx.save();
    ctx.translate(w.x, w.y);
    const wake = arrival(state,0.16,0.45);
    ctx.scale(wake,wake);

    ctx.strokeStyle = `rgba(${DAY.orange}, ${0.45 + 0.3 * pulse})`;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(0, 0, 30 + pulse * 6, 0, Math.PI * 2);
    ctx.stroke();

    ctx.rotate(angle);
    ctx.fillStyle = DAY.slateBottom;
    ctx.strokeStyle = DAY.rail;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.roundRect(-24,-20,46,40,13);
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(15,0,15,0,Math.PI*2);
    ctx.fillStyle = '#ff7219';
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(17,0,7,0,Math.PI*2);
    ctx.fillStyle = DAY.slateBottom;
    ctx.fill();
    ctx.restore();
  });
}

function drawThrower(ctx: CanvasRenderingContext2D, state: GameState, reduced: boolean): void {
  const t = state.level.thrower;
  const dir = Math.atan2(state.aim.y - t.y, state.aim.x - t.x);
  const breathe = 0.5 + 0.5 * Math.sin(state.clock * 2.4);
  ctx.save();
  const push = reduced ? 0 : 9*followThrough(state);
  ctx.translate(t.x+Math.cos(dir)*push, t.y+Math.sin(dir)*push);
  if (state.charging) {
    const pull = 3 + 6 * state.charge / Math.max(1, state.preview.length);
    ctx.translate(-Math.cos(dir) * pull, -Math.sin(dir) * pull);
  }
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

}

export function drawFlight(ctx: CanvasRenderingContext2D, flight: Flight, seconds: number): void {
  ctx.save();
  ctx.lineCap = 'round';
  for (const hit of flight.impacts) {
    const t = (seconds - hit.at) / EDGE_SECONDS;
    if (t < 0 || t >= 1) continue;
    ctx.globalAlpha = 1 - t;
    ctx.shadowColor = COLOR.amber;
    ctx.shadowBlur = 16;
    ctx.beginPath();
    ctx.moveTo(hit.edge[0].x, hit.edge[0].y);
    ctx.lineTo(hit.edge[1].x, hit.edge[1].y);
    ctx.strokeStyle = '#ff8b21';
    ctx.lineWidth = 13;
    ctx.stroke();
    ctx.strokeStyle = '#fff7bc';
    ctx.lineWidth = 5;
    ctx.stroke();
  }
  ctx.restore();
  if (seconds >= flight.duration + 0.095) return;
  const { point: p, hop, spin, squeeze, axis } = flightPose(flight, seconds);
  ctx.save();
  const trail = flightTrail(flight, seconds);
  ctx.lineCap = 'round';
  for (let i = 1; i < trail.length; i++) {
    const a = trail[i - 1], b = trail[i];
    ctx.globalAlpha = i / trail.length;
    ctx.beginPath();
    ctx.moveTo(a.point.x, a.point.y - a.hop * 0.56);
    ctx.lineTo(b.point.x, b.point.y - b.hop * 0.56);
    ctx.strokeStyle = COLOR.blue;
    ctx.lineWidth = 10;
    ctx.stroke();
    ctx.strokeStyle = COLOR.cyan;
    ctx.lineWidth = 5;
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  ctx.translate(p.x, p.y);
  ctx.fillStyle = 'rgba(5,22,52,' + (0.48 - hop * 0.003) + ')';
  ctx.beginPath();
  ctx.ellipse(2, 5, 16 - hop * 0.1, 9 - hop * 0.06, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.translate(0, -hop * 0.56);
  if (seconds >= flight.duration) {
    ctx.fillStyle = '#59faffbb';
    ctx.beginPath();
    ctx.arc(0,0,14+220*(seconds-flight.duration),0,Math.PI*2);
    ctx.fill();
    ctx.scale(1,1-0.75*smooth((seconds-flight.duration)/0.05));
  }
  ctx.rotate(axis);
  ctx.scale(1 - squeeze * 0.28, 1 + squeeze * 0.22);
  const halo = ctx.createRadialGradient(0, 0, 2, 0, 0, 34);
  halo.addColorStop(0, 'rgba(244, 249, 255, 0.55)');
  halo.addColorStop(1, 'rgba(244, 249, 255, 0)');
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(0, 0, 34, 0, Math.PI * 2);
  ctx.fill();
  ctx.rotate(spin - axis);
  ctx.fillStyle = COLOR.white;
  ctx.strokeStyle = DAY.ink;
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.roundRect(-17, -10, 34, 20, 8);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = COLOR.blue;
  ctx.fillRect(-6, -11, 12, 22);
  ctx.fillStyle = COLOR.cyan;
  ctx.fillRect(-3, -11, 6, 22);
  ctx.fillStyle = DAY.ink;
  ctx.fillRect(10, -5, 3, 10);
  ctx.restore();
}

function drawCloud(ctx: CanvasRenderingContext2D, state: GameState): void {
  const cloud = state.resolution?.cloud;
  if (!cloud) return;
  const age = state.phase === 'reveal' ? state.phaseTime : TIMING.reveal + state.phaseTime;
  const { center, radius } = cloud;
  const density = smokeScale(age);
  const sprites = ART.smoke;
  const ready = sprites.every((img) => img.complete && img.naturalWidth > 0);

  ctx.save();
  ctx.translate(center.x, center.y);

  // Ground shadow under the cloud so it sits on the map, not on the glass.
  const shadow = ctx.createRadialGradient(10, 14, radius * 0.3, 10, 14, radius * 1.25);
  shadow.addColorStop(0, `rgba(28, 47, 85, ${0.5 * density * clamp01(age / TIMING.bloom)})`);
  shadow.addColorStop(1, 'rgba(28, 47, 85, 0)');
  ctx.fillStyle = shadow;
  ctx.beginPath();
  ctx.arc(10, 14, radius * 1.25, 0, Math.PI * 2);
  ctx.fill();

  ctx.beginPath();
  ctx.arc(0,0,radius,0,Math.PI*2);
  ctx.lineWidth = 4;
  ctx.strokeStyle = '#06dbf9';
  ctx.stroke();
  if (!density) { ctx.restore(); return; }
  ctx.clip();
  const lobes = state.puffs.map((p,i)=>({...billow(p,i,radius,age,state.clock),p})).sort((a,b)=>a.h-b.h);
  for (const {x,y,r,h,p} of lobes) {
    if (r < 1) continue;
    const grad = ctx.createRadialGradient(x-r*0.36,y-r*0.42,0,x,y,r);
    grad.addColorStop(0,'#fffef8');
    grad.addColorStop(0.56,h > radius*0.45 ? '#ebfaff' : '#c5e3ff');
    grad.addColorStop(0.91,'#86afe9');
    grad.addColorStop(1,'#476bc19a');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(x,y,r,0,Math.PI*2);
    ctx.fill();
    if (ready) {
      ctx.globalAlpha = 0.63;
      ctx.drawImage(sprites[p.sprite], x-1.32*r,y-1.32*r,r*2.64,r*2.64);
      ctx.globalAlpha = 1;
    }
  }
  ctx.globalAlpha = density * smooth((age-0.15)/0.22);
  for (const hit of contacts(state.resolution!.coverage)) {
    const x = hit.x-center.x, y=hit.y-center.y;
    const glow = ctx.createRadialGradient(x,y,0,x,y,radius*0.39);
    glow.addColorStop(0,'#fff689');
    glow.addColorStop(0.3,'#ff913cbd');
    glow.addColorStop(1,'#ff711900');
    ctx.fillStyle = glow;
    ctx.fillRect(x-radius,y-radius,radius*2,radius*2);
  }
  ctx.restore();
}

function drawSweep(ctx: CanvasRenderingContext2D, state: GameState): void {
  const coverage = state.resolution?.coverage;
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
    ctx.strokeStyle = blocked ? '#f69037' : COLOR.coral;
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

function drawSquad(ctx: CanvasRenderingContext2D, state: GameState, poses: ReturnType<typeof squadPoses>, drawOut: boolean, photo: number): void {
  for (const [i, pose] of poses.entries()) {
    if (pose.spotted !== drawOut) continue;
    const { x, spotted, running, alpha, heading, exposure } = pose;
    const y = pose.y + (state.resolution ? -pose.hop / 2 : Math.sin(state.clock * 3 + i * 1.3) * 1.5);
    ctx.save();
    if (exposure) {
      ctx.strokeStyle = COLOR.coral;
      ctx.lineWidth = pose.sinceSpotted < 0.2 ? 5 : 1.5;
      ctx.beginPath();
      ctx.moveTo(exposure.from.x, exposure.from.y);
      ctx.lineTo(x, y);
      ctx.stroke();
    }
    if (pose.last || pose.arrived) {
      ctx.lineWidth = pose.last ? 4 : 3;
      ctx.strokeStyle = pose.last ? '#ffffff' : '#00bf8e';
      ctx.beginPath();
      ctx.arc(x, y, pose.last ? 23 : 15, 0, Math.PI * 2);
      ctx.stroke();
    }
    const hidden = pose.cover === 'inside' || pose.cover === 'behind';
    if (running && pose.cover === 'exposed') {
      ctx.strokeStyle = '#ff531c';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(x, y, 16, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.globalAlpha = pose.cover === 'inside' ? 0.36 : hidden ? 0.63 : 1;
    ctx.translate(x, y - 106*(1-arrival(state,0.22+i*0.065,0.44)));
    const turn = heading + Math.PI/2;
    ctx.rotate(turn - photo*Math.atan2(Math.sin(turn),Math.cos(turn)) + pose.glance*0.5 + pose.tumble*4.4);
    if (running) ctx.rotate(pose.stride * 0.12);
    ctx.scale(1+pose.ready*0.14,1-pose.ready*0.24-pose.tumble*0.4);
    const tint = spotted ? COLOR.coral : hidden ? '#09569b' : '#ffb825';
    const oval = (x:number,y:number,w:number,h:number,fill:string) => {
      ctx.beginPath();
      ctx.ellipse(x,y,w,h,0,0,Math.PI*2);
      ctx.fillStyle = fill;
      ctx.fill();
    };
    ctx.scale(1,1-.42*Math.sin(Math.PI*photo));
    if (photo >= .5) {
      // Tip each head up toward the spectator as the camera closes in.
      ctx.rotate(.09*Math.sin(i*2+state.clock*6));
      oval(0,6,9,8,'#ffab09');
      oval(0,7,6,6,'#fff6d8');
      for (const side of [-1,1]) {
        oval(side*5,13,4,2.5,'#ff5817');
        oval(side*12,3,3.7,6,'#ffb825');
        oval(side*13,1,2.8,4,'#fff6d8');
      }
      oval(0,6,10,3,'#00bb88');
      oval(-3,-13,3,4,CRESTS[i]);
      oval(1,-13,2,3,CRESTS[i]);
      oval(0,-3,12,10,'#ffbf1d');
      ctx.strokeStyle = '#301c40';
      ctx.lineWidth = .85;
      ctx.stroke();
      for (const side of [-1,1]) {
        const eye = side*4.6;
        oval(eye,-2,5.6,5.8,'#fff6d8');
        oval(eye,-3,1.9,2.6,'#21132c');
        oval(eye+.5,-4,.75,.85,'#fff');
        oval(side*7,.5,1.7,.9,'#ff875c');
      }
      oval(0,1.5,2.5,2.25,'#8a2333');
      oval(0,0,3.6,1.5,'#ff7912');
      ctx.restore();
      continue;
    }
    oval(0,5,10,9,pose.arrived ? '#00cf98' : '#135de2');
    for (const side of [-1,1]) {
      const swing = side*pose.stride*7;
      oval(side*5,9+swing,3,5,'#ff5b19');
      oval(side*(11+pose.cheer*2),2-swing-pose.cheer*6,3,6,'#fff4cc');
    }
    oval(0,-2,12,11,tint);
    ctx.strokeStyle = '#301c40';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    for (const side of [-1,1]) {
      oval(side*4.6,-6,5.6,5.5,'#fff6d8');
      oval(side*5,-7,1.8,spotted ? 0.7 : 2.5,'#21132c');
    }
    oval(0,-12,3.7,3.4,'#ff5817');
    oval(0,6,3.4,7,hidden ? COLOR.cyan : CRESTS[i]);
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
      if (pose.outLabel) {
        ctx.globalAlpha = 1;
        ctx.font = '800 26px "Barlow Condensed", sans-serif';
        ctx.textAlign = 'center';
        const across = Math.abs(Math.sin(heading)) > 0.6;
        const offset = 63 + 45 * pose.sinceSpotted;
        if (across) ctx.translate(exposure && exposure.from.x < x ? offset : -offset, 0);
        const lift = across ? -6 : offset - 16;
        ctx.fillStyle = '#b21b43';
        ctx.fillRect(x - 27, y - lift - 23, 54, 29);
        ctx.fillStyle = COLOR.white;
        ctx.fillText('OUT', x, y - lift);
      }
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
    if (p.spark) {
      const a = Math.atan2(p.vy, p.vx);
      const len = 17 * p.life / p.max;
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(p.x + len * Math.cos(a), p.y + len * Math.sin(a));
      ctx.strokeStyle = '#ff8b19';
      ctx.lineWidth = 5;
      ctx.stroke();
      ctx.strokeStyle = '#fff7bd';
      ctx.lineWidth = 2;
      ctx.stroke();
      continue;
    }
    ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

/** Draw one frame of the world. The context is already scaled to world units. */
export function renderWorld(ctx: CanvasRenderingContext2D, state: GameState, reduced=false, hero=false, spectator=false): void {
  ctx.save();
  const photo = hero || reduced ? 0 : finalePush(state);
  if (hero || (!reduced && state.resolution)) {
    const {a,b} = state.level.crossing;
    const k = hero || state.phase !== 'reveal' ? 1 : smooth((state.phaseTime-0.15)/0.87);
    const zoom = 1 + (hero ? 0.93 : Math.min(spectator ? 0.94 : 0.63,324/(Math.abs(a.y-b.y)*0.5+78)-1))*k;
    const along = k * (0.5 + photo * (0.5 + 35/Math.hypot(b.x-a.x,b.y-a.y)));
    ctx.fillStyle = state.pro ? '#90578c' : DAY.skyTop;
    ctx.fillRect(0,0,1600,900);
    ctx.translate(800+(hero?300:0),450+(hero?0:18*k));
    const scale = zoom + (4-zoom)*photo;
    ctx.scale(scale,scale);
    ctx.translate(-800*(1-k)-a.x*k-(b.x-a.x)*along,-450*(1-k)-a.y*k-(b.y-a.y)*along);
  }
  if (!reduced && state.shake > 0) {
    ctx.translate((Math.random() - 0.5) * state.shake, (Math.random() - 0.5) * state.shake);
  }
  drawBackdrop(ctx, reduced ? 0 : state.clock,state.pro);
  const poses = squadPoses(state);
  drawCrossing(ctx, state, poses);

  const fanAlpha = arrival(state,0.36,0.42) * (state.resolution ? 0.76 : 1);
  drawDangerFans(ctx, state, fanAlpha);
  drawScanBeams(ctx, state, state.phase === 'aim' || state.phase === 'intro' ? fanAlpha : 0);
  drawBlocks(ctx, state);

  drawWatchers(ctx, state);
  drawThrower(ctx, state, reduced);
  drawSweep(ctx, state);
  drawCloud(ctx, state);

  if (!state.charging) drawAim(ctx,state,undefined,spectator);
  drawSquad(ctx, state, poses, false, photo);
  drawSquad(ctx, state, poses, true, 0);
  if (state.charging) drawAim(ctx,state,undefined,spectator);
  if (!reduced && !hero) drawLaunch(ctx,state);
  if (state.flight && (state.phase === 'flight' || state.phase === 'reveal')) {
    drawFlight(ctx, state.flight, state.phaseTime + (state.phase === 'flight' ? 0 : state.flight.duration));
  }
  drawEffects(ctx, state);
  ctx.restore();
  if (!reduced && !hero) drawFeathers(ctx,state);
  if (!reduced && state.flash > 0) {
    ctx.fillStyle = `rgba(220, 255, 240, ${state.flash * 0.45})`;
    ctx.fillRect(0, 0, WORLD.w, WORLD.h);
  }
}
