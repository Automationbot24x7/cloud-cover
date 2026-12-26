import type { Flight } from '../core/flight';
import { CHARGE_SPEED } from '../core/charge';
import { FIRST_SAMPLE_MS, HARD_SPEED_POINTS, modeOf, WINDOW_CAP_MS, windowBonusFor } from '../core/hard';
import { LIVE_READOUT_ROUNDS } from './state';
import { gradeFor, PRO_MULTIPLIER, scoreHardThrow, SQUAD_SIZE, type RoundResult, type RoundResolution } from '../core/resolution';
import type { Cloud, RunMode, SightLine, Vec } from '../core/types';
import { LEVELS, THROW } from './levels';
import { isProRound } from './run';

/** A saved score. `mode` is set on Hard receipts only. */
export interface Receipt { name: string; rank: number; at: number; record: boolean; lead?: number; highlight: boolean; mode?: RunMode }
export interface AimSample { aim: Vec; charge: number; direction: 1 | -1; left: number }
/** Game messages. A missing `mode` is Normal. Hard aim messages carry no marker and no ratio. */
export type LiveMessage =
  | { type: 'commit'; receipt: Receipt | null }
  | { type: 'round'; index: number; total: number; levelId: string; leader?: number | null; intro?: boolean; practice?: boolean; mode?: RunMode }
  | { type: 'aim'; marker: Vec | null; charging: boolean; ratio: number | null; sample?: AimSample }
  | { type: 'flight'; marker: Vec; flight?: Flight }
  | { type: 'frame'; elapsed: number }
  | { type: 'cloud'; center: Vec; radius: number; resolution?: RoundResolution }
  | { type: 'result'; ratio: number; grade: 0 | 1 | 2 | 3; saved: number; points: number; score: number;
      mode?: RunMode; windowMs?: number; windowBonus?: number; timeUp?: boolean }
  | { type: 'summary'; practice?: boolean; score: number; saved: number; squad: number; mode?: RunMode }
  | { type: 'idle' };

export type LiveStatus = 'intro' | 'crossing' | 'idle' | 'aiming' | 'flying' | 'result' | 'summary';

export interface LiveResult {
  ratio: number;
  grade: 0 | 1 | 2 | 3;
  saved: number;
  points: number;
  score: number;
  /** Hard only. */
  mode?: RunMode;
  windowMs?: number;
  windowBonus?: number;
  timeUp?: boolean;
}

export interface LiveView {
  status: LiveStatus;
  /** The rules of the run on screen. Every result, receipt and message in the view shares it. */
  mode: RunMode;
  sample: AimSample | null;
  leader: number | null;
  results: RoundResult[];
  practice: boolean;
  entry: 'pending' | 'failed' | 'saved';
  receipt: Receipt | null;
  roundIndex: number | null;
  roundTotal: number;
  levelId: string | null;
  marker: Vec | null;
  charging: boolean;
  ratio: number | null;
  cloud: Cloud | null;
  resolution: RoundResolution | null;
  flight: Flight | null;
  elapsed: number | null;
  landedAt: number;
  lastResult: LiveResult | null;
  totalScore: number;
  saved: number;
  squad: number;
  at: number;
}

/** Returns the summary headline without promoting an uncommitted score. */
export function summaryLabel(view: LiveView): string {
  if (view.practice) return 'RUN COMPLETE';
  if (view.receipt) return view.receipt.record ? 'NEW HIGH SCORE' : 'SCORE SAVED';
  return view.entry === 'failed' ? 'SCORE NOT SAVED' : 'RUN COMPLETE';
}

type LiveControlMessage =
  | { control: 'snapshot-request' }
  | { control: 'snapshot-state'; view: LiveView };

const CHANNEL_NAME = 'cloudcover-live';
let channel: BroadcastChannel | null | undefined;

/** Returns the shared channel, or null when the browser cannot provide one. */
function getChannel(): BroadcastChannel | null {
  if (channel !== undefined) return channel;
  try {
    channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(CHANNEL_NAME);
  } catch {
    channel = null;
  }
  return channel;
}

