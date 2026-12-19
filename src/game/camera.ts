import { PerspectiveCamera, Vector3 } from 'three';
import type { Cloud, Vec } from '../core/types';
import { raycast } from '../core/geom';
import { padPosition } from '../core/resolution';
import { wallsOf, type Level } from './levels';
import { TIMING, smooth, arrival, finalePush, type GameState } from './state';

export const at = (p: Vec, h = 0) => new Vector3(p.x - 800, h, p.y - 480);
const polar = (yaw: number, tilt: number, distance: number) =>
  new Vector3().setFromSphericalCoords(distance, tilt, yaw);
const focus = new Vector3(0, 0, -10);
const distance = 1880;
const tilt = 0.36;

export function rest(camera: PerspectiveCamera) {
  camera.clearViewOffset();
  camera.position.copy(focus).add(polar(0, tilt, distance));
  camera.lookAt(focus);
  camera.updateMatrixWorld();
}

interface Shot { yaw: number; angle: number; range: number; track: number }
function centre(level: Level, track: number) {
  const { a, b } = level.crossing;
  return at(a, 43).lerp(at(b, 43), track);
}

/** Score both shoulders of the lane. Test the full pad envelope at both
 * tracking stops, including heads at the top of the victory jump. */
export function chooseShot(level: Level, cloud: Cloud): Shot {
  const { a, b } = level.crossing;
  const heading = Math.atan2(b.x - a.x, b.y - a.y);
  const points = Array.from({ length: 10 }, (_, i) => padPosition(level.crossing, i % 5, i >= 5, 1.05));
  points.push(a, b);
  const walls = wallsOf(level).slice(4);
  const camera = new PerspectiveCamera(30, 16 / 9, 10, 9000);
  let best = Infinity;
  let shot: Shot = { yaw: 0, angle: tilt, range: distance, track: 0 };
  for (const side of [-1, 1]) for (const arc of [1.19, 1.4, 1.57, 1.74]) {
    const yaw = Math.atan2(Math.sin(heading + side * arc), Math.cos(heading + side * arc));
    for (const angle of [1.035, 0.87, 0.72]) {
      const dir = { x: Math.sin(yaw), y: Math.cos(yaw) };
      const reach = 108 * Math.tan(angle);
      const middle = centre(level, 0.5);
      // Reject foreground walls, then prefer looking into faces with
      // the plume behind the runners, and the shortest turn from aim.
      if (points.some(p => raycast(p, dir, reach, walls))) continue;
      const front = (cloud.center.x - middle.x - 800) * dir.x + (cloud.center.y - middle.z - 480) * dir.y;
      const score = Math.abs(yaw) * 0.93 + Math.abs(arc - 1.41) * 1.8 +
        (1.04 - angle) * 3 + Math.max(-1, Math.min(1, front / cloud.radius)) * 0.84;
      if (score >= best) continue;
      for (const range of [660, 735, 825, 930]) {
        const track = 0.091;
        const fits = [-track, track].every(t => {
          const target = centre(level, 0.5 + t);
          camera.position.copy(target).add(polar(yaw, angle, range));
          camera.lookAt(target);
          camera.updateMatrixWorld();
          return points.every(p => [0, 132].every(h => {
            const v = at(p, h).project(camera);
            return Math.abs(v.x) < 0.90 && v.y < 0.70 && v.y > -0.73;
          }));
        });
        if (!fits) continue;
        const cost = score + (range - 660) / 200;
        if (cost < best) {
          shot = { yaw, angle, range, track };
          best = cost;
        }
        break;
      }
    }
  }
  return shot;
}

export function director(camera: PerspectiveCamera) {
  let lastCloud: Cloud | undefined;
  let shot: Shot;
  return (s: GameState, reduced: boolean, hero: boolean) => {
    rest(camera);
    const t = s.phaseTime;
    const { level, resolution } = s;
    if (hero) {
      const target = centre(level, 0.75);
      target.y = 66;
      const drift = reduced ? 0 : Math.sin(s.clock * 0.68);
      camera.position.copy(target).add(polar(-2.37 + drift * 0.12, 1.29, 516 + drift * 19));
      camera.setViewOffset(1600, 900, -305, 0, 1600, 900);
      camera.lookAt(target);
    } else if (!reduced) {
      const look = focus.clone();
      let yaw = 0, angle = tilt, range = distance;
      if (s.phase === 'intro') {
        const k = 1 - arrival(s, 0, 0.98);
        range += 430 * k;
        yaw = (s.roundIndex % 2 ? -0.14 : 0.14) * k;
        angle += 0.50 * k;
      } else if (s.flight && s.thrown) {
        const flight = s.phase === 'flight';
        const age = flight ? 0 : s.phase === 'reveal' ? t : TIMING.reveal;
        const push = smooth(flight ? t / s.flight.duration : 1);
        // Keep the far edge in the picture until the final bank.
        const finish = s.flight.legs.at(-1)!;
        const finalPush = Math.max(0.28, finish.end - finish.start);
        const closing = flight ? smooth(1 + (t - finish.end) / Math.min(finish.end, finalPush)) : 1;
        look.lerp(at(s.thrown.landing), 0.12 * closing);
        range -= 32 * push + 73 * closing;
        if (resolution) {
          if (lastCloud !== resolution.cloud) {
            lastCloud = resolution.cloud;
            shot = chooseShot(level, lastCloud);
          }
          const k = smooth((age - 0.07) / 0.98);
          const track = 0.5 + shot.track * (2 * smooth((age - 1) / 1.34) - 1);
          look.lerp(centre(level, track), k);
          range += (shot.range - range) * k;
          angle += (shot.angle - tilt) * k;
          yaw = shot.yaw * smooth((age - 0.06) / 0.82);

          const photo = finalePush(s);
          if (photo) {
            // Keep the same shoulder so near and far rows never trade places.
            const {a,b} = level.crossing;
            const pad = centre(level,1 + 35 / Math.hypot(b.x-a.x,b.y-a.y));
            pad.y = 61;
            look.lerp(pad,photo);
            range += (390-range)*photo;
            angle += (1.06-angle)*photo;
          }
        }
      }
      camera.position.copy(look).add(polar(yaw, angle, range));
      camera.position.x += Math.sin(s.clock * 116) * s.shake * 0.3;
      camera.lookAt(look);
    }
    camera.updateMatrixWorld();
  };
}
