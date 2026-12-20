import { it, expect, vi } from 'vitest';
import { PerspectiveCamera } from 'three';
import { createGame } from '../src/game/game';
import { LEVELS, WORLD, ARENA } from '../src/game/levels';
import { at, director, rest, chooseShot } from '../src/game/camera';
import { billow, contacts, smokeScale } from '../src/game/bloom';
import { readoutPosition } from '../src/game/readout';
import { placing } from '../src/game/hud';
import { TIMING, arrival, finaleAge, finalePush } from '../src/game/state';
import { squadPoses } from '../src/game/squad';
import { inset } from '../src/game/deck';

vi.hoisted(() => vi.stubGlobal('Image', class {}));
const lens = () => new PerspectiveCamera(30, 16/9, 10, 9000);

it('keeps rank, ties and next place consistent with the local board', () => {
  expect(placing(700,[910,720,700])).toEqual({rank:4, next:3, gap:1, target:701});
  expect(placing(700,[910,720,690])).toEqual({rank:3, next:2, gap:21, target:721});
  expect(placing(700,[910,700,700])).toEqual({rank:4, next:2, gap:1, target:701});
  expect(placing(950,[910],1000)).toEqual({rank:1, next:1, gap:50, target:1000});
});

it('fits the whole deck, including the near rail, while aiming', () => {
  const c = lens();
  rest(c);
  for (const x of [ARENA.x, ARENA.x+ARENA.w]) for (const y of [ARENA.y, ARENA.y+ARENA.h]) {
    const v = at({x,y}).project(c);
    expect(Math.abs(v.x)).toBeLessThan(0.99);
    expect(Math.abs(v.y)).toBeLessThan(0.84);
  }
});

it.each(LEVELS)('keeps the landing label off the lane and pads on $id', level => {
  const c = lens();
  rest(c);
  const {a,b} = level.crossing;
  for (const perspective of [true,false]) {
    const project = (x:number,y:number) => {
      const v = at({x,y}).project(c);
      return perspective ? {x:(1+v.x)*800,y:(1-v.y)*450} : {x,y};
    };
    const lane = Array.from({length:21}, (_,i) => project(a.x+(b.x-a.x)*i/20,a.y+(b.y-a.y)*i/20));
    let nearest = Infinity;
    for (let x=50;x<=1550;x+=75) for (let y=110;y<=850;y+=74) {
      const m = project(x,y);
      const label = readoutPosition(m,project(x+level.cloudRadius,y).x-m.x,m,lane);
      if (label.x < 0 || label.y < 110 || label.x+132>WORLD.w || label.y+86>WORLD.h-60) throw Error('clipped readout');
      for (const p of lane) nearest = Math.min(nearest,Math.hypot(
        Math.max(0,Math.abs(p.x-label.x-66)-66),Math.max(0,Math.abs(p.y-label.y-43)-43)));
    }
    expect(nearest).toBeGreaterThan(86);
  }
});

it.each(LEVELS)('settles $id and frames the squad between both strips', level => {
  const g = createGame({}, { maps:[level] });
  const s = g.state, c = lens();
  const update = director(c);
  g.start();
  g.update(TIMING.intro-0.01);
  update(s,false,false);
  expect(arrival(s,0.52,0.39)).toBe(1);
  const aim = c.matrixWorld.clone();
  g.update(0.02);
  update(s,false,false);
  expect(c.matrixWorld).toEqual(aim);
  for (const p of level.blocks) {
    expect(inset(p,8).every(v=>Number.isFinite(v.x+v.y))).toBe(true);
  }
  g.press();
  g.update(0.45);
  g.release();
  g.update(s.flightDuration);
  const r = s.resolution!;
  expect(smokeScale(r.runners.at(-1)!.eventAt)).toBe(1);
  expect(smokeScale(TIMING.reveal - 0.2)).toBeCloseTo(0.46, 2);
  expect(smokeScale(TIMING.reveal)).toBe(0);
  expect(chooseShot(level,r.cloud).range).toBeLessThan(950);
  for (const p of contacts(r.coverage)) {
    expect(r.coverage.lines.some(l=>l.state==='cloud' && l.end===p)).toBe(true);
  }
  for (let frame=0;frame<86;frame++) {
    update(s,false,false);
    for (const p of squadPoses(s)) {
      if (s.phaseTime > 0.95 || s.phase==='result') for (const h of [0,62+p.hop]) {
        const v = at(p,h).project(c);
        if (Math.abs(v.x)>0.95 || v.y>0.71 || v.y< -0.79) throw Error('runner outside picture');
      }
    }
    const radius = level.cloudRadius;
    s.puffs.forEach((p,i)=>{
      const lobe = billow(p,i,radius,s.phaseTime,s.clock);
      if (Math.hypot(lobe.x,lobe.y)+lobe.r>radius+1e-6) throw Error('outside scored circle');
    });
    update(s,true,false);
    expect(c.matrixWorld).toEqual(aim);
    g.update(1/30);
  }
});

