import '@fontsource/barlow-condensed/600.css';
import '@fontsource/barlow-condensed/700.css';
import '@fontsource/barlow-condensed/800.css';
import '@fontsource/barlow-condensed/800-italic.css';
import '@fontsource/barlow/500.css';
import './style.css';
import './board.css';

import { chainName, chase, mastery, nextTarget } from './core/competition';
import { GRADE_LABEL, SQUAD_SIZE } from './core/resolution';
import type { RunMode } from './core/types';
import { renderBoardRows } from './game/boardRows';
import { LEVELS } from './game/levels';
import { initialLiveView, onLive, onLiveSnapshot, reduceLive, requestLiveSnapshot, summaryLabel, type LiveView } from './game/live';
import { drawCourier } from './game/portrait';
import { prepareDeck } from './game/render';
import { standby, standbyAt, type StandbySlot } from './game/replay';
import { dayKey, isProRound, parFor, todaysRun } from './game/run';
import { drawSpectator } from './game/spectator';
import { LIVE_READOUT_ROUNDS, TIMING } from './game/state';
import { loadToday, onScoresChanged, type ScoreEntry } from './game/store';
import { showTally } from './game/tally';
import { registerServiceWorker } from './pwa';

const el = (id: string) => document.getElementById(id)!;
const fmt = (n:number) => n.toLocaleString('en-US');
function put(id: string, value: string) {
  const node = el(id);
  if (node.textContent !== value) node.textContent = value;
}
const canvas = el('live-canvas') as HTMLCanvasElement;
// The live view is write-only. Allow the browser to composite it on
// the GPU without uploading a freshly rasterized canvas every frame.
const ctx = canvas.getContext('2d', {alpha:false})!;
const studio = el('studio');
const tally = el('live-tally');
const icons = tally.querySelector('.tally-icons')!.children;
const label = tally.querySelector<HTMLElement>('.tally-label')!;
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
let live = initialLiveView();
const initialNow = Date.now();
let date = dayKey(initialNow);
const firstRun = todaysRun(LEVELS, date);
let pars: Record<RunMode, number> = { normal: parFor(firstRun), hard: parFor(firstRun, 'hard') };
let scoreRows: Record<RunMode, ScoreEntry[]> = {
  normal: loadToday(initialNow),
  hard: loadToday(initialNow, 'hard'),
};
let slots = standby(date, initialNow);
let replayStart = performance.now();
let standbyOffset = slots.length === 1 && slots[0]?.mode === 'normal' ? slots[0]?.loop?.crossingAt ?? 0 : 0;
let tableKey = '';
let prior = '';

function scores(mode: RunMode) {
  const entries = scoreRows[mode];
  const rows = entries.slice(0,10);
  const receiptMode = live.receipt?.mode ?? 'normal';
  const stamp = live.mode === mode && receiptMode === mode ? live.receipt?.at : undefined;
  const key = JSON.stringify([mode, rows, stamp]);
  if (key !== tableKey) {
    tableKey = key;
    renderBoardRows(el('board'), rows, 10, stamp);
  }
  put('board-mode', mode === 'hard' ? 'HARD' : 'NORMAL');
  const badge = el('board-mode');
  const hard = String(mode === 'hard');
  if (badge.dataset.hard !== hard) badge.dataset.hard = hard;
  put('board-heading', mode === 'hard' ? 'HARD TOP TEN' : "TODAY'S TOP TEN");
  put('board-foot', entries.length ? entries.length + (entries.length === 1 ? ' RUN TODAY' : ' RUNS TODAY') : 'SET THE FIRST SCORE');
}

function refresh() {
  const now = Date.now();
  date = dayKey(now);
  const run = todaysRun(LEVELS, date);
  pars = { normal: parFor(run), hard: parFor(run, 'hard') };
  scoreRows = { normal: loadToday(now), hard: loadToday(now, 'hard') };
  slots = standby(date, now);
  replayStart = performance.now();
  standbyOffset = 0;
  tableKey = '';
  prior = '';
  scores(live.status === 'idle' ? 'normal' : live.mode);
}

function receive(view: LiveView) {
  const previous = live;
  live = view;
  if (live.status === 'idle' && previous.status !== 'idle') refresh();
  else if (live.mode !== previous.mode || live.receipt?.at !== previous.receipt?.at) {
    scoreRows[live.mode] = loadToday(Date.now(), live.mode);
    scores(live.mode);
  }
}