/** Returns whether a value has finite x and y coordinates. */
function isVec(value: unknown): value is Vec {
  if (typeof value !== 'object' || value === null) return false;
  const point = value as { x?: unknown; y?: unknown };
  return typeof point.x === 'number' && Number.isFinite(point.x) && typeof point.y === 'number' && Number.isFinite(point.y);
}

function isFlight(value: unknown): value is Flight {
  const flight = value as Partial<Flight> | null;
  return !!flight && Number.isFinite(flight.duration) &&
    Array.isArray(flight.legs) && flight.legs.length > 0 && flight.legs.length <= 6 &&
    flight.legs.every(l => l && isVec(l.from) && isVec(l.to) && l.end > l.start &&
      [l.start, l.end, l.peak, l.length, l.distanceBefore].every(Number.isFinite)) &&
    Array.isArray(flight.impacts) && flight.impacts.length <= 5 &&
    flight.impacts.every(i => i && isVec(i.point) && isVec(i.normal) &&
      Number.isFinite(i.at) && Number.isFinite(i.strength) && Array.isArray(i.edge) &&
      i.edge.length === 2 && i.edge.every(isVec));
}

function isLine(line: SightLine): boolean {
  return !!line && isVec(line.from) && isVec(line.to) && isVec(line.end) &&
    ['open', 'cloud', 'wall'].includes(line.state);
}

function isSample(value: unknown): boolean {
  const s = value as Partial<AimSample> | null;
  return !!s && isVec(s.aim) && Number.isFinite(s.charge) &&
    (s.direction === 1 || s.direction === -1) && Number.isFinite(s.left);
}

/** Returns whether a value is a known run mode or absent (Normal). */
function isModeField(value: unknown): value is RunMode | undefined {
  return value === undefined || value === 'normal' || value === 'hard';
}

/** Returns whether the window fields fit the mode: none in Normal, an integer window and its exact points in Hard. */
function hasWindow(r: { mode?: unknown; windowMs?: unknown; windowBonus?: unknown }): boolean {
  if (!isModeField(r.mode)) return false;
  if (r.mode !== 'hard') return r.windowMs === undefined && r.windowBonus === undefined;
  return typeof r.windowMs === 'number' && Number.isSafeInteger(r.windowMs) && r.windowMs >= 0 &&
    r.windowBonus === windowBonusFor(r.windowMs);
}

/** Returns the longest possible window on a real map's first outward pass. */
function maxWindowMs(levelId?: unknown): number {
  if (levelId !== undefined && typeof levelId !== 'string') return 0;
  const levels = typeof levelId === 'string' ? LEVELS.filter(level => level.id === levelId) : LEVELS;
  const span = Math.max(0, THROW.maxRange - THROW.minRange);
  return levels.reduce((largest, level) => {
    const end = Math.min(level.seconds, (span + Math.min(90, span * 0.25)) / CHARGE_SPEED);
    return Math.max(largest, Math.max(0, Math.ceil(end * 1000) - FIRST_SAMPLE_MS - 1));
  }, 0);
}

const MAX_HARD_ROUND_POINTS = scoreHardThrow(1, 1, WINDOW_CAP_MS, false).points;
const MAX_HARD_FINAL_POINTS = Math.round(MAX_HARD_ROUND_POINTS * PRO_MULTIPLIER);

/** Returns the score ceiling after this many rounds of a scheduled Hard run. */
function maxHardTotal(rounds: number, total: number): number {
  if (rounds <= 0 || total <= 0) return 0;
  const completed = Math.min(rounds, total);
  const final = isProRound(completed - 1, total);
  return completed * MAX_HARD_ROUND_POINTS + (final ? MAX_HARD_FINAL_POINTS - MAX_HARD_ROUND_POINTS : 0);
}