it('times a daily six with planning, a return charge and tag entry', () => {
  const g = createGame();
  let elapsed=0;
  const step = () => { g.update(1/60); elapsed+=1/60; };
  g.start();
  for (let i=0;i<6;i++) {
    while (g.state.phase==='intro') step();
    expect(g.state.phase).toBe('aim');
    while (g.state.phaseTime < g.state.level.seconds-3.5) step();
    g.press();
    for (let frame=0;frame<180;frame++) step();
    g.release();
    expect(g.state.phase).toBe('flight');
    while (['flight','reveal','result'].includes(g.state.phase)) step();
  }
  expect(g.state.phase).toBe('summary');
  expect(g.state.results).toHaveLength(6);
  console.log('Six maps at 60 Hz',elapsed,'with 8s entry and 10s saved',elapsed+18);
  expect(elapsed+18).toBeLessThan(120);
  expect(6*(10+TIMING.intro+TIMING.reveal+TIMING.result+1.41+5/20)+45).toBeLessThan(175);
});

it('keeps the reveal outside the scoring clock and retains the fifth landing', () => {
  const g = createGame({}, {maps:[LEVELS[0]]});
  g.start();
  g.update(TIMING.intro);
  g.pointer({x:250+500*Math.cos(16*Math.PI/180), y:340+500*Math.sin(16*Math.PI/180)});
  g.press();
  g.update((1440-60)/1150);
  g.release();
  const remaining = g.state.timeLeft;
  g.update(g.state.flightDuration);
  const resolution = g.state.resolution!;
  expect(resolution.result.saved).toBe(5);
  expect(contacts(resolution.coverage).length).toBeGreaterThan(0);
  g.update(resolution.runners[4].eventAt + 0.13);
  expect(squadPoses(g.state).every(p=>p.arrived && p.cheer > 0 && p.hop > 20)).toBe(true);
  expect(g.state.timeLeft).toBe(remaining);
});


it.each([
  ['far-shelf',1283.468,563.007,1920],
  ['south-arc',551.798,331.984,2200],
  ['reverse-arc',1088.779,402.691,1280],
  ['crossfire',-68.827,482.236,2640],
] as const)('frames all five on %s only after the final save', (id,x,y,distance) => {
  const level = LEVELS.find(l => l.id === id)!;
  const g = createGame({}, {maps:[level]});
  const s = g.state;
  g.start();
  g.update(TIMING.intro);
  s.pro = true;
  g.pointer({x,y});
  g.press();
  g.update((distance-60)/1150);
  g.release();
  g.update(s.flightDuration);
  const round = s.resolution!;
  expect(round.result.grade).toBe(3);
  const c = lens(), update = director(c);
  g.update(round.runners.at(-1)!.eventAt-.01);
  expect(finaleAge(s)).toBeLessThan(0);
  expect(finalePush(s)).toBe(0);
  g.update(TIMING.reveal-s.phaseTime);
  expect(finaleAge(s)).toBeCloseTo(.44);
  for (let i=0; i<42; i++) {
    update(s,false,false);
    for (const p of round.runners) {
      for (const h of [5,115]) {
        const v = at(p.position,h).project(c);
        expect(Math.abs(v.x)).toBeLessThan(.94);
        expect(v.y).toBeLessThan(.72);
        expect(v.y).toBeGreaterThan(-.81);
      }
    }
    g.update(1/30);
  }
  expect(finalePush(s)).toBe(1);
  update(s,true,false);
  const fixed = lens();
  rest(fixed);
  expect(c.matrixWorld).toEqual(fixed.matrixWorld);
  s.pro = false;
  expect(finalePush(s)).toBe(0);
  s.pro = true;
  round.result.grade = 2;
  expect(finalePush(s)).toBe(0);
});