function summary(v: LiveView) {
  const receipt = v.receipt;
  const stats = mastery(v.results);
  const hard = v.mode === 'hard';
  drawCourier(el('victory') as HTMLCanvasElement, stats.perfect, receipt?.record);
  el('finish').dataset.record = String(!!receipt?.record);
  el('finish').dataset.mode = v.mode;
  put('finish-label', summaryLabel(v));
  put('headline', v.practice || v.entry === 'failed' ? 'UNRANKED' : receipt ? receipt.name + '   ·   #' + receipt.rank + ' TODAY' : 'YOUR SCORE');
  el('finish').dataset.saved = String(!!receipt);
  put('finish-score', fmt(v.totalScore));
  put('finish-stats', v.saved + '/' + v.squad + ' SAFE   /   ' + stats.perfect + ' PERFECT');
  put('finish-cover', hard ? `COVER ${fmt(stats.cover)}` : '');
  put('finish-speed', hard ? `+ SPEED ${fmt(stats.speed)}` : '');
  put('finish-window', hard ? `+ WINDOW ${fmt(stats.window)}` : '');
  put('finish-extra', hard ? `+ FINAL BONUS ${fmt(stats.extra)}` : '');
  put('finish-best', receipt?.highlight ? 'SHOT OF THE DAY   /   ' + receipt.name :
    stats.best?.points ? 'BEST THROW   /   ' + LEVELS.find(l=>l.id===stats.best?.levelId)?.title + '   ·   ' + fmt(stats.best.points) + ' POINTS' : '');
}

function drawStandings(slot: StandbySlot) {
  const entries = scoreRows.hard;
  const best = entries[0] ?? slot.best;
  scores('hard');
  drawCourier(el('victory') as HTMLCanvasElement, 0, false);
  studio.dataset.mode = 'replay';
  studio.dataset.final = 'false';
  el('finish').dataset.mode = 'hard';
  el('finish').dataset.record = 'false';
  el('finish').dataset.saved = 'false';
  put('mode', 'HARD STANDINGS');
  put('live-round', 'CLOUD COVER');
  put('live-map', '');
  put('live-status', 'TODAY');
  put('finish-label', 'HARD STANDINGS');
  put('headline', best ? best.name + '   ·   #1 TODAY' : 'SET THE FIRST SCORE');
  put('finish-score', fmt(best?.score ?? 0));
  put('finish-stats', entries.length + (entries.length === 1 ? ' RUN TODAY' : ' RUNS TODAY'));
  put('finish-cover', '');
  put('finish-speed', '');
  put('finish-window', '');
  put('finish-extra', '');
  put('finish-best', '');
  el('finish-best').hidden = true;
  el('finish').hidden = false;
  el('live-canvas').hidden = true;
  tally.hidden = true;
  el('window-strip').hidden = true;
  (el('window-fill') as HTMLElement).style.transform = 'scaleX(0)';
  put('score-label', 'BEST TODAY');
  put('live-total', fmt(best?.score ?? 0));
  put('gap', entries.length + (entries.length === 1 ? ' RUN TODAY' : ' RUNS TODAY'));
  put('target-line', best ? 'BEST TAG   ' + best.name : 'SET THE FIRST SCORE');
  put('call', 'BANK A PERFECT THROW');
  const flags = el('call').dataset;
  if (flags.last !== 'false') flags.last = 'false';
  if (flags.tight !== 'false') flags.tight = 'false';
}