/** Returns whether a Hard outcome has plausible mode-independent fields and points. */
function isHardOutcome(r: {
  ratio?: unknown; grade?: unknown; saved?: unknown; points?: unknown; windowMs?: unknown;
  windowBonus?: unknown; timeUp?: unknown; levelId?: unknown;
}, levelId?: unknown): boolean {
  const { ratio, grade, saved, points, windowMs, windowBonus, timeUp } = r;
  if (typeof ratio !== 'number' || !Number.isFinite(ratio) || ratio < 0 || ratio > 1 ||
      !Number.isSafeInteger(saved) || typeof saved !== 'number' || saved < 0 || saved > SQUAD_SIZE ||
      !Number.isSafeInteger(points) || typeof points !== 'number' || points < 0 ||
      !Number.isSafeInteger(windowMs) || typeof windowMs !== 'number' || windowMs < 0 ||
      windowBonus !== windowBonusFor(windowMs) || (timeUp !== undefined && typeof timeUp !== 'boolean')) return false;
  const expectedGrade = gradeFor(ratio);
  const expectedSaved = ratio === 1 ? SQUAD_SIZE : Math.min(SQUAD_SIZE - 1, Math.round(SQUAD_SIZE * ratio));
  if (grade !== expectedGrade || saved !== expectedSaved || windowMs > maxWindowMs(r.levelId ?? levelId) ||
      (windowMs > 0 && (ratio !== 1 || saved !== SQUAD_SIZE || timeUp === true))) return false;
  const maxTimeBonus = ratio >= 0.5 && timeUp !== true ? HARD_SPEED_POINTS : 0;
  for (let timeBonus = 0; timeBonus <= maxTimeBonus; timeBonus++) {
    const timeShare = timeBonus / HARD_SPEED_POINTS;
    if (scoreHardThrow(ratio, timeShare, windowMs, false).points === points ||
        scoreHardThrow(ratio, timeShare, windowMs, true).points === points) return true;
  }
  return false;
}

/** Returns whether a Hard result agrees with the exact score parts in its resolution. */
function isHardRoundResult(r: Partial<RoundResult>): boolean {
  const score = scoreHardThrow(r.ratio ?? 0, (r.timeBonus ?? 0) / HARD_SPEED_POINTS, r.windowMs ?? 0, r.pro === true);
  return isHardOutcome(r) && typeof r.levelId === 'string' && LEVELS.some(level => level.id === r.levelId) &&
    typeof r.pro === 'boolean' && Number.isSafeInteger(r.basePoints) && r.basePoints === score.basePoints &&
    Number.isSafeInteger(r.timeBonus) && typeof r.timeBonus === 'number' && r.timeBonus >= 0 && r.timeBonus <= 30 &&
    ((r.ratio ?? 0) >= 0.5 || r.timeBonus === 0) && r.styleBonus === 0 &&
    Number.isSafeInteger(r.bounces) && typeof r.bounces === 'number' && r.bounces >= 0 && r.bounces <= THROW.maxBounces &&
    r.timeBonus === score.timeBonus && r.windowBonus === score.windowBonus && r.points === score.points;
}

/** Returns whether a live Hard result and its cumulative score are plausible. */
function isHardLiveResult(r: {
  ratio?: unknown; grade?: unknown; saved?: unknown; points?: unknown; score?: unknown;
  windowMs?: unknown; windowBonus?: unknown; timeUp?: unknown; levelId?: unknown;
}, levelId?: unknown): boolean {
  return isHardOutcome(r, levelId) && Number.isSafeInteger(r.score) && typeof r.score === 'number' &&
    r.score >= 0 && typeof r.points === 'number' && r.score >= r.points;
}

/** Returns whether a Hard summary fits the number of runners and the maximum scheduled score. */
function isHardSummary(value: { score?: unknown; saved?: unknown; squad?: unknown; practice?: unknown }): boolean {
  if (!Number.isSafeInteger(value.score) || typeof value.score !== 'number' || value.score < 0 ||
      !Number.isSafeInteger(value.saved) || typeof value.saved !== 'number' || value.saved < 0 ||
      !Number.isSafeInteger(value.squad) || typeof value.squad !== 'number' || value.squad < SQUAD_SIZE ||
      value.squad % SQUAD_SIZE !== 0 || value.saved > value.squad ||
      (value.practice !== undefined && typeof value.practice !== 'boolean') || value.score < value.saved * 80) return false;
  const rounds = value.squad / SQUAD_SIZE;
  return value.score <= maxHardTotal(rounds, rounds);
}

