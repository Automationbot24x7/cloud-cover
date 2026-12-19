import '@fontsource/barlow-condensed/600.css';
import '@fontsource/barlow-condensed/700.css';
import '@fontsource/barlow-condensed/800.css';
import '@fontsource/barlow-condensed/800-italic.css';
import '@fontsource/barlow/500.css';
import './style.css';
import './board.css';

import { chainName, chase, mastery, nextTarget } from './core/competition';
import { GRADE_LABEL } from './core/resolution';
import { renderBoardRows } from './game/boardRows';
import { LEVELS } from './game/levels';
import { initialLiveView, onLive, onLiveSnapshot, reduceLive, requestLiveSnapshot, type LiveView } from './game/live';
import { drawCourier } from './game/portrait';
import { prepareDeck } from './game/render';
import { loadShot, replayLoop } from './game/replay';
import { dayKey, isProRound, parFor, todaysRun } from './game/run';
import { drawSpectator } from './game/spectator';
import { LIVE_READOUT_ROUNDS, TIMING } from './game/state';
import { loadToday, onScoresChanged } from './game/store';
import { showTally } from './game/tally';
import { registerServiceWorker } from './pwa';

const el = (id: string) => document.getElementById(id)!;
const fmt = (n:number) => n.toLocaleString('en-US');
function put(id: string, value: string) {
  const node = el(id);
  if (node.textContent !== value) node.textContent = value;
}
const canvas = el('live-canvas') as HTMLCanvasElement;
// Prefer a CPU-backed canvas on the auxiliary screen. Compiling the
// first clipped gradients on the shared GPU can stall the player's view.
const ctx = canvas.getContext('2d', {alpha:false, willReadFrequently:true})!;
const studio = el('studio');
const tally = el('live-tally');
const icons = tally.querySelector('.tally-icons')!.children;
const label = tally.querySelector<HTMLElement>('.tally-label')!;
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
let live = initialLiveView();
let date = dayKey();
let par = parFor(todaysRun(LEVELS, date));
let replay = replayLoop(loadShot());
let replayStart = performance.now() - replay.crossingAt*1000;
let table = '';
let prior = '';

function scores() {
  const entries = loadToday();
  const rows = entries.slice(0,10);
  const stamp = live.receipt?.at;
  const key = JSON.stringify([rows,stamp]);
  if (key !== table) {
    table = key;
    renderBoardRows(el('board'), rows, 10, stamp);
  }
  put('board-foot', entries.length ? entries.length + (entries.length === 1 ? ' RUN TODAY' : ' RUNS TODAY') : 'SET THE FIRST SCORE');
}

function refresh() {
  date = dayKey();
  par = parFor(todaysRun(LEVELS, date));
  replay = replayLoop(loadShot(date));
  replayStart = performance.now();
  scores();
}

function receive(view: LiveView) {
  const previous = live;
  live = view;
  if (live.status === 'idle' && previous.status !== 'idle') refresh();
  else if (live.receipt?.at !== previous.receipt?.at) scores();
}

function summary(v: LiveView) {
  const receipt = v.receipt;
  const stats = mastery(v.results);
  drawCourier(el('victory') as HTMLCanvasElement, stats.perfect, receipt?.record);
  el('finish').dataset.record = String(!!receipt?.record);
  const record = v.leader !== null && v.totalScore > v.leader;
  const label = v.practice ? 'RUN COMPLETE' : receipt ? receipt.record ? 'NEW HIGH SCORE' : 'SCORE SAVED' :
    v.entry === 'failed' ? 'SCORE NOT SAVED' : record ? 'NEW HIGH SCORE' : 'RUN COMPLETE';
  put('finish-label', label);
  put('headline', v.practice ? 'UNRANKED' : receipt ? receipt.name + '   ·   #' + receipt.rank + ' TODAY' :
    v.entry === 'failed' ? 'UNRANKED' : 'YOUR SCORE');
  el('finish').dataset.saved = String(!!receipt);
  put('finish-score', fmt(v.totalScore));
  put('finish-stats', v.saved + '/' + v.squad + ' SAFE   /   ' + stats.perfect + ' PERFECT');
  put('finish-best', receipt?.highlight ? 'SHOT OF THE DAY   /   ' + receipt.name :
    stats.best?.points ? 'BEST THROW   /   ' + LEVELS.find(l=>l.id===stats.best?.levelId)?.title + '   ·   ' + fmt(stats.best.points) + ' POINTS' : '');
}

