import { expect, it, vi, afterEach } from 'vitest';
import { mastery } from '../src/core/competition';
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
  expect(nextThrow([result(5,'open-gap'),result(0,'lower-return')])).toContain('Bank below');
  expect(nextThrow([result(5,'open-gap')])).toContain('75');
  expect(nextThrow([result(5,'open-gap',1)])).toContain('150');
  expect(nextThrow([result(5,'open-gap',2)])).toContain('speed');
});