/** Returns whether a Hard result's cumulative score fits the active schedule and known history. */
function isPlausibleHardLiveTotal(view: LiveView, result: Extract<LiveMessage, { type: 'result' }>): boolean {
  if (view.roundIndex === null || !Number.isSafeInteger(view.roundIndex) || !Number.isSafeInteger(view.roundTotal) ||
      view.roundIndex < 0 || view.roundTotal <= view.roundIndex || !isHardLiveResult(result, view.levelId)) return false;
  const resolved = view.resolution?.result;
  if (resolved?.mode === 'hard' && resolved.points !== result.points) return false;
  const points = resolved?.mode === 'hard' ? resolved.points : result.points;
  const maximum = maxHardTotal(view.roundIndex + 1, view.roundTotal);
  if (result.score > maximum) return false;
  const hasCompletePrior = view.results.length === view.roundIndex && view.squad === view.roundIndex * SQUAD_SIZE;
  return hasCompletePrior ? result.score === view.totalScore + points : result.score >= points;
}

/** Returns whether a throw resolution carries structurally plausible Hard data. */
function isHardResolution(round: Partial<RoundResolution>): boolean {
  const result = round.result;
  const level = result ? LEVELS.find(item => item.id === result.levelId) : undefined;
  const coverage = round.coverage;
  const thrown = round.thrown;
  const cloud = round.cloud;
  return !!result && !!level && isHardRoundResult(result) && !!coverage &&
    Number.isSafeInteger(coverage.open) && coverage.open >= 0 && coverage.open <= coverage.lines.length &&
    Number.isSafeInteger(coverage.cloud) && coverage.cloud >= 0 && Number.isSafeInteger(coverage.wall) && coverage.wall >= 0 &&
    coverage.wall + coverage.cloud + coverage.open === coverage.lines.length &&
    Number.isFinite(coverage.ratio) && coverage.ratio === result.ratio &&
    coverage.ratio === (coverage.cloud + coverage.open === 0 ? 1 : coverage.cloud / (coverage.cloud + coverage.open)) &&
    ((result.windowMs ?? 0) === 0 || coverage.open === 0) && !!thrown && isVec(thrown.target) &&
    isVec(thrown.landing) && Array.isArray(thrown.path) && thrown.path.length >= 2 && thrown.path.every(isVec) &&
    Number.isFinite(thrown.length) && thrown.length > 0 && Number.isSafeInteger(thrown.bounces) &&
    thrown.bounces >= 0 && thrown.bounces <= THROW.maxBounces && Array.isArray(thrown.contacts) &&
    thrown.contacts.length === thrown.bounces && thrown.bounces === result.bounces &&
    round.runners?.filter(runner => runner.exposure === null).length === result.saved && !!cloud &&
    isVec(cloud.center) && cloud.center.x === thrown.landing.x && cloud.center.y === thrown.landing.y &&
    cloud.radius === level.cloudRadius;
}

/** Returns whether a round result is well formed for its own mode. Hard results earn no bank points. */
function isModeResult(r: Partial<RoundResult>): boolean {
  return hasWindow(r) && (r.mode !== 'hard' || isHardRoundResult(r));
}

function isReceipt(value: unknown): boolean {
  const r = value as Partial<Receipt> | null;
  return value === null || (!!r && typeof r.name === 'string' && /^[A-Z]{3}$/.test(r.name) && isModeField(r.mode) &&
    Number.isInteger(r.rank) && r.rank! > 0 && Number.isFinite(r.at) &&
    (r.lead === undefined || (r.record === true && Number.isSafeInteger(r.lead) && r.lead > 0)) &&
    typeof r.record === 'boolean' && typeof r.highlight === 'boolean');
}

function isResolution(value: unknown): value is RoundResolution {
  const round = value as Partial<RoundResolution> | null;
  return !!round?.cloud && isVec(round.cloud.center) && Number.isFinite(round.cloud.radius) &&
    Array.isArray(round.coverage?.lines) && round.coverage.lines.every(isLine) &&
    Array.isArray(round.runners) && round.runners.length === SQUAD_SIZE &&
    round.runners.every(r => r && isVec(r.position) && Number.isFinite(r.eventAt) && Number.isFinite(r.start) &&
      (r.exposure === null || isLine(r.exposure))) &&
    !!round.result && Number.isFinite(round.result.points) && Number.isFinite(round.result.saved) &&
    Number.isFinite(round.result.ratio) && [0, 1, 2, 3].includes(round.result.grade) && isModeResult(round.result) &&
    (round.result.mode !== 'hard' || isHardResolution(round));
}