function draw(now: number) {
  requestAnimationFrame(draw);
  if (live.status !== 'idle' && Date.now()-live.at >= 20000) receive(initialLiveView());
  const idle = live.status === 'idle';
  const highlight = idle && replay.tag;
  const v = idle ? replay.sample((now-replayStart)/1000) : live;
  const level = LEVELS.find(l => l.id === v.levelId);
  if (!level) return;
  const index = v.roundIndex ?? 0;
  const pro = isProRound(index, v.roundTotal);
  const end = v.status === 'summary';
  const result = v.lastResult;
  const t = v.elapsed ?? 0;
  const crossing = v.status === 'crossing';
  const banks = v.flight?.impacts.filter(hit=>crossing || result || t >= hit.at).length ?? 0;
  const phase = end ? 'FINISH' : result ? GRADE_LABEL[result.grade] : crossing ?
    t < TIMING.runStart ? 'CLOUD DOWN' : 'CROSSING' : v.status === 'flying' ? 'IN FLIGHT' :
    v.status === 'intro' ? 'GET READY' : v.charging ? 'CHARGING' : 'AIMING';
  const key = [idle,replay.tag,index,phase,v.entry,level.id,pro,v.practice,v.receipt?.at].join('/');
  if (key !== prior) {
    prior = key;
    studio.dataset.mode = idle ? 'replay' : 'live';
    studio.dataset.final = String(pro);
    put('mode', idle ? replay.tag ? 'SHOT OF THE DAY' : 'HOUSE DEMO' : v.practice ? 'PRACTICE' : 'LIVE');
    put('live-round', idle ? replay.tag ?? 'CLOUD COVER' : end ? 'CLOUD COVER' :
      pro ? 'FINAL   /   1.5X' : 'ROUND ' + (index+1) + '/' + v.roundTotal);
    put('live-map', end ? '' : level.title);
    put('live-status', phase);
    el('finish').hidden = !end;
    el('live-canvas').hidden = end;
    tally.hidden = end;
    el('finish-best').hidden = !end;
    if (end) summary(v);
  }
  const done = result ? index+1 : index;
  const remaining = v.roundTotal-done;
  const race = chase(v.totalScore, v.leader, remaining, isProRound(v.roundTotal-1,v.roundTotal),
    result ? 1 : (v.sample?.left ?? level.seconds)/level.seconds);
  put('score-label', highlight ? 'THROW SCORE' : idle ? "TODAY'S PAR" : end ? 'FINAL SCORE' : 'RUN SCORE');
  put('live-total', fmt(highlight ? replay.result.points : idle ? par : v.totalScore));
  put('gap', highlight ? chainName(replay.result.bounces) : idle ? 'ONE THROW. FIVE LIVES.' : v.practice ? 'UNRANKED' : v.receipt ? v.receipt.name + '   /   #' + v.receipt.rank + ' TODAY' :
    v.entry === 'failed' ? 'UNRANKED' : race.target === null ? 'FIRST RUN' :
    race.outOfReach && remaining > 0 ? '#1 OUT OF REACH' :
    race.need ? fmt(race.need) + ' TO TAKE #1' : 'PAST THE RECORD');
  const leading = end && v.entry !== 'failed' &&
    (v.receipt ? v.receipt.rank === 1 : v.leader === null || v.totalScore > v.leader);
  put('target-line', highlight ? (replay.result.pro ? 'FINAL   /   1.5X POINTS' : 'PERFECT COVER') : idle ? 'HIDE THE CROSSING' : v.practice ? 'PRACTICE RUN' :
    leading ? 'NEXT TARGET   '+fmt(nextTarget(v.totalScore,par)) : race.outOfReach && remaining > 0 ?
    fmt(race.need)+' TO TAKE #1' : race.target !== null ? 'TARGET   ' + fmt(race.target) : 'PAR   ' + fmt(par));
  let call = '';
  let last = false;
  if (end) {
    const m = mastery(v.results);
    call = v.receipt?.lead ? 'LEAD OF '+fmt(v.receipt.lead) : m.perfect === v.roundTotal ? 'PERFECT RUN' : v.practice ? v.saved + ' SAFE' :
      v.totalScore >= par ? (v.totalScore === par ? 'ON PAR' : fmt(v.totalScore-par)+' ABOVE PAR') : fmt(par-v.totalScore)+' BELOW PAR';
  } else {
    const poses = drawSpectator(ctx,level,v,now/1000,reduced.matches);
    const waiting = !result && (!crossing || t < TIMING.runStart);
    showTally(tally,icons,label,poses,banks,waiting);
    last = poses.some(p=>p.last);
    if (result) call = Math.round(result.ratio*100)+'% HIDDEN   /   +'+fmt(result.points);
    else if (last) call = 'ONE RUNNER LEFT';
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
  }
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
scores();
onLive(message=>receive(reduceLive(live,message,Date.now())));
onLiveSnapshot(view=>receive({ ...view, at:Date.now() }));
requestLiveSnapshot();
registerServiceWorker();
requestAnimationFrame(draw);
