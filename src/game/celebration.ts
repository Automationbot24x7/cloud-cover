import { finaleAge, smooth, type GameState } from './state';

const colours = ['#ffbd17','#35ffd6','#fff9cd','#ff805c','#ffdf53'];

// A burst from each wing of the screen. Use the same clock on the player
// and spectator displays, leaving the middle of the picture for the team.
export function drawFeathers(ctx: CanvasRenderingContext2D, state: GameState) {
  const age = finaleAge(state);
  if (age <= 0) return;
  for (let i = 0; i < 88; i++) {
    const t = age - (i%11)*0.043;
    if (t <= 0) continue;
    const phase = i*2.4;
    const side = i%2 ? 1 : -1;
    const spin = t*6+phase;
    const height = 343 + 579*(i*37%89)/89;
    const y = 938-height*t*(2.15-t) + 24*Math.cos(spin);
    if (y > 940 || y < -40) continue;
    const inward = (76+(i*71%97)*4.5)*(1-Math.exp(-2.4*t));
    const x = 800 + side*(800-inward+29*Math.sin(spin));
    const size = 0.56 + (i%7)*0.105;
    ctx.save();
    ctx.translate(x,y);
    ctx.scale(size,size);
    ctx.globalAlpha = smooth((age-.18)/.23) * (1-.45*smooth((age-1.65)/.24));
    ctx.fillStyle = colours[i%colours.length];
    ctx.beginPath();
    if (i%3) {
      ctx.rotate(phase+t*side*3.8);
      ctx.scale(.72+.37*Math.sin(spin),1);
      ctx.moveTo(-4,19);
      ctx.quadraticCurveTo(-16,-4,10,-23);
      ctx.quadraticCurveTo(14,-11,3,-3);
      ctx.lineTo(10,-6);
      ctx.quadraticCurveTo(9,10,-4,19);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(-6,23);
      ctx.quadraticCurveTo(-4,8,5,-12);
      ctx.strokeStyle = '#fff8cd';
      ctx.lineWidth = 2;
      ctx.stroke();
    } else {
      ctx.rotate(.25*Math.sin(spin));
      for (let j=0; j<4; j++) {
        ctx.lineTo(0,-18);
        ctx.quadraticCurveTo(2,-2,18,0);
        ctx.rotate(Math.PI/2);
      }
      ctx.fill();
    }
    ctx.restore();
  }
}