/** Returns whether a value is a supported game message. */
function isLiveMessage(value: unknown): value is LiveMessage {
  if (typeof value !== 'object' || value === null) return false;
  const message = value as Record<string, unknown>;
  switch (message.type) {
    case 'commit': return isReceipt(message.receipt);
    case 'round': {
      const valid = Number.isInteger(message.index) && Number.isInteger(message.total) && typeof message.levelId === 'string' &&
        (message.leader == null || Number.isFinite(message.leader)) && isModeField(message.mode);
      return valid && (message.mode !== 'hard' ||
        (typeof message.index === 'number' && Number.isSafeInteger(message.index) && message.index >= 0 &&
          typeof message.total === 'number' && Number.isSafeInteger(message.total) && message.total > message.index &&
          LEVELS.some(level => level.id === message.levelId) &&
          (message.leader == null || (typeof message.leader === 'number' && Number.isSafeInteger(message.leader) && message.leader >= 0)) &&
          (message.intro === undefined || typeof message.intro === 'boolean') &&
          (message.practice === undefined || typeof message.practice === 'boolean')));
    }
    case 'aim':
      return (message.sample === undefined || isSample(message.sample)) &&
        (message.marker === null || isVec(message.marker)) && typeof message.charging === 'boolean' &&
        (message.ratio === null || (typeof message.ratio === 'number' && Number.isFinite(message.ratio)));
    case 'flight':
      return isVec(message.marker) && (message.flight === undefined || isFlight(message.flight));
    case 'frame':
      return Number.isFinite(message.elapsed);
    case 'cloud': {
      if (!isVec(message.center) || typeof message.radius !== 'number' || !Number.isFinite(message.radius)) return false;
      if (message.resolution === undefined) return true;
      if (!isResolution(message.resolution)) return false;
      return message.resolution.result.mode !== 'hard' ||
        (message.center.x === message.resolution.cloud.center.x && message.center.y === message.resolution.cloud.center.y &&
          message.radius === message.resolution.cloud.radius);
    }
    case 'result': {
      const valid = typeof message.ratio === 'number' && Number.isFinite(message.ratio) &&
        (message.grade === 0 || message.grade === 1 || message.grade === 2 || message.grade === 3) &&
        typeof message.saved === 'number' && Number.isFinite(message.saved) &&
        typeof message.points === 'number' && Number.isFinite(message.points) &&
        typeof message.score === 'number' && Number.isFinite(message.score) &&
        hasWindow(message) && (message.timeUp === undefined || typeof message.timeUp === 'boolean');
      return valid && (message.mode !== 'hard' || isHardLiveResult(message));
    }
    case 'summary': {
      const valid = typeof message.score === 'number' && Number.isFinite(message.score) &&
        typeof message.saved === 'number' && Number.isFinite(message.saved) &&
        typeof message.squad === 'number' && Number.isFinite(message.squad) && isModeField(message.mode);
      return valid && (message.mode !== 'hard' || isHardSummary(message));
    }
    case 'idle':
      return true;
    default:
      return false;
  }
}

/** Returns whether every part of a view belongs to its one mode, and a Hard aim shows no marker, percent or cloud. */
function isOneMode(view: Partial<LiveView>): boolean {
  if (!isModeField(view.mode)) return false;
  const mode = view.mode ?? 'normal';
  const ofMode = (item: { mode?: RunMode } | null | undefined) => !item || modeOf(item) === mode;
  const aiming = view.status === 'intro' || view.status === 'aiming';
  return (view.results ?? []).every(r => modeOf(r) === mode && isModeResult(r)) &&
    ofMode(view.resolution?.result) && ofMode(view.lastResult) && ofMode(view.receipt) &&
    (mode !== 'hard' || !aiming || (view.marker === null && view.ratio === null && view.cloud === null && view.resolution === null));
}

