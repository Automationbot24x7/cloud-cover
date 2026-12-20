import { afterEach, expect, it, vi } from 'vitest';
import { chase, mastery } from '../src/core/competition';
import { scoreThrow } from '../src/core/resolution';
import { sfx } from '../src/game/audio';
import { createGame } from '../src/game/game';
import { LEVELS } from '../src/game/levels';
import { initialLiveView, reduceLive } from '../src/game/live';
import { loadShot, reconstruct, replayLoop, saveShot, selectShot } from '../src/game/replay';
import { spectatorPoses } from '../src/game/spectator';
import { TIMING } from '../src/game/state';
import { clearToday, loadToday, saveScore, SHOT_KEY } from '../src/game/store';
import { BANK_NOTES, RESCUE } from '../src/game/voices';

vi.hoisted(() => vi.stubGlobal('Image', class {}));
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
function storage() {
  const map = new Map<string,string>();
  vi.stubGlobal('localStorage', {
    getItem: (k:string) => map.get(k) ?? null,
    setItem: (k:string,v:string) => map.set(k,v),
    removeItem: (k:string) => map.delete(k),
  });
  vi.stubGlobal('BroadcastChannel',undefined);
  return map;
}

function clean() {
  const game = createGame({}, { maps:[LEVELS[0]] });
  game.start();
  game.update(TIMING.intro);
  const a = 16*Math.PI/180;
  game.pointer({x:250+500*Math.cos(a), y:340+500*Math.sin(a)});
  game.press();
  game.update(1.2);
  game.release();
  const s = game.state;
  expect(s.thrown!.bounces).toBeGreaterThanOrEqual(2);
  game.update(s.flightDuration);
  const round = s.resolution!;
  expect(round.result.saved).toBe(5);
  const shot = selectShot(null,round,0,s.timeLeft)!;
  return { game, s, round, shot };
}

it('shows a strict target with the final multiplier, elapsed time and the last attainable point',()=>{
  expect(chase(20,null,6,true)).toMatchObject({target:null,need:0});
  expect(chase(2000,2000,2,true)).toEqual({target:2001,need:1,ceiling:2875,outOfReach:false});
  expect(chase(2000,3724,1,true)).toMatchObject({ceiling:1725,outOfReach:false});
  expect(chase(2000,3725,1,true)).toMatchObject({outOfReach:true});
  expect(chase(2000,3724,1,true,0.5)).toMatchObject({ceiling:1575,outOfReach:true});
  expect(chase(2001,2000,0,true)).toMatchObject({need:0,outOfReach:false});
});

it('adds every displayed point including half-point rounding and counts only clean chains',()=>{
  const {round:{result:r}} = clean();
  const missed = {...r,ratio:0.75,grade:2 as const,saved:4,bounces:5,...scoreThrow(0.75,5,0.6,false)};
  const final = {...r,pro:true,...scoreThrow(1,r.bounces,0.505,true)};
  const stats = mastery([r,missed,final]);
  expect(stats).toMatchObject({chain:r.bounces,perfect:2,saved:14,best:final,extra:526});
  expect(stats.cover+stats.banks+stats.speed+stats.extra).toBe(r.points+missed.points+final.points);
  expect(missed.points).toBeLessThan(scoreThrow(1,0,0.6,false).points);
  expect(scoreThrow(1,5,1,true)).toEqual(scoreThrow(1,2,1,true));
  expect(scoreThrow(0.99,5,1,false).styleBonus).toBe(75);
});

