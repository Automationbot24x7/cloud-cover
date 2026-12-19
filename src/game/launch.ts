import type { Vec } from '../core/types';
import { smooth, type GameState } from './state';

type Project = (point: Vec, height: number) => Vec;
const ground: Project = p => p;

/** Start on the exact release, including on a short flight. */
export function followThrough(s: GameState) {
  if (!s.flight || (s.phase !== 'flight' && s.phase !== 'reveal')) return 0;
  const t = s.phaseTime + (s.phase === 'flight' ? 0 : s.flight.duration);
  return smooth(t/.068) * (1-smooth((t-.068)/.206));
}

// The camera travels through two layers of cloud on its way down to the deck.
// Leave the centre open and clear both rails before the first aiming cue.
function partClouds(ctx: CanvasRenderingContext2D, seconds: number) {
  const travel = 1 - (1-seconds/.53)**2;
  for (const side of [-1,1]) {
    ctx.save();
    ctx.translate(side < 0 ? 0 : 1600,0);
    ctx.scale(-side,1);
    for (let layer=0; layer<2; layer++) {
      ctx.save();
      ctx.translate(-travel*(810+layer*100),0);
      const edge = 660-layer*135;
      const wash = ctx.createLinearGradient(0,160,edge,740);
      wash.addColorStop(0,layer ? '#f9fdff' : '#7cc4ff');
      wash.addColorStop(.56,layer ? '#dcf3ff' : '#aedcff');
      wash.addColorStop(1,layer ? '#93c5ff' : '#77b6ff');
      ctx.fillStyle = wash;
      ctx.globalAlpha = (layer ? .97 : .7)*(1-smooth((travel-.52)/.48));
      ctx.beginPath();
      ctx.moveTo(-10,-200);
      const x = edge-205;
      const y = -156+side*40+layer*71;
      ctx.lineTo(x,y);
      for (let i=0; i<6; i++) {
        const r = 169 + 77*Math.sin(i*3.7+side+layer);
        const top = y+204*i;
        ctx.bezierCurveTo(x+r*.85,top-36,x+r,top+182,x,top+204);
      }
      ctx.lineTo(-10,1200);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
    ctx.restore();
  }
}

// A short air ring at release and a fan of glints on each touched rail.
// The board gets exactly the same origin, direction and hit time.
function gust(ctx: CanvasRenderingContext2D, at: Vec, direction: Vec, t: number, bank: boolean) {
  ctx.save();
  ctx.translate(at.x,at.y);
  ctx.rotate(Math.atan2(direction.y-at.y,direction.x-at.x));
  const spread = 1-(1-t)**3;
  const fade = 1-t*t;
  ctx.lineCap = 'round';
  ctx.globalAlpha = fade;
  if (!bank) {
    ctx.beginPath();
    ctx.ellipse(32+spread*40,0,10+spread*16,19+spread*43,0,0,Math.PI*2);
    ctx.lineWidth = 12*(1-t)+1;
    ctx.strokeStyle = '#1dbaff';
    ctx.stroke();
    ctx.lineWidth = 6*(1-t)+1;
    ctx.strokeStyle = '#f3ffff';
    ctx.stroke();
  }
  for (let i=0; i<10; i++) {
    const offset = .2+i*.124;
    const a = (i%2 ? -1 : 1)*(bank ? offset : Math.PI-offset);
    const reach = (i*37%67+48)*(bank ? .88 : 1.05);
    const radius = 12 + reach*spread;
    const x = radius*Math.cos(a), y = radius*Math.sin(a);
    ctx.beginPath();
    ctx.moveTo(x,y);
    const tail = .6+.4*t;
    ctx.lineTo(x*tail,y*tail);
    ctx.strokeStyle = bank ? '#e67916' : '#147bea';
    ctx.lineWidth = 9*(1-t)+1;
    ctx.stroke();
    ctx.strokeStyle = i%3 ? '#ffffef' : bank ? '#ffec43' : '#83ffff';
    ctx.lineWidth = 5*(1-t)+1;
    ctx.stroke();
  }
  ctx.restore();
}

export function drawLaunch(ctx: CanvasRenderingContext2D, s: GameState, project: Project = ground) {
  if (s.phase === 'intro' && s.roundIndex === 0 && s.phaseTime < .53) partClouds(ctx,s.phaseTime);
  if (!s.flight || (s.phase !== 'flight' && s.phase !== 'reveal')) return;
  const t = s.phaseTime + (s.phase === 'flight' ? 0 : s.flight.duration);
  const leg = s.flight.legs[0];
  if (leg && t < .29) gust(ctx,project(leg.from,17),project(leg.to,17),t/.29,false);
  for (const hit of s.flight.impacts) {
    const age = t-hit.at;
    if (age < 0 || age >= .21) continue;
    const {point,normal} = hit;
    const inward = {x:point.x+normal.x*40,y:point.y+normal.y*40};
    gust(ctx,project(point,12),project(inward,12),age/.21,true);
  }
}