/** Returns whether a Hard snapshot's accumulated history agrees with its outcome and score totals. */
function isPlausibleHardView(view: Partial<LiveView>): boolean {
  if (view.mode !== 'hard') return true;
  const results = view.results;
  if (!Array.isArray(results) || !Number.isSafeInteger(view.totalScore) || !Number.isSafeInteger(view.saved) ||
      !Number.isSafeInteger(view.squad) || (view.totalScore ?? -1) < 0 || (view.saved ?? -1) < 0 ||
      (view.squad ?? -1) < 0 || (view.squad ?? 0) % SQUAD_SIZE !== 0 || (view.saved ?? 0) > (view.squad ?? 0)) return false;
  if (typeof view.practice !== 'boolean' || !['pending', 'failed', 'saved'].includes(view.entry ?? '') ||
      (view.leader !== null && (!Number.isSafeInteger(view.leader) || (view.leader ?? -1) < 0))) return false;
  const points = results.reduce((sum, result) => sum + result.points, 0);
  const saved = results.reduce((sum, result) => sum + result.saved, 0);
  if (points !== view.totalScore || saved !== view.saved) return false;
  if (view.status !== 'idle' && (!Number.isSafeInteger(view.roundIndex) || !Number.isSafeInteger(view.roundTotal) ||
      (view.roundIndex ?? -1) < 0 || (view.roundTotal ?? 0) <= (view.roundIndex ?? -1))) return false;
  if (view.status !== 'idle' && (view.totalScore ?? 0) > maxHardTotal((view.roundIndex ?? -1) + 1, view.roundTotal ?? 0)) return false;
  if (view.status === 'summary' && (results.length === 0 || !isHardSummary({
    score: view.totalScore, saved: view.saved, squad: view.squad, practice: view.practice,
  }))) return false;
  if (view.status !== 'result' && view.status !== 'summary') return true;
  const last = view.lastResult;
  const resolution = view.resolution;
  const result = resolution?.result;
  return !!last && !!resolution && !!result && last.score === view.totalScore &&
    last.ratio === result.ratio && last.grade === result.grade && last.saved === result.saved &&
    last.points === result.points && last.windowMs === result.windowMs && last.windowBonus === result.windowBonus &&
    (last.timeUp !== true || (last.windowMs === 0 && last.windowBonus === 0));
}

/** Returns whether a value has the fields required to restore a live view. A view without a mode is Normal. */
function isLiveView(value: unknown): value is LiveView {
  if (typeof value !== 'object' || value === null) return false;
  const view = value as Partial<LiveView>;
  const result = view.lastResult;
  const validResult = result === null || (result !== undefined && typeof result === 'object' &&
    hasWindow(result) && (result.timeUp === undefined || typeof result.timeUp === 'boolean') &&
    typeof result.ratio === 'number' && Number.isFinite(result.ratio) &&
    (result.grade === 0 || result.grade === 1 || result.grade === 2 || result.grade === 3) &&
    typeof result.saved === 'number' && Number.isFinite(result.saved) &&
    typeof result.points === 'number' && Number.isFinite(result.points) &&
    typeof result.score === 'number' && Number.isFinite(result.score) &&
    (modeOf(result) !== 'hard' || isHardLiveResult(result, view.levelId)));
  const cloud = view.cloud;
  return (view.leader === null || Number.isFinite(view.leader)) &&
    (view.sample === null || isSample(view.sample)) && isReceipt(view.receipt) &&
    Array.isArray(view.results) && view.results.every(r => r && Number.isFinite(r.points)) &&
    (view.status === 'intro' || view.status === 'crossing' || view.status === 'idle' || view.status === 'aiming' || view.status === 'flying' || view.status === 'result' || view.status === 'summary') &&
    (view.roundIndex === null || (typeof view.roundIndex === 'number' && Number.isFinite(view.roundIndex))) &&
    typeof view.roundTotal === 'number' && Number.isFinite(view.roundTotal) &&
    (view.levelId === null || typeof view.levelId === 'string') &&
    (view.marker === null || isVec(view.marker)) && typeof view.charging === 'boolean' &&
    (view.ratio === null || (typeof view.ratio === 'number' && Number.isFinite(view.ratio))) &&
    (cloud === null || (cloud !== undefined && isVec(cloud.center) && typeof cloud.radius === 'number' && Number.isFinite(cloud.radius))) &&
    (view.flight === null || isFlight(view.flight)) && (view.elapsed === null || Number.isFinite(view.elapsed)) &&
    (view.resolution === null || isResolution(view.resolution)) && Number.isFinite(view.landedAt) &&
    validResult && typeof view.totalScore === 'number' && Number.isFinite(view.totalScore) &&
    typeof view.saved === 'number' && Number.isFinite(view.saved) &&
    typeof view.squad === 'number' && Number.isFinite(view.squad) &&
    typeof view.at === 'number' && Number.isFinite(view.at) && isOneMode(view) && isPlausibleHardView(view);
}