function draw(now: number) {
  requestAnimationFrame(draw);
  if (live.status !== 'idle' && Date.now()-live.at >= 20000) receive(initialLiveView());
  const idle = live.status === 'idle';
  const elapsed = Math.max(0, (now-replayStart)/1000);
  const position = standbyAt(slots, elapsed + standbyOffset);
  const slot = idle ? slots[position.index] : undefined;
  if (idle && !slot) return;
  if (idle && slot && !slot.loop) {
    const key = 'standings/' + position.index;
    if (key !== prior) {
      prior = key;
      drawStandings(slot);
    }
    return;
  }
  const replay = slot?.loop ?? null;
  const v = idle && replay ? replay.sample(position.seconds) : live;
  const boardMode = idle ? slot?.mode ?? 'normal' : live.mode;
  const highlight = idle && !!replay?.tag;
  const level = LEVELS.find(l => l.id === v.levelId);
  if (!level) return;
  const index = v.roundIndex ?? 0;
  const scheduledFinal = isProRound(index, v.roundTotal);
  const pro = v.status === 'result' ? v.resolution?.result.pro ?? scheduledFinal : scheduledFinal;
  const end = v.status === 'summary';
  const result = v.lastResult;
  const resultVisible = !end && v.status === 'result' && result !== null;
  const hard = boardMode === 'hard';
  const t = v.elapsed ?? 0;
  const crossing = v.status === 'crossing';
  const banks = v.flight?.impacts.filter(hit=>crossing || resultVisible || t >= hit.at).length ?? 0;
  const phase = end ? 'FINISH' : resultVisible && result ?
    hard ? result.timeUp ? 'TIME UP' : 'RESULT' : GRADE_LABEL[result.grade] : crossing ?
    t < TIMING.runStart ? 'CLOUD DOWN' : 'CROSSING' : v.status === 'flying' ? 'IN FLIGHT' :
    v.status === 'intro' ? 'GET READY' : v.charging ? 'CHARGING' : 'AIMING';
  const key = [idle,replay?.tag,position.index,boardMode,index,phase,v.entry,level.id,pro,v.practice,v.receipt?.at,
    result?.points,result?.windowMs,slot?.best?.at].join('/');
  if (key !== prior) {
    prior = key;
    scores(boardMode);
    studio.dataset.mode = idle ? 'replay' : 'live';
    studio.dataset.final = String(pro);
    el('finish').dataset.mode = boardMode;
    put('mode', idle ? replay?.tag ? 'SHOT OF THE DAY' : 'HOUSE DEMO' : v.practice ? 'PRACTICE' : 'LIVE');
    put('live-round', idle ? replay?.tag ?? 'CLOUD COVER' : end ? 'CLOUD COVER' :
      pro ? 'FINAL   /   1.5X' : 'ROUND ' + (index+1) + '/' + v.roundTotal);
    const hiddenMap = hard && !idle && (v.status === 'intro' || v.status === 'aiming');
    put('live-map', end ? '' : hiddenMap ? `ARENA ${index+1}/${v.roundTotal}` : level.title);
    put('live-status', hard && resultVisible && result ? `${pro ? '1.5X   /   ' : ''}+${fmt(result.points)}` : phase);
    el('finish').hidden = !end;
    el('live-canvas').hidden = end;
    tally.hidden = end;
    el('finish-best').hidden = !end;
    if (end) summary(v);
  }
  const windowStrip = el('window-strip');
  const windowFill = el('window-fill') as HTMLElement;
  const showWindow = hard && resultVisible && result !== null;
  const windowHidden = !showWindow;
  if (windowStrip.hidden !== windowHidden) windowStrip.hidden = windowHidden;
  const windowFillAmount = showWindow && result ? Math.min(1, Math.max(0, (result.windowMs ?? 0)/80)) : 0;
  const windowTransform = `scaleX(${windowFillAmount})`;
  if (windowFill.style.transform !== windowTransform) windowFill.style.transform = windowTransform;
  const done = resultVisible ? index+1 : index;
  const remaining = v.roundTotal-done;
  const race = chase(v.totalScore, v.practice ? null : v.leader, remaining, isProRound(v.roundTotal-1,v.roundTotal),
    resultVisible ? 1 : (v.sample?.left ?? level.seconds)/level.seconds, boardMode);
  put('score-label', highlight ? 'THROW SCORE' : idle ? "TODAY'S PAR" : end ? 'FINAL SCORE' : 'RUN SCORE');
  put('live-total', highlight && replay ? fmt(replay.result.points) : idle ? fmt(pars[boardMode]) : fmt(v.totalScore));
  put('gap', highlight && replay ? hard ? `WINDOW ${replay.result.windowMs ?? 0} ms` : chainName(replay.result.bounces) :
    resultVisible && hard && result ? `WINDOW ${result.windowMs ?? 0} ms` : idle ? 'ONE THROW. FIVE LIVES.' : v.practice ? 'UNRANKED' :
    v.receipt ? v.receipt.name + '   /   #' + v.receipt.rank + ' TODAY' : v.entry === 'failed' ? 'UNRANKED' :
    race.target === null ? 'FIRST RUN' : race.outOfReach && remaining > 0 ? '#1 OUT OF REACH' :
    race.need ? fmt(race.need) + ' TO TAKE #1' : 'PAST THE RECORD');
  const leading = end && v.receipt?.rank === 1;
  put('target-line', highlight && replay ? hard ? (replay.result.pro ? 'FINAL   /   1.5X POINTS' : `RELEASE WINDOW ${replay.result.windowMs ?? 0} ms`) :
    (replay.result.pro ? 'FINAL   /   1.5X POINTS' : 'PERFECT COVER') : idle ? 'HIDE THE CROSSING' : v.practice ? 'PRACTICE RUN' :
    leading ? 'NEXT TARGET   '+fmt(nextTarget(v.totalScore,pars[boardMode])) : race.outOfReach && remaining > 0 ?
    fmt(race.need)+' TO TAKE #1' : race.target !== null ? 'TARGET   ' + fmt(race.target) : 'PAR   ' + fmt(pars[boardMode]));
  let call = '';
  let last = false;
  let poses: ReturnType<typeof drawSpectator> = [];
  if (!end) {
    poses = drawSpectator(ctx,level,v,now/1000,reduced.matches);
    const waiting = !resultVisible && (!crossing || t < TIMING.runStart);
    showTally(tally,icons,label,poses,banks,waiting);
    last = poses.some(p=>p.last);
  }
  if (end) {
    const m = mastery(v.results);
    call = v.receipt?.lead ? 'LEAD OF '+fmt(v.receipt.lead) : m.perfect === v.roundTotal ? 'PERFECT RUN' : v.practice ? v.saved + ' SAFE' :
      v.totalScore >= pars[boardMode] ? (v.totalScore === pars[boardMode] ? 'ON PAR' : fmt(v.totalScore-pars[boardMode])+' ABOVE PAR') :
      fmt(pars[boardMode]-v.totalScore)+' BELOW PAR';
  } else if (resultVisible && result) {
    if (hard) call = result.timeUp ? 'TIME UP   /   WINDOW +0' : result.saved < SQUAD_SIZE ?
      (SQUAD_SIZE-result.saved) + ' EXPOSED   /   WINDOW +' + fmt(result.windowBonus ?? 0) :
      'RELEASE WINDOW ' + (result.windowMs ?? 0) + ' ms +' + fmt(result.windowBonus ?? 0);
    else call = Math.round(result.ratio*100)+'% HIDDEN   /   +'+fmt(result.points);
  } else if (hard && !idle) {
    if (v.status === 'aiming') call = (v.sample ? Math.ceil(v.sample.left)+'s   /   ' : '') + (v.charging ? 'RELEASE TO THROW' : 'HOLD TO CHARGE');
    else if (v.status === 'intro') call = 'SAVE ALL FIVE';
    else if (v.status === 'flying') call = 'CLOUD ON THE WAY';
    else if (crossing && t >= TIMING.runStart) {
      const out = poses.filter(p=>p.spotted).length;
      call = out ? out+' EXPOSED' : poses.every(p=>p.arrived) ? 'ALL FIVE SAFE' : 'SAVE ALL FIVE';
    } else call = 'SAVE ALL FIVE';
  } else if (last) call = 'ONE RUNNER LEFT';
  else if (crossing && t >= TIMING.runStart) {
    const out = poses.filter(p=>p.spotted).length;
    call = out ? out+' OUT' : poses.every(p=>p.arrived) ? (banks >= 2 ? chainName(banks)+'   /   PERFECT' : 'ALL FIVE SAFE') : 'CROSS THE GAP';
  } else if (banks) call = chainName(banks);
  else if (crossing) call = 'HOLD YOUR BREATH';
  else if (idle && v.status === 'intro') call = 'WATCH THE THROW';
  else if (v.status === 'flying') call = 'CLOUD ON THE WAY';
  else if (v.charging && index < LIVE_READOUT_ROUNDS && v.ratio !== null) call = Math.round(v.ratio*100)+'% HIDDEN';
  else if (race.outOfReach) call = v.saved+' SAFE   /   '+mastery(v.results).perfect+' PERFECT';
  else if (pro && race.need) call = v.sample ? Math.ceil(v.sample.left)+'s   /   FINAL THROW' : 'FINAL THROW';
  else call = (v.sample ? Math.ceil(v.sample.left)+'s   /   ' : '') + (pro ? '1.5X POINTS' : 'HIDE THE SQUAD');
  put('call',call);
  const flags = el('call').dataset;
  if (flags.last !== String(last)) flags.last = String(last);
  if (flags.tight !== String(call.length > 22)) flags.tight = String(call.length > 22);
}

