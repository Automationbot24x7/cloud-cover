import { afterEach, expect, it, vi } from 'vitest';
import page from '../index.html?raw';
import { scoreThrow } from '../src/core/resolution';
import { createHud, rankFor } from '../src/game/hud';
import { LEVELS } from '../src/game/levels';
import type { GameState, RoundResult } from '../src/game/state';
import { loadToday, saveScore } from '../src/game/store';

const effects = vi.hoisted(() => ({ ui: vi.fn(), record: vi.fn(), portrait: vi.fn() }));
vi.mock('../src/game/audio', () => ({ sfx: { ui: effects.ui, record: effects.record } }));
vi.mock('../src/game/portrait', () => ({ drawCourier: effects.portrait }));
vi.mock('../src/game/meter', () => ({ releaseMeter: () => ({ frame: () => false, review: () => '' }) }));

it('awards the top flock rank at 28 rescues in a six-round run', () => {
  expect(rankFor(27, 30)).toBe('SMOKE PRO');
  expect(rankFor(28, 30)).toBe('FLOCK ACE');
  expect(rankFor(30, 30)).toBe('FLOCK ACE');
});

class ElementFixture extends EventTarget {
  hidden = false;
  disabled = false;
  className = '';
  dataset: Record<string, string> = {};
  children: ElementFixture[] = [];
  style = { opacity: '', transform: '', left: '', top: '', animation: '', setProperty: vi.fn() };
  private text = '';
  classList = {
    add: (name: string) => this.classList.toggle(name, true),
    toggle: (name: string, force?: boolean) => {
      const names = new Set(this.className.split(/\s+/).filter(Boolean));
      const active = force ?? !names.has(name);
      if (active) names.add(name); else names.delete(name);
      this.className = [...names].join(' ');
      return active;
    },
  };

  get textContent(): string { return this.text + this.children.map(child => child.textContent).join(''); }
  set textContent(value: string) { this.text = value; this.children = []; }
  append(...nodes: ElementFixture[]): void { this.children.push(...nodes); }
  replaceChildren(...nodes: ElementFixture[]): void { this.text = ''; this.children = [...nodes]; }
  setAttribute(): void {}
  querySelectorAll(selector: string): ElementFixture[] {
    return this.children.filter(child => selector === '.pip' && child.className.split(/\s+/).includes('pip'));
  }
  click(): void { if (!this.disabled) this.dispatchEvent(new Event('click')); }
}

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

function fixture() {
  vi.useFakeTimers({ toFake: ['Date'] });
  const yesterday = new Date(2026, 11, 20, 23, 59, 0).getTime();
  const today = new Date(2026, 11, 21, 0, 0, 1).getTime();
  vi.setSystemTime(yesterday);
  const nodes = new Map<string, ElementFixture>();
  for (const match of page.matchAll(/<[^>]+\bid="([^"]+)"[^>]*>/g)) {
    const node = new ElementFixture();
    node.hidden = /\shidden(?:\s|>|=)/.test(match[0]);
    node.disabled = /\sdisabled(?:\s|>|=)/.test(match[0]);
    nodes.set(match[1], node);
  }
  const get = (id: string): ElementFixture => {
    const node = nodes.get(id);
    if (!node) throw new Error(`Missing fixture element #${id}`);
    return node;
  };
  vi.stubGlobal('document', { getElementById: (id: string) => nodes.get(id) ?? null, createElement: () => new ElementFixture() });
  const data = new Map<string, string>();
  let writeFails = false;
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { if (writeFails) throw new Error('storage full'); data.set(key, value); },
  });
  vi.stubGlobal('BroadcastChannel', undefined);
  const commit = vi.fn();
  const actions = { play: vi.fn(), reset: vi.fn(), commit, canSave: vi.fn(() => true) };
  const hud = createHud(actions, 6);
  const result: RoundResult = {
    levelId: LEVELS[0].id, ratio: 1, grade: 3, saved: 5, bounces: 0, pro: false,
    ...scoreThrow(1, 0, 1, false),
  };
  return { hud, get, actions, result, yesterday, today, failWrites: () => { writeFails = true; } };
}

function enter(hud: ReturnType<typeof createHud>, tag: string): void {
  for (const key of tag) hud.key(Object.assign(new Event('keydown'), { key }) as KeyboardEvent);
}

it('clears the previous leader from the live chase and an already-visible final banner', () => {
  const { hud, get } = fixture();
  hud.showRound(5, LEVELS[0], 6, 1500, 1000);
  // Only the fields used by the aim frame are needed; the canvas meter is isolated above.
  const state = { phase: 'aim', shownScore: 1000, score: 1000, level: LEVELS[0], roundIndex: 5,
    charging: false, results: [], timeLeft: 10, phaseTime: 0, flightDuration: 0 } as unknown as GameState;
  hud.frame(state);
  expect(get('banner').hidden).toBe(false);
  expect(get('banner-title').textContent).toBe('501 TO TAKE #1');
  expect(get('chase').textContent).toBe('501 TO TAKE #1');

  hud.expireDaily();
  expect(get('banner-title').textContent).not.toContain('501');
  hud.frame(state);
  expect(get('chase').textContent).toBe('GREEN = 5 SAFE');
  expect(effects.record).not.toHaveBeenCalled();
  expect(effects.ui).not.toHaveBeenCalled();
});