/** Returns a fresh idle view with no state from a previous run. */
export function initialLiveView(at = 0): LiveView {
  return {
    status: 'idle',
    mode: 'normal',
    sample: null,
    leader: null,
    results: [],
    practice: false,
    entry: 'pending',
    receipt: null,
    roundIndex: null,
    roundTotal: 0,
    levelId: null,
    marker: null,
    charging: false,
    ratio: null,
    cloud: null,
    resolution: null,
    flight: null,
    elapsed: null,
    landedAt: 0,
    lastResult: null,
    totalScore: 0,
    saved: 0,
    squad: 0,
    at,
  };
}

/** Returns the mode a message claims, or null when it names none of its own. */
function messageMode(message: LiveMessage): RunMode | null {
  switch (message.type) {
    case 'cloud': return message.resolution ? modeOf(message.resolution.result) : null;
    case 'result': case 'summary': return modeOf(message);
    case 'commit': return message.receipt ? modeOf(message.receipt) : null;
    default: return null;
  }
}

/**
 * Returns a new view after applying a message, using the caller's receipt time.
 * A message from the other mode returns the same view. A round message sets the mode.
 */
export function reduceLive(view: LiveView, message: LiveMessage, at = view.at): LiveView {
  if (message.type === 'idle') return initialLiveView(at);
  const claimed = messageMode(message);
  if (claimed !== null && claimed !== view.mode) return view;
  if (view.mode === 'hard' && message.type === 'result' && !isPlausibleHardLiveTotal(view, message)) return view;
  if (view.mode === 'hard' && message.type === 'summary' && !isHardSummary(message)) return view;
  if (message.type === 'round') {
    const mode = modeOf(message);
    // A new mode is a new run: never carry the other board's results or totals.
    const fresh = message.index === 0 || mode !== view.mode;
    return {
      ...view,
      status: message.intro ? 'intro' : 'aiming',
      mode,
      practice: !!message.practice,
      leader: message.leader ?? null,
      sample: null,
      entry: 'pending',
      receipt: null,
      results: fresh ? [] : view.results,
      roundIndex: message.index,
      roundTotal: message.total,
      levelId: message.levelId,
      marker: null,
      charging: false,
      ratio: null,
      cloud: null,
      resolution: null,
      flight: null,
      elapsed: null,
      landedAt: 0,
      lastResult: null,
      totalScore: fresh ? 0 : view.totalScore,
      saved: fresh ? 0 : view.saved,
      squad: fresh ? 0 : view.squad,
      at,
    };
  }
  if (message.type === 'aim') {
    // Hard keeps the landing and the coverage private until the real cloud lands.
    const hard = view.mode === 'hard';
    return {
      ...view,
      status: 'aiming',
      marker: !hard && message.marker ? { ...message.marker } : null,
      charging: message.charging,
      sample: message.sample ?? null,
      ratio: !hard && message.charging && (view.roundIndex ?? 0) < LIVE_READOUT_ROUNDS ? message.ratio : null,
      at,
    };
  }
  if (message.type === 'frame') {
    return ['intro','flying','crossing','result'].includes(view.status) ? { ...view, elapsed: message.elapsed, at } : view;
  }
  if (message.type === 'flight') {
    return { ...view, status: 'flying', marker: { ...message.marker }, flight: message.flight ?? null,
      elapsed: message.flight ? 0 : null, charging: false, ratio: null, at };
  }
  if (message.type === 'cloud') {
    return {
      ...view,
      status: 'crossing',
      cloud: message.resolution?.cloud ?? { center: { ...message.center }, radius: message.radius },
      resolution: message.resolution ?? null,
      landedAt: at,
      elapsed: view.flight ? 0 : null,
      marker: null,
      charging: false,
      ratio: null,
      at,
    };
  }
  if (message.type === 'result') {
    const result = { ...message, ...view.resolution?.result };
    return {
      ...view,
      status: 'result',
      charging: false,
      ratio: result.ratio,
      lastResult: result,
      elapsed: 0,
      results: view.resolution ? [...view.results, view.resolution.result] : view.results,
      totalScore: message.score,
      saved: view.saved + result.saved,
      squad: view.squad + SQUAD_SIZE,
      at,
    };
  }
  if (message.type === 'commit') {
    if (view.status !== 'summary' || view.entry !== 'pending') return view;
    return { ...view, at, entry: message.receipt ? 'saved' : 'failed', receipt: message.receipt };
  }
  return {
    ...view,
    status: 'summary',
    practice: message.practice ?? view.practice,
    charging: false,
    ratio: view.ratio,
    totalScore: message.score,
    saved: message.saved,
    squad: message.squad,
    at,
  };
}

