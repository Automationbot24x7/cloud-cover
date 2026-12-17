/**
 * Local leaderboard. Everything lives in this browser's localStorage, so a booth
 * laptop needs no network. A BroadcastChannel tells the second-screen board
 * (board.html, same machine) to refresh the moment a score is saved.
 */

export interface ScoreEntry {
  name: string;
  score: number;
  saved: number;
  squad: number;
  /** Milliseconds since epoch. */
  at: number;
}

export const SHOT_KEY = 'cloudcover.shot.v1';
const KEY = 'cloudcover.scores.v1';
const CHANNEL = 'cloudcover';
const MAX_ENTRIES = 500;

function safeParse(raw: string | null): ScoreEntry[] {
  if (!raw) return [];
  try {
    const data: unknown = JSON.parse(raw);
    if (!Array.isArray(data)) return [];
    return data.filter(
      (e): e is ScoreEntry =>
        typeof e === 'object' &&
        e !== null &&
        typeof (e as ScoreEntry).name === 'string' &&
        typeof (e as ScoreEntry).score === 'number' &&
        typeof (e as ScoreEntry).at === 'number',
    );
  } catch {
    return [];
  }
}

/** Return every saved score in descending order. */
export function loadScores(): ScoreEntry[] {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(KEY);
  } catch {
    raw = null;
  }
  return safeParse(raw).sort((a, b) => b.score - a.score || a.at - b.at);
}

/** True when `at` falls on the same local calendar day as `now`. */
function sameDay(at: number, now: number): boolean {
  const a = new Date(at);
  const b = new Date(now);
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/** Return today's scores in descending order. */
export function loadToday(now = Date.now()): ScoreEntry[] {
  return loadScores().filter((e) => sameDay(e.at, now));
}

/** Return today's run count, best score and rounded average. */
export function todayStats(now = Date.now()): { runs: number; best: number; average: number } {
  const entries = loadToday(now);
  if (entries.length === 0) return { runs: 0, best: 0, average: 0 };
  const total = entries.reduce((sum, entry) => sum + entry.score, 0);
  return { runs: entries.length, best: entries[0].score, average: Math.round(total / entries.length) };
}

/** Return a CSV field with quotes and line breaks escaped. */
function csvField(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/** Return scores as CSV with local dates and times. */
export function scoresToCsv(entries: ScoreEntry[]): string {
  const rows = entries.map((entry) => {
    const date = new Date(entry.at);
    const pad = (value: number): string => String(value).padStart(2, '0');
    const day = `${String(date.getFullYear()).padStart(4, '0')}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
    const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
    return [day, time, entry.name, String(entry.score), String(entry.saved), String(entry.squad)].map(csvField).join(',');
  });
  return ['date,time,tag,score,saved,squad', ...rows].join('\r\n');
}

/** Save a score and return its 1-based rank on today's board. */
export function saveScore(entry: ScoreEntry): number {
  const all = loadScores();
  all.push(entry);
  // Prioritise today's table before filling spare slots with older entries.
  all.sort((a, b) => Number(sameDay(b.at, entry.at)) - Number(sameDay(a.at, entry.at)) ||
    b.score - a.score || a.at - b.at);
  const trimmed = all.slice(0, MAX_ENTRIES);
  if (!trimmed.includes(entry)) return 0;
  try {
    localStorage.setItem(KEY, JSON.stringify(trimmed));
  } catch {
    return 0;
  }
  notify();
  return loadToday(entry.at).findIndex((e) => e.at === entry.at && e.name === entry.name && e.score === entry.score) + 1;
}

/** Remove today's scores and return the number removed. */
export function clearToday(now = Date.now()): number {
  const all = loadScores();
  const remaining = all.filter((entry) => !sameDay(entry.at, now));
  let removed = all.length - remaining.length;
  try {
    if (removed > 0) localStorage.setItem(KEY, JSON.stringify(remaining));
  } catch {
    removed = 0;
  }
  if (removed) {
    try { localStorage.removeItem(SHOT_KEY); } catch { /* Replay is optional. */ }
  }
  notify();
  return removed;
}

function notify(): void {
  try {
    const channel = new BroadcastChannel(CHANNEL);
    channel.postMessage({ type: 'scores-changed' });
    channel.close();
  } catch {
    // Older browsers: the board also listens to the storage event.
  }
}

/** Run `handler` whenever the scores change in any window on this machine. Returns an unsubscribe function. */
export function onScoresChanged(handler: () => void): () => void {
  let channel: BroadcastChannel | null = null;
  try {
    channel = new BroadcastChannel(CHANNEL);
    channel.onmessage = () => handler();
  } catch {
    channel = null;
  }
  const onStorage = (e: StorageEvent): void => {
    if (e.key === KEY || e.key === null) handler();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    channel?.close();
    window.removeEventListener('storage', onStorage);
  };
}
