import type { Flight } from '../core/flight';
import { LIVE_READOUT_ROUNDS } from './state';
import { SQUAD_SIZE, type RoundResult, type RoundResolution } from '../core/resolution';
import type { Cloud, SightLine, Vec } from '../core/types';

export interface Receipt { name: string; rank: number; at: number; record: boolean; lead?: number; highlight: boolean }
export interface AimSample { aim: Vec; charge: number; direction: 1 | -1; left: number }
export type LiveMessage =
  | { type: 'commit'; receipt: Receipt | null }
  | { type: 'round'; index: number; total: number; levelId: string; leader?: number | null; intro?: boolean; practice?: boolean }
  | { type: 'aim'; marker: Vec; charging: boolean; ratio: number | null; sample?: AimSample }
  | { type: 'flight'; marker: Vec; flight?: Flight }
  | { type: 'frame'; elapsed: number }
  | { type: 'cloud'; center: Vec; radius: number; resolution?: RoundResolution }
  | { type: 'result'; ratio: number; grade: 0 | 1 | 2 | 3; saved: number; points: number; score: number }
  | { type: 'summary'; practice?: boolean; score: number; saved: number; squad: number }
  | { type: 'idle' };

export type LiveStatus = 'intro' | 'crossing' | 'idle' | 'aiming' | 'flying' | 'result' | 'summary';

export interface LiveResult {
  ratio: number;
  grade: 0 | 1 | 2 | 3;
  saved: number;
  points: number;
  score: number;
}

export interface LiveView {
  status: LiveStatus;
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

function isReceipt(value: unknown): boolean {
  const r = value as Partial<Receipt> | null;
  return value === null || (!!r && typeof r.name === 'string' && /^[A-Z]{3}$/.test(r.name) &&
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
    Number.isFinite(round.result.ratio) && [0, 1, 2, 3].includes(round.result.grade);
}

/** Returns whether a value is a supported game message. */
function isLiveMessage(value: unknown): value is LiveMessage {
  if (typeof value !== 'object' || value === null) return false;
  const message = value as Record<string, unknown>;
  switch (message.type) {
    case 'commit': return isReceipt(message.receipt);
    case 'round':
      return Number.isInteger(message.index) && Number.isInteger(message.total) && typeof message.levelId === 'string' &&
        (message.leader == null || Number.isFinite(message.leader));
    case 'aim':
      return (message.sample === undefined || isSample(message.sample)) && isVec(message.marker) && typeof message.charging === 'boolean' &&
        (message.ratio === null || (typeof message.ratio === 'number' && Number.isFinite(message.ratio)));
    case 'flight':
      return isVec(message.marker) && (message.flight === undefined || isFlight(message.flight));
    case 'frame':
      return Number.isFinite(message.elapsed);
    case 'cloud':
      return isVec(message.center) && typeof message.radius === 'number' && Number.isFinite(message.radius) &&
        (message.resolution === undefined || isResolution(message.resolution));
    case 'result':
      return typeof message.ratio === 'number' && Number.isFinite(message.ratio) &&
        (message.grade === 0 || message.grade === 1 || message.grade === 2 || message.grade === 3) &&
        typeof message.saved === 'number' && Number.isFinite(message.saved) &&
        typeof message.points === 'number' && Number.isFinite(message.points) &&
        typeof message.score === 'number' && Number.isFinite(message.score);
    case 'summary':
      return typeof message.score === 'number' && Number.isFinite(message.score) &&
        typeof message.saved === 'number' && Number.isFinite(message.saved) &&
        typeof message.squad === 'number' && Number.isFinite(message.squad);
    case 'idle':
      return true;
    default:
      return false;
  }
}

/** Returns whether a value has the fields required to restore a live view. */
function isLiveView(value: unknown): value is LiveView {
  if (typeof value !== 'object' || value === null) return false;
  const view = value as Partial<LiveView>;
  const result = view.lastResult;
  const validResult = result === null || (result !== undefined && typeof result === 'object' &&
    typeof result.ratio === 'number' && Number.isFinite(result.ratio) &&
    (result.grade === 0 || result.grade === 1 || result.grade === 2 || result.grade === 3) &&
    typeof result.saved === 'number' && Number.isFinite(result.saved) &&
    typeof result.points === 'number' && Number.isFinite(result.points) &&
    typeof result.score === 'number' && Number.isFinite(result.score));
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
    typeof view.at === 'number' && Number.isFinite(view.at);
}

/** Returns a fresh idle view with no state from a previous run. */
export function initialLiveView(at = 0): LiveView {
  return {
    status: 'idle',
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

/** Returns a new view after applying a message, using the caller's receipt time. */
export function reduceLive(view: LiveView, message: LiveMessage, at = view.at): LiveView {
  if (message.type === 'idle') return initialLiveView(at);
  if (message.type === 'round') {
    return {
      ...view,
      status: message.intro ? 'intro' : 'aiming',
      practice: !!message.practice,
      leader: message.leader ?? null,
      sample: null,
      entry: 'pending',
      receipt: null,
      results: message.index === 0 ? [] : view.results,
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
      totalScore: message.index === 0 ? 0 : view.totalScore,
      saved: message.index === 0 ? 0 : view.saved,
      squad: message.index === 0 ? 0 : view.squad,
      at,
    };
  }
  if (message.type === 'aim') {
    return {
      ...view,
      status: 'aiming',
      marker: { ...message.marker },
      charging: message.charging,
      sample: message.sample ?? null,
      ratio: message.charging && (view.roundIndex ?? 0) < LIVE_READOUT_ROUNDS ? message.ratio : null,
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
    try {
      handler(message.view);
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