/** Publishes a live message without letting channel failures affect gameplay. */
export function publishLive(message: LiveMessage): void {
  try {
    getChannel()?.postMessage(message);
  } catch {
    // BroadcastChannel can be unavailable or fail in restricted browser contexts.
  }
}

/** Subscribes to valid live messages and returns a safe unsubscribe function. */
export function onLive(handler: (message: LiveMessage) => void): () => void {
  const shared = getChannel();
  if (!shared) return () => undefined;
  const listener = (event: MessageEvent<unknown>): void => {
    if (!isLiveMessage(event.data)) return;
    try {
      handler(event.data);
    } catch {
      // A subscriber must not break other channel listeners.
    }
  };
  try {
    shared.addEventListener('message', listener);
  } catch {
    return () => undefined;
  }
  return () => {
    try {
      shared.removeEventListener('message', listener);
    } catch {
      // Unsubscribing is best effort when a browser channel has already closed.
    }
  };
}

/** Publishes a private snapshot for a board that joined after the live feed began. */
export function publishLiveSnapshot(view: LiveView): void {
  const message: LiveControlMessage = { control: 'snapshot-state', view };
  try {
    getChannel()?.postMessage(message);
  } catch {
    // Snapshot synchronization is optional when BroadcastChannel is unavailable.
  }
}

/** Requests the latest snapshot without changing the game message protocol. */
export function requestLiveSnapshot(): void {
  const message: LiveControlMessage = { control: 'snapshot-request' };
  try {
    getChannel()?.postMessage(message);
  } catch {
    // A missing channel leaves the board on its attract card.
  }
}

/** Subscribes to valid snapshot responses and returns a safe unsubscribe function. */
export function onLiveSnapshot(handler: (view: LiveView) => void): () => void {
  const shared = getChannel();
  if (!shared) return () => undefined;
  const listener = (event: MessageEvent<unknown>): void => {
    if (typeof event.data !== 'object' || event.data === null) return;
    const message = event.data as Partial<LiveControlMessage>;
    if (message.control !== 'snapshot-state' || !('view' in message) || !isLiveView(message.view)) return;
    const view: LiveView = { ...message.view, mode: modeOf(message.view) };
    try {
      handler(view);
    } catch {
      // A subscriber must not break other channel listeners.
    }
  };
  try {
    shared.addEventListener('message', listener);
  } catch {
    return () => undefined;
  }
  return () => {
    try {
      shared.removeEventListener('message', listener);
    } catch {
      // Unsubscribing is best effort when a browser channel has already closed.
    }
  };
}

/** Subscribes to private snapshot requests so the game can respond to late boards. */
export function onLiveSnapshotRequest(handler: () => void): () => void {
  const shared = getChannel();
  if (!shared) return () => undefined;
  const listener = (event: MessageEvent<unknown>): void => {
    if (typeof event.data !== 'object' || event.data === null || (event.data as { control?: unknown }).control !== 'snapshot-request') return;
    try {
      handler();
    } catch {
      // Snapshot synchronization is optional and must not interrupt gameplay.
    }
  };
  try {
    shared.addEventListener('message', listener);
  } catch {
    return () => undefined;
  }
  return () => {
    try {
      shared.removeEventListener('message', listener);
    } catch {
      // Unsubscribing is best effort when a browser channel has already closed.
    }
  };
}
