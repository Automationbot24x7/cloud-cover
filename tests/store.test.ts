import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearToday,
  loadScores,
  loadToday,
  saveScore,
  scoresToCsv,
  SHOT_KEY,
  todayStats,
  type ScoreEntry,
} from '../src/game/store';

const KEY = 'cloudcover.scores.v1';
const today = new Date(2026, 0, 2, 12, 0).getTime();
const yesterday = new Date(2026, 0, 1, 23, 59).getTime();
let postMessage: ReturnType<typeof vi.fn>;

/** Returns a score entry with the given tag, score and timestamp. */
function entry(name: string, score: number, at = today): ScoreEntry {
  return { name, score, saved: 3, squad: 5, at };
}

beforeEach(() => {
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
    clear: () => data.clear(),
  });
  postMessage = vi.fn();
  vi.stubGlobal('BroadcastChannel', class {
    onmessage = null;
    postMessage = postMessage;
    close(): void {}
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('store', () => {
  it('loads scores best first, breaking ties by earlier time', () => {
    const later = entry('later', 20, today + 1000);
    const earlier = entry('earlier', 20, today);
    const low = entry('low', 10);
    saveScore(later);
    saveScore(low);
    saveScore(earlier);
    expect(loadScores()).toEqual([earlier, later, low]);
  });

  it('loads only entries from the requested local day', () => {
    const old = entry('old', 100, yesterday);
    const current = entry('current', 10);
    saveScore(old);
    saveScore(current);
    expect(loadToday(today)).toEqual([current]);
    vi.spyOn(Date, 'now').mockReturnValue(today);
    expect(loadToday()).toEqual([current]);
  });

  it('returns the 1-based rank among scores on the entry day', () => {
    saveScore(entry('old', 100, yesterday));
    expect(saveScore(entry('first', 20))).toBe(1);
    expect(saveScore(entry('second', 10))).toBe(2);
    expect(saveScore(entry('new first', 30))).toBe(1);
  });

  it('loads corrupt JSON as an empty list', () => {
    localStorage.setItem(KEY, '{broken');
    expect(loadScores()).toEqual([]);
    localStorage.setItem(KEY, '{}');
    expect(loadScores()).toEqual([]);
  });

  it('clears only the requested day and notifies listeners', () => {
    const old = entry('old', 10, yesterday);
    const future = entry('future', 20, new Date(2026, 0, 3, 0, 0).getTime());
    saveScore(old);
    saveScore(entry('one', 30));
    saveScore(entry('two', 40, today + 1000));
    saveScore(future);
    postMessage.mockClear();
    expect(clearToday(today)).toBe(2);
    expect(loadScores()).toEqual([future, old]);
    expect(postMessage).toHaveBeenCalledWith({ type: 'scores-changed' });
    vi.spyOn(Date, 'now').mockReturnValue(today);
    expect(clearToday()).toBe(0);
    expect(loadScores()).toEqual([future, old]);
  });

  it('clears only a replay belonging to the day being cleared', () => {
    const old = JSON.stringify({ day: '2026-01-01', tag: 'OLD' });
    const current = JSON.stringify({ day: '2026-01-02', tag: 'NEW' });
    saveScore(entry('one', 30));
    localStorage.setItem(SHOT_KEY, old);
    expect(clearToday(today)).toBe(1);
    expect(localStorage.getItem(SHOT_KEY)).toBe(old);
    saveScore(entry('two', 40));
    localStorage.setItem(SHOT_KEY, current);
    expect(clearToday(today)).toBe(1);
    expect(localStorage.getItem(SHOT_KEY)).toBeNull();
  });

  it('reports no removals when storage rejects the clear', () => {
    const current = entry('current', 10);
    saveScore(current);
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    postMessage.mockClear();
    expect(clearToday(today)).toBe(0);
    expect(loadScores()).toEqual([current]);
    expect(postMessage).toHaveBeenCalledWith({ type: 'scores-changed' });
  });

  it('formats local dates and times as CSV with escaped fields and CRLF rows', () => {
    const entries = [
      entry('plain', 12, new Date(2026, 0, 2, 3, 4).getTime()),
      entry('A,"B"', 34, new Date(2026, 10, 12, 13, 14).getTime()),
      entry('two\nlines', 56),
    ];
    expect(scoresToCsv(entries)).toBe(
      'date,time,tag,score,saved,squad\r\n' +
      '2026-01-02,03:04,plain,12,3,5\r\n' +
      '2026-11-12,13:14,"A,""B""",34,3,5\r\n' +
      '2026-01-02,12:00,"two\nlines",56,3,5',
    );
    expect(scoresToCsv([])).toBe('date,time,tag,score,saved,squad');
    expect(entries[1].name).toBe('A,"B"');
  });

  it('returns zero statistics for no runs and rounded statistics for today', () => {
    expect(todayStats(today)).toEqual({ runs: 0, best: 0, average: 0 });
    saveScore(entry('old', 1000, yesterday));
    saveScore(entry('one', 10));
    saveScore(entry('two', 20));
    saveScore(entry('three', 26));
    expect(todayStats(today)).toEqual({ runs: 3, best: 26, average: 19 });
    vi.spyOn(Date, 'now').mockReturnValue(today);
    expect(todayStats()).toEqual({ runs: 3, best: 26, average: 19 });
  });

  it('retains all runs on the newest day and fills up to 500 with the best older runs', () => {
    const old = Array.from({ length: 500 }, (_, score) => entry(`old${score}`, score + 1000, yesterday));
    localStorage.setItem(KEY, JSON.stringify(old));
    const first = entry('first', 10, today);
    expect(saveScore(first)).toBe(1);
    expect(loadScores()).toHaveLength(500);
    expect(loadScores()).not.toContainEqual(old[0]);

    const todays = Array.from({ length: 500 }, (_, i) => entry(`run${i}`, 20 + i % 10, today + i + 1));
    for (const run of todays) expect(saveScore(run)).toBeGreaterThan(0);
    const tied = entry('tied', 29, today + 501);
    const low = entry('low', -1, today + 502);
    const leader = entry('leader', 100, today + 503);
    expect(saveScore(tied)).toBe(51);
    expect(saveScore(low)).toBe(503);
    expect(saveScore(leader)).toBe(1);

    const expected = [first, ...todays, tied, low, leader]
      .sort((a, b) => b.score - a.score || a.at - b.at);
    expect(loadToday(today)).toEqual(expected);
    expect(loadToday(today).slice(0, 10)).toEqual(expected.slice(0, 10));
    expect(loadToday(today).slice(0, 10).map((score) => score.name)).toEqual([
      'leader', 'run9', 'run19', 'run29', 'run39', 'run49', 'run59', 'run69', 'run79', 'run89',
    ]);
    expect(loadScores()).toHaveLength(504);
    const total = expected.reduce((sum, e) => sum + e.score, 0);
    expect(todayStats(today)).toEqual({ runs: 504, best: 100, average: Math.round(total / 504) });
    const csvRows = scoresToCsv(loadToday(today)).split('\r\n');
    expect(csvRows).toHaveLength(505);
    expect(csvRows[1]).toContain(',leader,100,3,5');
    expect(csvRows[504]).toContain(',low,-1,3,5');
    expect(JSON.parse(localStorage.getItem(KEY) ?? 'null')).toHaveLength(504);

    const raw = localStorage.getItem(KEY);
    expect(saveScore(entry('discarded old', 9999, yesterday))).toBe(0);
    expect(localStorage.getItem(KEY)).toBe(raw);
  });

  it('ranks identical entries after the already committed entry', () => {
    const run = entry('AAA', 42);
    expect(saveScore(run)).toBe(1);
    expect(saveScore({ ...run })).toBe(2);
    expect(loadToday(today)).toEqual([run, run]);
  });

  it('keeps actual today complete even when a v1 record is future-dated', () => {
    vi.spyOn(Date, 'now').mockReturnValue(today);
    const tomorrow = new Date(2026, 0, 3, 12).getTime();
    const current = Array.from({ length: 501 }, (_, i) => entry(`current${i}`, i, today + i));
    localStorage.setItem(KEY, JSON.stringify([...current, entry('future', 1000, tomorrow)]));
    expect(saveScore(entry('new', -1, today + 1000))).toBe(502);
    expect(loadToday(today)).toHaveLength(502);
    expect(todayStats(today)).toEqual({ runs: 502, best: 500, average: Math.round((125250 - 1) / 502) });
    expect(loadToday(tomorrow)).toEqual([entry('future', 1000, tomorrow)]);
  });

  it('trims an overfull prior day to its best entries after the next day starts', () => {
    const old = Array.from({ length: 501 }, (_, i) => entry(`old${i}`, i, yesterday - i));
    localStorage.setItem(KEY, JSON.stringify(old));
    expect(saveScore(entry('new', 1))).toBe(1);
    expect(loadScores()).toHaveLength(500);
    expect(loadToday(yesterday)).toHaveLength(499);
    expect(loadToday(yesterday).map((score) => score.score)).toEqual(
      Array.from({ length: 499 }, (_, i) => 500 - i),
    );
  });

  it('never overwrites scores after a blocked read, even when writes are allowed', () => {
    const existing = JSON.stringify([entry('OLD', 100, today)]);
    localStorage.setItem(KEY, existing);
    const get = vi.spyOn(localStorage, 'getItem').mockImplementation(() => { throw new DOMException('blocked', 'SecurityError'); });
    const set = vi.spyOn(localStorage, 'setItem');
    expect(saveScore(entry('NEW', 10))).toBe(0);
    expect(clearToday(today)).toBe(0);
    expect(set).not.toHaveBeenCalled();
    get.mockRestore();
    expect(localStorage.getItem(KEY)).toBe(existing);
    expect(saveScore(entry('NEW', 10))).toBe(2);
    expect(loadScores()).toHaveLength(2);
  });

  it.each(['', '{broken', '{}', '[{"name":"OK","score":2,"saved":3,"squad":5,"at":1},null]'])(
    'does not replace malformed stored data: %s', (raw) => {
      localStorage.setItem(KEY, raw);
      const set = vi.spyOn(localStorage, 'setItem');
      expect(saveScore(entry('NEW', 10))).toBe(0);
      expect(clearToday(today)).toBe(0);
      expect(set).not.toHaveBeenCalled();
      expect(localStorage.getItem(KEY)).toBe(raw);
    },
  );

  it('does not clear a valid current score or its replay from a partially malformed list', () => {
    const raw = JSON.stringify([entry('OLD', 10), null]);
    localStorage.setItem(KEY, raw);
    localStorage.setItem(SHOT_KEY, 'replay');
    const set = vi.spyOn(localStorage, 'setItem');
    const remove = vi.spyOn(localStorage, 'removeItem');
    expect(clearToday(today)).toBe(0);
    expect(set).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    expect(localStorage.getItem(KEY)).toBe(raw);
    expect(localStorage.getItem(SHOT_KEY)).toBe('replay');
  });

  it.each(['QuotaExceededError', 'SecurityError'])('reports %s writes as failed without changing scores', (name) => {
    const old = entry('OLD', 100, yesterday);
    localStorage.setItem(KEY, JSON.stringify([old]));
    const set = vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new DOMException('blocked', name); });
    postMessage.mockClear();
    expect(saveScore(entry('NEW', 10))).toBe(0);
    expect(loadScores()).toEqual([old]);
    expect(postMessage).not.toHaveBeenCalled();
    set.mockRestore();
    expect(saveScore(entry('NEW', 10))).toBe(1);
    expect(loadScores()).toHaveLength(2);
  });

  it('returns the committed rank without relying on a second storage read', () => {
    const get = vi.spyOn(localStorage, 'getItem');
    get.mockImplementationOnce(() => null).mockImplementation(() => { throw new Error('blocked'); });
    expect(saveScore(entry('NEW', 10))).toBe(1);
    get.mockRestore();
    expect(loadToday(today)).toEqual([entry('NEW', 10)]);
  });
});