function fit() {
  const unit = Math.min(innerWidth/1600, innerHeight/900);
  document.documentElement.style.setProperty('--u', unit+'px');
  const scale = Math.min(1, unit*0.76*devicePixelRatio);
  canvas.width = Math.round(1600*scale);
  canvas.height = Math.round(900*scale);
  ctx.setTransform(canvas.width/1600,0,0,canvas.height/900,0,0);
}
window.addEventListener('resize',fit);
onScoresChanged(refresh);
window.setInterval(()=>{ if (dayKey() !== date) refresh(); },1000);
fit();
prepareDeck(ctx);
// Prime the opening wipe and scanner sweep on the same opaque canvas
// before the first replay frame. No game clock or scores are advanced.
const openingReplay = slots[0]?.loop;
if (openingReplay) {
  const opening = openingReplay.sample(0);
  const arena = LEVELS.find(l => l.id === opening.levelId);
  if (arena) drawSpectator(ctx, arena, { ...opening, roundIndex:0, elapsed:.4 }, 0, reduced.matches);
}
scores('normal');
onLive(message=>receive(reduceLive(live,message,Date.now())));
onLiveSnapshot(view=>receive({ ...view, at:Date.now() }));
requestLiveSnapshot();
registerServiceWorker();
requestAnimationFrame(draw);