it('expires a pending tag, renders today’s table and keeps next-player navigation', () => {
  const { hud, get, actions, result, yesterday, today } = fixture();
  expect(saveScore({ name: 'OLD', score: 1200, saved: 5, squad: 30, at: yesterday })).toBe(1);
  hud.showSummary([result], 2000, 1500);
  enter(hud, 'ABC');
  expect(get('entry').hidden).toBe(false);
  expect(get('save').disabled).toBe(false);
  expect(get('placing').textContent).toBe('BEAT THE LEADER');
  expect(get('summary-par').textContent).not.toBe('');

  vi.setSystemTime(today);
  expect(saveScore({ name: 'NEW', score: 700, saved: 4, squad: 30, at: today })).toBe(1);
  actions.canSave.mockReturnValue(false);
  effects.ui.mockClear();
  hud.expireDaily();
  expect(get('summary').hidden).toBe(false);
  expect(get('entry').hidden).toBe(true);
  expect(get('saved').hidden).toBe(false);
  expect(get('placing').textContent).toBe('UNRANKED');
  expect(get('target').textContent).toBe('START A NEW RUN');
  expect(get('saved-rank').textContent).toBe('PREVIOUS DAY');
  expect(get('summary-kicker').textContent).toBe('RUN COMPLETE');
  expect(get('summary').dataset.record).toBe('false');
  expect(get('summary-par').textContent).toBe('');
  expect(get('summary-board').textContent).toContain('NEW');
  expect(get('summary-board').textContent).not.toContain('OLD');
  hud.key(Object.assign(new Event('keydown'), { key: 'Enter' }) as KeyboardEvent);
  get('save').click();
  expect(actions.commit).not.toHaveBeenCalled();
  expect(loadToday().map(entry => entry.name)).toEqual(['NEW']);
  expect(effects.record).not.toHaveBeenCalled();
  expect(effects.ui).not.toHaveBeenCalled();
  expect(hud.tick(0)).toBe(false);
  get('again').click();
  expect(hud.tick(0)).toBe(true);
});

it('does not celebrate or report a saved score when the storage write fails', () => {
  const { hud, get, actions, result, yesterday, failWrites } = fixture();
  expect(saveScore({ name: 'OLD', score: 1200, saved: 5, squad: 30, at: yesterday })).toBe(1);
  hud.showSummary([result], 2000);
  enter(hud, 'ABC');
  expect(get('save').disabled).toBe(false);
  effects.ui.mockClear();
  effects.portrait.mockClear();
  failWrites();
  get('save').click();
  expect(actions.commit).toHaveBeenCalledOnce();
  expect(actions.commit).toHaveBeenCalledWith(null);
  expect(get('entry').hidden).toBe(true);
  expect(get('saved').hidden).toBe(false);
  expect(get('saved-rank').textContent).toBe('SCORE NOT SAVED');
  expect(get('placing').textContent).toBe('UNRANKED');
  expect(get('summary').dataset.record).toBe('false');
  expect(get('summary-board').textContent).toContain('OLD');
  expect(get('summary-board').textContent).not.toContain('ABC');
  expect(loadToday().map(entry => entry.name)).toEqual(['OLD']);
  expect(effects.record).not.toHaveBeenCalled();
  expect(effects.ui).not.toHaveBeenCalled();
  expect(effects.portrait).not.toHaveBeenCalled();
  get('again').click();
  expect(hud.tick(0)).toBe(true);
});

it('saves and celebrates a genuine new record', () => {
  const { hud, get, actions, result, yesterday } = fixture();
  expect(saveScore({ name: 'OLD', score: 1200, saved: 5, squad: 30, at: yesterday - 1000 })).toBe(1);
  hud.showSummary([result], 2000);
  enter(hud, 'ABC');
  expect(get('save').disabled).toBe(false);
  effects.ui.mockClear();
  get('save').click();
  expect(actions.commit).toHaveBeenCalledOnce();
  expect(actions.commit).toHaveBeenCalledWith({ name: 'ABC', at: yesterday, rank: 1, record: true, lead: 800, highlight: false });
  expect(get('saved-rank').textContent).toBe('ABC   ·   #1 TODAY');
  expect(get('placing').textContent).toBe('NEW HIGH SCORE');
  expect(get('summary').dataset.record).toBe('true');
  expect(get('summary-board').textContent).toContain('ABC');
  expect(loadToday().map(entry => entry.name)).toEqual(['ABC', 'OLD']);
  expect(effects.record).toHaveBeenCalledOnce();
  expect(effects.ui).not.toHaveBeenCalled();
});