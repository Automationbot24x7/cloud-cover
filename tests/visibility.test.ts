import { expect, it, vi } from 'vitest';
import { laneCover, padPosition, resolveRound } from '../src/core/resolution';
import { computeThrow } from '../src/core/throw';
import { crossingSamples } from '../src/core/vision';
import { LEVELS, THROW, wallsOf } from '../src/game/levels';
import { initialLiveView, reduceLive } from '../src/game/live';
import { spectatorPoses } from '../src/game/spectator';
import { posesAt } from '../src/game/squad';

vi.hoisted(() => vi.stubGlobal('Image', class {}));

it('separates all five crests on both pads of every course', () => {
  for (const { crossing } of LEVELS) for (const end of [false, true]) {
    const points = Array.from({ length: 5 }, (_, i) => padPosition(crossing,i,end));
    for (const [i,p] of points.entries()) for (const q of points.slice(i+1)) {
      expect(Math.hypot(p.x-q.x,p.y-q.y)).toBeGreaterThan(36);
    }
  }
});

it('shows the scored danger even with a second camera blocked, in either order', () => {
  const crossing = { a:{x:200,y:500}, b:{x:500,y:200} };
  const thrower = {x:150,y:200};
  const front = {x:150,y:350}, back = {x:550,y:350};
  const point = {x:350,y:350};
  for (const watchers of [[front,back],[back,front]]) {
    const level = {id:'test', crossing, watchers, seconds:10, cloudRadius:70};
    const round = resolveRound(level,[],computeThrow(thrower,{x:250,y:350},[],THROW),5,false);
    expect(laneCover(crossing,round,point)).toBe('exposed');
    for (const sample of crossingSamples(level)) {
      const seen = round.coverage.lines.some(l=>(l.to.x===sample.x && l.to.y===sample.y && l.state==='open'));
      expect(laneCover(crossing,round,sample)==='exposed').toBe(seen);
    }
  }
});

it('distinguishes a distant screen, immersion and emergence on a safe pad', () => {
  const level = LEVELS[0], walls = wallsOf(level);
  const resolve = (x:number) => resolveRound(level,walls,
    computeThrow(level.thrower,{x,y:440},walls,THROW),5,false);
  const point = {x:800,y:440};
  expect(laneCover(level.crossing,resolve(1100),point)).toBe('behind');
  const round = resolve(800);
  expect(laneCover(level.crossing,round,point)).toBe('inside');
  const at = (time:number) => posesAt(level.crossing,round.runners,time,1,round);
  expect(at(1.34)[0].cover).toBe('inside');
  expect(at(3).map(p=>p.cover)).toEqual(['pad','pad','pad','pad','exposed']);
});

it('keeps in-motion cover on the board in sync through a cloned live message', () => {
  const level = LEVELS[0], walls = wallsOf(level);
  const seen = new Set<string>();
  for (const x of [380,800,1100]) {
    const shot = computeThrow(level.thrower,{x,y:440},walls,THROW);
    const resolution = resolveRound(level,walls,shot,5,false);
    const view = reduceLive(initialLiveView(), structuredClone({
      type: 'cloud' as const, ...resolution.cloud, resolution,
    }));
    for (let i=0; i<90; i++) {
      const elapsed = 0.9 + i/60;
      const frame = reduceLive(view, {type:'frame', elapsed});
      const player = posesAt(level.crossing,resolution.runners,elapsed,1,resolution);
      const board = spectatorPoses(level,frame,90_000);
      expect(board).toEqual(player);
      board.forEach(p => seen.add(p.cover));
    }
  }
  expect(seen).toEqual(new Set(['pad','inside','behind','exposed']));
});
