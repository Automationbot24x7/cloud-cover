import { coverProfile, releaseCue } from '../core/forecast';
import { THROW } from './levels';
import type { GameState } from './state';

/** Only repaint the graph on steering. Moving the pointer along it uses a
 * separate layer so timing a fixed shot costs no further geometry work. */
export function releaseMeter(canvas: HTMLCanvasElement, needle: HTMLElement) {
  let route: GameState['preview'] | undefined;
  let green = false;
  let cover: Float64Array;
  let position = 0;
  let direction: 1 | -1 = 1;
  let charged = false;
  function frame(s: GameState) {
    if (s.preview !== route) {
      route = s.preview;
      const ctx = canvas.getContext('2d', { willReadFrequently:true })!;
      const { width:w, height:h } = canvas;
      cover = coverProfile(route, s.baseline, s.level.cloudRadius, THROW.minRange, w/2);
      green = cover.includes(1);
      ctx.clearRect(0,0,w,h);
      ctx.fillStyle = '#1c3f63';
      ctx.fillRect(0,8,w,h-16);
      ctx.fillStyle = '#5383a8';
      for (let i=0; i<=40; i++) ctx.fillRect(i*w/40,8,2,i%5 ? 4 : 10);
      for (let i=0; i<cover.length; i++) {
        if (!cover[i]) continue;
        // Full cover breaks out of the track. Partial cover stays below
        // the tick marks, including the one-ray misses.
        const full = cover[i] === 1;
        ctx.fillStyle = full ? (i%10<3 ? '#88ffcb' : '#34f5a8') : '#3bc4f5';
        const height = full ? h : Math.round(cover[i]*(h-26));
        ctx.fillRect(i*2,full ? 0 : h-8-height,2,height);
      }
    }
    charged = !!s.charged;
    direction = s.chargeDir;
    position = (s.charge-THROW.minRange)/Math.max(1,s.preview.length-THROW.minRange);
    needle.style.left = (100*position)+'%';
    needle.style.transform = 'scaleX('+s.chargeDir+')';
    return green;
  }
  function review() {
    return charged ? releaseCue(cover, position, direction) : '';
  }
  return { frame, review };
}
