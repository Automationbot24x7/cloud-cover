import type { Vec } from '../core/types';
import { gradeFor } from '../core/resolution';
import { LIVE_READOUT_ROUNDS, type GameState } from './state';
import type { Level } from './levels';
import { readoutPosition } from './readout';

const ink = '#07234a', cyan = '#3bf4ff', mint = '#3dffaf';
const tau = Math.PI * 2;

/** A first throw straight into the light. This is a direction cue only,
 * projected from the same ground plane that takes the pointer input. */
export function openingTarget(level: Level): Vec {
  const { a,b } = level.crossing;
  const eye = level.watchers[0];
  // Aim further up a narrow beam so the whole prompt, including
  // its lower corners, points through a playable release window.
  const k = level.cloudRadius < 100 ? 0.68 : 0.4;
  return {
    x: (a.x+b.x) * (1-k)/2 + eye.x*k,
    y: (a.y+b.y) * (1-k)/2 + eye.y*k,
  };
}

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
  const ends = () => {
    for (const sample of exposed) {
      const p = project(sample);
      circle(p, 4.4, '#982611');
      circle(p, 2.9, '#ffb140');
    }
  };
  const label = (origin: Vec) => {
    ctx.font = '800 23px "Barlow Condensed", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = ink;
    const y = origin.y < 202 ? origin.y + 60 : origin.y - 56;
    ctx.fillRect(origin.x-30,y-21,60,29);
    ctx.fillStyle = 'white';
    ctx.fillText(spectator ? 'START' : 'YOU',origin.x,y);
  };
  if (s.mode === 'hard') {
    // Hard reads the walls alone: no route, bank, ring, target or percent.
    if (!s.charging) label(project(s.level.thrower));
    ends();
    ctx.restore();
    return;
  }
  const opening = s.roundIndex === 0 && s.level.tier === 1;
  const full = s.level.assist === 'full';
  const path = full ? s.preview.path : s.preview.path.slice(0, 3);
  if (!full && path[2]) {
    const a = path[1], b = path[2];
    const k = Math.min(1, 110 / (Math.hypot(b.x - a.x,b.y - a.y) || 1));
    path[2] = { x: a.x + (b.x-a.x)*k, y: a.y + (b.y-a.y)*k };
  }
  const origin = project(path[0]);
  ctx.globalAlpha = s.charging ? 0.52 : 0.94;
  const points = path.map(project);
  line(points);
  ctx.setLineDash([9,14]);
  ctx.lineDashOffset = -s.clock * 68;
  // Keep the first direction distinct from the return path.
  if (opening && !s.charging) {
    ctx.globalAlpha = 0.38;
    stroke(6,ink);
    stroke(3,cyan);
    ctx.globalAlpha = 1;
    line(points.slice(0,2));
  }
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
  const contacts = full ? s.preview.contacts : s.preview.contacts.slice(0, Math.max(1, reached));
  contacts.forEach(({ point }, i) => {
    const {x,y} = project(point);
    ctx.save();
    ctx.translate(x,y);
    ctx.rotate(Math.PI/4);
    ctx.beginPath();
    ctx.rect(-8,-8,16,16);
    ctx.fillStyle = i < reached ? cyan : 'white';
    ctx.fill();
    stroke(4,ink);
    ctx.restore();
  });
  if (!s.charging) {
    label(origin);
    if (opening && !spectator) {
      const target = project(openingTarget(s.level));
      ctx.save();
      ctx.translate(target.x,target.y);
      // Put the words on the actual target. A press on the letters
      // should work just as well as a press on the centre.
      ctx.beginPath();
      ctx.roundRect(-75,-23,150,46,10);
      ctx.fillStyle = '#ffdc53';
      ctx.fill();
      stroke(4,ink);
      ctx.font = '800 29px "Barlow Condensed", sans-serif';
      ctx.fillStyle = ink;
      ctx.fillText('HOLD HERE',0,10);
      for (const dy of [-1,1]) {
        line([{x:-10,y:dy*42},{x:0,y:dy*33},{x:10,y:dy*42}]);
        stroke(9,ink);
        stroke(4,'#ffdc53');
      }
      ctx.restore();
    }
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
      ctx.fillText(ready ? 'RELEASE' : 'HIDDEN',x+66,y+69);
    }
  }
  ends();
  ctx.restore();
}
