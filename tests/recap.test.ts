import { expect, it, vi, afterEach } from 'vitest';
import { LEVELS } from '../src/game/levels';
import { routeCue } from '../src/game/routeCue';
import { mastery, nextTarget } from '../src/core/competition';
import { scoreThrow, type RoundResult } from '../src/core/resolution';
import { fillCard, nextThrow } from '../src/game/recap';

function result(saved: number, levelId: string, bounces = 0, pro = false): RoundResult {
  const ratio = saved/5;
  return { levelId, saved, ratio, grade: saved === 5 ? 3 : 0, pro, bounces,
    ...scoreThrow(ratio,bounces,0.6,pro) };
}

class Item {
  children: Item[] = [];
  className = '';
  classList = { add:(name:string) => { this.className += ' '+name; } };
  dataset = {};
  textContent = '';
  replaceChildren() { this.children = []; }
  append(...items: Item[]) { this.children.push(...items); }
  setAttribute() {}
}

afterEach(()=>vi.unstubAllGlobals());

it('prints each saved count, the best score and the final multiplier only where earned', () => {
  vi.stubGlobal('document',{ createElement:()=>new Item() });
  const list = new Item();
  const results = [5,0,1,3,4,2].map((n,i)=>result(n,'open-gap',i,i===5));
  const sheet = list as unknown as HTMLElement;
  fillCard(sheet,results,mastery(results).best!);
  expect(list.children.map(row=>row.children[2].children.filter(face=>face.className==='safe').length))
    .toEqual([5,0,1,3,4,2]);
  expect(list.children.map(row=>row.children[1].textContent)).toEqual(['BEST','','','','','']);
  expect(list.children.map(row=>row.children[3].textContent)).toEqual(['','','','','','1.5X']);
  fillCard(sheet,Array(18).fill(results[3]),results[3]);
  expect(list.children).toHaveLength(18);
  expect(list.children[17].children[2].textContent).toBe('3/5');
  const miss = result(0,'open-gap');
  fillCard(sheet,[miss],miss);
  expect(list.children[0].children[1].textContent).toBe('');
});

it('gives a route cue for the missed course and bonus advice after a clean run', () => {
  expect(nextThrow([result(5,'open-gap'),result(0,'lower-return')])).toContain('BANK BELOW');
  expect(nextThrow([result(5,'open-gap')])).toContain('75');
  expect(nextThrow([result(5,'open-gap',1)])).toContain('150');
  expect(nextThrow([result(5,'open-gap',2)])).toContain('speed');
});

it('keeps a short cue on every bank course', () => {
  for (const level of LEVELS.filter(level=>level.tier >= 3)) {
    expect(routeCue(level)).not.toBe('BLOCK THE ORANGE LIGHT');
    expect(routeCue(level).length).toBeLessThanOrEqual(30);
  }
});

it('points the leader at par until they reach it, then one point higher', () => {
  expect(nextTarget(6090,6300)).toBe(6300);
  expect(nextTarget(6300,6300)).toBe(6301);
  expect(nextTarget(7240,6300)).toBe(7241);
});

it('ties coaching to the specific throw including on duplicate practice maps', () => {
  const a = result(4,'open-gap'), b = result(1,'open-gap');
  const advice = new WeakMap([[a,'HOLD LONGER'],[b,'RELEASE SOONER']]);
  expect(nextThrow([a,b],advice)).toContain('RELEASE SOONER');
  expect(nextThrow([a],advice)).toContain('HOLD LONGER');
});

it('targets the biggest recoverable cover loss and counts the final multiplier once', () => {
  const regular = result(2,'open-gap');
  const final = result(2,'far-shelf',2,true);
  const advice = new WeakMap([[final,'HOLD LONGER']]);
  expect(nextThrow([regular,final],advice)).toBe('FAR SHELF   /   HOLD LONGER   /   5 SAFE = +720 COVER');
  expect(nextThrow([result(0,'open-gap'),final])).toContain('+800 COVER');
  expect(nextThrow([result(5,'open-gap')])).not.toContain('5 SAFE =');
});

it('keeps the final cover tip in whole points for either side of a rounding boundary', () => {
  const final = result(4,'far-shelf',3,true);
  const shot = (time: number) => ({...final, ratio:775/800, ...scoreThrow(775/800,3,time,true)});
  expect(shot(.15).points).toBe(1320);
  expect(nextThrow([shot(.15)])).toContain('+38 COVER');
  expect(nextThrow([shot(.155)])).toContain('+37 COVER');
});