it('replays exact contacts, flight clock, coverage, points and arrivals after a storage round trip',()=>{
  const data = storage();
  const {round,shot,s} = clean();
  expect(saveShot(shot,'SKY','today')).toBe(true);
  expect(saveShot(shot,'TIE','today')).toBe(false);
  expect(loadShot('tomorrow')).toBeNull();
  const saved = loadShot('today')!;
  expect(saved.tag).toBe('SKY');
  const replay = reconstruct(saved)!;
  expect(replay.round).toEqual(round);
  expect(replay.flight).toEqual(s.flight);
  const loop = replayLoop(saved);
  for (const {eventAt} of round.runners) {
    const view = loop.sample((0.45+s.flightDuration+eventAt+0.001)/0.62);
    expect(view.status).toBe('crossing');
    expect(spectatorPoses(s.level,view,0).filter(p=>p.arrived)).toHaveLength(round.runners.filter(r=>r.eventAt<=eventAt).length);
  }
  const end = loop.sample((0.5+s.flightDuration+TIMING.reveal)/0.62);
  expect(end.lastResult).toMatchObject({saved:5,points:round.result.points});
  const next = reduceLive(end,{type:'round',index:0,levelId:'doorway',total:6,intro:true});
  expect(next).toMatchObject({resolution:null,flight:null,lastResult:null,status:'intro'});
  data.set(SHOT_KEY,JSON.stringify({...saved,points:9000}));
  expect(loadShot('today')).toBeNull();
  data.set(SHOT_KEY,'broken');
  expect(loadShot('today')).toBeNull();
  const house = replayLoop(null);
  for (const show of [house, loop]) {
    const frame = show.sample(show.crossingAt);
    expect(frame.status).toBe('crossing');
    expect(frame.resolution?.result).toEqual(show.result);
  }
  expect(house.sample(4).resolution?.result.saved).toBe(5);
});

it('never promotes uncommitted tags or leaks late percentages across a snapshot',()=>{
  storage();
  const {round} = clean();
  let v = reduceLive(initialLiveView(),{type:'round',index:5,total:6,levelId:'open-gap',leader:1200});
  v = reduceLive(v,{type:'aim',marker:{x:1,y:2},ratio:0.83,charging:true});
  expect(v.ratio).toBeNull();
  v = reduceLive(v,{type:'cloud',resolution:round,...round.cloud});
  expect(v.status).toBe('crossing');
  v = reduceLive(v,{type:'result',...round.result,score:1201});
  v = structuredClone(reduceLive(v,{type:'summary',score:1201,saved:5,squad:30}));
  expect(v).toMatchObject({entry:'pending',receipt:null,results:[round.result]});
  expect(reduceLive(v,{type:'idle'}).receipt).toBeNull();
  const receipt = {name:'JET',at:1,rank:1,record:true,highlight:true};
  const failure = reduceLive(v,{type:'commit',receipt:null});
  expect(reduceLive(failure,{type:'commit',receipt})).toMatchObject({entry:'failed',receipt:null});
  expect(reduceLive(v,{type:'commit',receipt})).toMatchObject({entry:'saved',receipt});
});

it('ranks exact ties behind the leader, preserves a new day and reports denied writes',()=>{
  const map = storage();
  const entry = {name:'SKY',score:101,saved:4,squad:5,at:Date.now()};
  map.set('cloudcover.scores.v1',JSON.stringify(Array.from({length:500},(_,i)=>({...entry,score:200+i,at:entry.at-86400000}))));
  expect(saveScore(entry)).toBe(1);
  expect(saveScore({...entry,name:'TIE',at:entry.at+1})).toBe(2);
  expect(loadToday()[0].name).toBe('SKY');
  saveShot(clean().shot,'SKY');
  expect(clearToday()).toBe(2);
  expect(loadShot()).toBeNull();
  vi.spyOn(localStorage,'setItem').mockImplementation(()=>{throw Error('blocked');});
  expect(saveScore(entry)).toBe(0);
  expect(loadToday()).toEqual([]);
});

it('keeps the notes distinct and schedules all contacts and runner beats on a missed frame',()=>{
  const b = vi.spyOn(sfx,'bounce'), bell = vi.spyOn(sfx,'safe');
  const {round,s,game} = clean();
  game.update(TIMING.reveal);
  const impacts = s.flight!.impacts;
  expect(b.mock.calls.map(c=>c[2]??0)).toEqual(impacts.map(i=>i.at-impacts[0].at));
  expect(bell).toHaveBeenCalledTimes(5);
  for (const [i,r] of round.runners.entries()) {
    expect(bell.mock.calls[i][1]!-bell.mock.calls[0][1]!).toBeCloseTo(r.eventAt-round.runners[0].eventAt);
  }
  expect(new Set(RESCUE).size).toBe(5);
  expect([...BANK_NOTES].sort((a,b)=>a-b)).toEqual(BANK_NOTES);
});

