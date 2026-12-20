/**
 * Local leaderboard. Everything lives in this browser's localStorage, so a booth
 * laptop needs no network. A BroadcastChannel tells the second-screen board
 * (board.html, same machine) to refresh the moment a score is saved.
 */

import { dayKey } from './run';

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

/** Return whether a value is a complete, usable v1 score. */
function isScoreEntry(value: unknown): value is ScoreEntry {
  if (typeof value !== 'object' || value === null) return false;
  const entry = value as ScoreEntry;
  return typeof entry.name === 'string' &&
    Number.isFinite(entry.score) && Number.isFinite(entry.saved) && Number.isFinite(entry.squad) &&
    Number.isFinite(entry.at) && Number.isFinite(new Date(entry.at).getTime());
}

/** Return the complete v1 score list, or null when it cannot be read safely. */
function readScores(): ScoreEntry[] | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw === null) return [];
    const data: unknown = JSON.parse(raw);
    return Array.isArray(data) && data.every(isScoreEntry) ? data : null;
  } catch {
    return null;
  }
}

/** Return the order used for leaderboards and historical retention. */
function compareScores(a: ScoreEntry, b: ScoreEntry): number {
  return b.score - a.score || a.at - b.at;
}

/** Return every saved score in descending order. */
export function loadScores(): ScoreEntry[] {
  return (readScores() ?? []).sort(compareScores);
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

/** Save a score and return its 1-based rank on its local day's board, or zero on failure. */
export function saveScore(entry: ScoreEntry): number {
  const all = readScores();
  if (!all || !isScoreEntry(entry)) return 0;
  all.push(entry);
  // Keep all of today and the newest stored day; fill up to 500 with other high scores.
  const newest = all.reduce((at, score) => Math.max(at, score.at), entry.at);
  const now = Date.now();
  const protectedDay = (score: ScoreEntry): boolean => sameDay(score.at, now) || sameDay(score.at, newest);
  const protectedCount = all.filter(protectedDay).length;
  all.sort((a, b) => Number(protectedDay(b)) - Number(protectedDay(a)) || compareScores(a, b));
  const trimmed = all.slice(0, Math.max(MAX_ENTRIES, protectedCount));
  if (!trimmed.includes(entry)) return 0;
  const rank = trimmed.filter((score) => sameDay(score.at, entry.at)).sort(compareScores).indexOf(entry) + 1;
  try {
    localStorage.setItem(KEY, JSON.stringify(trimmed));
  } catch {
    return 0;
  }
  notify();
  return rank;
}

/** Remove today's scores and return the number removed. */
export function clearToday(now = Date.now()): number {
  const all = readScores();
  if (!all) return 0;
  const remaining = all.filter((entry) => !sameDay(entry.at, now));
  let removed = all.length - remaining.length;
  try {
    if (removed > 0) localStorage.setItem(KEY, JSON.stringify(remaining));
  } catch {
    removed = 0;
  }
  if (removed) {
    try {
      const raw = localStorage.getItem(SHOT_KEY);
      const shot: unknown = raw === null ? null : JSON.parse(raw);
      if (typeof shot === 'object' && shot !== null && 'day' in shot && shot.day === dayKey(now)) {
        localStorage.removeItem(SHOT_KEY);
      }
    } catch { /* Leave an unreadable replay untouched. */ }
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
