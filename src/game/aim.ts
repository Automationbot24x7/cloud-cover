import type { Vec } from '../core/types';
import { gradeFor } from '../core/resolution';
import { LIVE_READOUT_ROUNDS, type GameState } from './state';
import { readoutPosition } from './readout';

const ink = '#07234a', cyan = '#3bf4ff', mint = '#3dffaf';
const tau = Math.PI * 2;

/** One instrument in logical screen units. Project each point on the
 * ground, including the ring, so a bank never floats above its wall. */
export function drawAim(ctx: CanvasRenderingContext2D, s: GameState, project: (v: Vec) => Vec = p => p, spectator = false) {
  if (s.phase !== 'aim') return;
  ctx.save();
  ctx.lineJoin = ctx.lineCap = 'round';
  const stroke = (width: number, color: string) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.stroke();
  };
  const line = (ps: Vec[]) => {
    ctx.beginPath();
    ps.forEach(({x,y}, i) => i ? ctx.lineTo(x,y) : ctx.moveTo(x,y));
  };
  const circle = (p: Vec, r: number, color: string) => {
    ctx.beginPath();
    ctx.arc(p.x,p.y,r,0,tau);
    ctx.fillStyle = color;
    ctx.fill();
  };
  // A grazing ray can be only one sample wide. Keep its endpoint
  // readable even when the moving ring crosses it.
  const exposed = new Set((s.live ?? s.baseline).lines.filter(l => l.state === 'open').map(l => l.to));
  const full = s.level.assist === 'full';
  const path = s.preview.path.slice(0, full ? 4 : 3);
  if (!full && path[2]) {
    const a = path[1], b = path[2];
    const k = Math.min(1, 110 / (Math.hypot(b.x - a.x,b.y - a.y) || 1));
    path[2] = { x: a.x + (b.x-a.x)*k, y: a.y + (b.y-a.y)*k };
  }
  const origin = project(path[0]);
  ctx.globalAlpha = s.charging ? 0.52 : 0.94;
  line(path.map(project));
  ctx.setLineDash([9,14]);
  ctx.lineDashOffset = -s.clock * 68;
  stroke(7,ink);
  stroke(3,cyan);
  ctx.setLineDash([]);
  ctx.globalAlpha = 1;
  const charged = s.charged;
  if (s.charging && charged) {
    line(charged.path.map(project));
    stroke(11,ink);
    stroke(6,cyan);
    stroke(2,'white');
  }
  const reached = s.charging && charged ? charged.contacts.length : 0;
  s.preview.contacts.slice(0, Math.max(path.length - 2, reached)).forEach(({ point }, i) => {
    const {x,y} = project(point);
    ctx.save();
    ctx.translate(x,y);
    ctx.rotate(Math.PI/4);
    ctx.fillStyle = i < reached ? cyan : 'white';
    ctx.fillRect(-8,-8,16,16);
    ctx.strokeStyle = ink;
    ctx.lineWidth = 4;
    ctx.strokeRect(-8,-8,16,16);
    ctx.restore();
  });
  if (!s.charging) {
    ctx.font = '800 23px "Barlow Condensed", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = ink;
    const y = origin.y < 202 ? origin.y + 60 : origin.y - 56;
    ctx.fillRect(origin.x-30,y-21,60,29);
    ctx.fillStyle = 'white';
    ctx.fillText(spectator ? 'START' : 'YOU',origin.x,y);
  } else if (charged && s.live) {
    const m = project(s.marker), radius = s.level.cloudRadius;
    const edge = (a: number) => project({ x:s.marker.x + radius * Math.cos(a), y:s.marker.y + radius * Math.sin(a) });
    const ready = s.live.open === 0;
    const color = ready ? mint : cyan;
    const loop = Array.from({length:97},(_,i) => edge(tau*i/96));
    line(loop);
    ctx.fillStyle = ready ? '#12ffa542' : '#00dfff27';
    ctx.fill();
    stroke(ready ? 12 : 8,ink);
    for (let i=0;i<12;i++) {
      line(loop.slice(i*8,i*8+(ready ? 9 : 7)));
      stroke(ready ? 8 : 4,color);
      if (ready && i%3 === 0) {
        circle(loop[i*8],9,ink);
        circle(loop[i*8],6,'white');
      }
    }
    const dir = s.chargeDir;
    const a = (s.charge / 144) % tau;
    const tip = edge(a);
    const theta = Math.atan2(tip.y-m.y,tip.x-m.x);
    ctx.save();
    ctx.translate(tip.x,tip.y);
    ctx.rotate(theta);
    ctx.beginPath();
    ctx.moveTo(-11,-9*dir);
    ctx.lineTo(0,15*dir);
    ctx.lineTo(11,-9*dir);
    ctx.closePath();
    stroke(6,ink);
    ctx.fillStyle = 'white';
    ctx.fill();
    ctx.restore();
    circle(m,13,ink);
    circle(m,8,color);
    circle(m,4,'white');
    if (!spectator && s.roundIndex < LIVE_READOUT_ROUNDS) {
      const {a,b} = s.level.crossing;
      const lane = Array.from({length:21},(_,i)=>project({x:a.x+(b.x-a.x)*i/20,y:a.y+(b.y-a.y)*i/20}));
      const {x,y} = readoutPosition(m, edge(0).x-m.x,s.touch,lane);
      ctx.fillStyle = ink;
      ctx.beginPath();
      ctx.roundRect(x,y,132,82,14);
      ctx.fill();
      const tint = ['#ff8795','#ffd071',cyan,mint][gradeFor(s.live.ratio)];
      stroke(3,tint);
      ctx.textAlign = 'center';
      ctx.fillStyle = tint;
      ctx.font = '800 43px "Barlow Condensed", sans-serif';
      ctx.fillText(Math.round(s.live.ratio*100)+'%',x+66,y+42);
      ctx.fillStyle = 'white';
      ctx.font = '700 22px "Barlow Condensed", sans-serif';
      ctx.fillText('HIDDEN',x+66,y+69);
    }
  }
  for (const sample of exposed) {
    const p = project(sample);
    circle(p, 4.4, '#982611');
    circle(p, 2.9, '#ffb140');
  }
  ctx.restore();
}