it('qualifies only clean banks and keeps the best saved throw across players',()=>{
  storage();
  const {round,shot,s} = clean();
  const result = round.result;
  const direct = { ...round, result:{...result,bounces:0} };
  const miss = { ...round, result:{...result,grade:2 as const,saved:4} };
  expect(selectShot(null,direct,0,5)).toBeNull();
  expect(selectShot(null,miss,0,5)).toBeNull();
  expect(selectShot({...shot,banks:1},round,0,s.timeLeft)).toEqual(shot);
  expect(selectShot({...shot,banks:5},round,0,s.timeLeft)?.banks).toBe(5);
  const slow = {...shot,timeLeft:0,points:result.points-result.timeBonus};
  expect(saveShot(slow,'OLD')).toBe(true);
  expect(saveShot(shot,'NEW')).toBe(true);
  expect(saveShot(slow,'LOW')).toBe(false);
  expect(loadShot()?.tag).toBe('NEW');
});

it('does not replace a highlight when its existing value cannot be read',()=>{
  const data = storage();
  const {shot} = clean();
  expect(saveShot(shot,'OLD')).toBe(true);
  const previous = data.get(SHOT_KEY);
  const write = vi.spyOn(localStorage,'setItem');
  vi.spyOn(localStorage,'getItem').mockImplementation(()=>{ throw new DOMException('blocked','SecurityError'); });
  expect(saveShot(shot,'NEW')).toBe(false);
  expect(write).not.toHaveBeenCalled();
  expect(data.get(SHOT_KEY)).toBe(previous);
});

it('keeps a committed score when the separate highlight write fails',()=>{
  storage();
  const {shot} = clean();
  const at = Date.now();
  expect(saveScore({name:'JET',score:1234,saved:5,squad:5,at})).toBe(1);
  const set = localStorage.setItem.bind(localStorage);
  vi.spyOn(localStorage,'setItem').mockImplementation((key,value)=>{
    if (key === SHOT_KEY) throw new DOMException('full','QuotaExceededError');
    set(key,value);
  });
  expect(saveShot(shot,'JET')).toBe(false);
  expect(loadToday(at).map(e=>e.name)).toEqual(['JET']);
  expect(loadShot()).toBeNull();
});

it('recovers from a reload without inferring outcomes from the wall clock',()=>{
  const {round,s} = clean();
  let v = reduceLive(initialLiveView(),{type:'round',index:0,total:6,levelId:'open-gap',intro:true});
  v = reduceLive(v,{type:'frame',elapsed:0.77});
  expect(v).toMatchObject({status:'intro',elapsed:0.77});
  v = reduceLive(v,{type:'flight',marker:s.canister,flight:s.flight!});
  for(const hit of s.flight!.impacts) {
    v = structuredClone(reduceLive(v,{type:'frame',elapsed:hit.at}));
    expect(v.flight!.impacts.find(i=>i.at===v.elapsed)).toEqual(hit);
  }
  v = reduceLive(v,{type:'cloud',...round.cloud,resolution:round});
  v = structuredClone(reduceLive(v,{type:'frame',elapsed:round.runners[4].eventAt-0.001}));
  const poses = spectatorPoses(s.level,v,Date.now()+90000);
  expect(poses.filter(p=>p.arrived)).toHaveLength(4);
  expect(poses[4].last).toBe(true);
  expect(v.totalScore).toBe(0);
  v = reduceLive(v,{type:'result',...round.result,score:round.result.points});
  expect(v).toMatchObject({status:'result',totalScore:round.result.points,saved:5});
});

it('separates a descending last OUT from the four safe notes on a stalled frame',()=>{
  const g = createGame({}, {maps:[LEVELS[0]]});
  g.start();
  g.update(TIMING.intro);
  g.pointer({x:800,y:440});
  g.press();
  g.update((Math.hypot(550,100)-60)/1150);
  g.release();
  g.update(g.state.flightDuration);
  const safe=vi.spyOn(sfx,'safe'), out=vi.spyOn(sfx,'spotted'), encore=vi.spyOn(sfx,'encore');
  g.update(TIMING.reveal);
  expect(safe).toHaveBeenCalledTimes(4);
  expect(out).toHaveBeenCalledOnce();
  expect(out.mock.calls[0][0]).toBe(4);
  expect(out.mock.calls[0][1]!-safe.mock.calls[3][1]!).toBeCloseTo(0.255);
  expect(encore).not.toHaveBeenCalled();
});
