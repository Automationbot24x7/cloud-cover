import { chainName, chase, mastery, nextTarget } from '../core/competition';
import { modeOf, windowShare } from '../core/hard';
import type { RunMode } from '../core/types';
import type { Receipt } from './live';
import { GRADE_LABEL } from '../core/resolution';
import { sfx } from './audio';
import { renderBoardRows } from './boardRows';
import { WORLD, type Level } from './levels';
import { drawCourier } from './portrait';
import { routeCue } from './routeCue';
import { releaseMeter } from './meter';
import { fillCard, HARD_BRIEF, nextThrow, windowLine } from './recap';
import { isProRound } from './run';
import { squadPoses } from './squad';
import { showBanks, showTally } from './tally';
import { pullShare, SQUAD_SIZE, TIMING, type GameState, type Grade, type RoundResult } from './state';
import { loadToday, saveScore, type ScoreEntry } from './store';

const GRADE_COLOR: Record<Grade, string> = {
  0: 'var(--coral)',
  1: 'var(--amber)',
  2: 'var(--blue)',
  3: 'var(--mint)',
};

const TAG_LENGTH = 3;
/** Seconds the name-entry screen waits before giving the booth back to the next fan. */
const ENTRY_IDLE = 20;
/** Seconds the saved-score screen stays up. */
const SAVED_IDLE = 10;

export function placing(total: number, scores: number[], par?: number) {
  const ahead = scores.filter(n => n >= total);
  const rank = ahead.length + 1;
  const target = ahead.length ? ahead[ahead.length-1] + 1 : nextTarget(total,par);
  const next = scores.filter(n => n >= target).length + 1;
  return { rank, next, gap: target-total, target };
}

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing element #${id}`);
  return node as T;
}

/** Title a fan earns from the share of the squad they saved. */
export function rankFor(saved: number, squad: number): string {
  const share = squad > 0 ? saved / squad : 0;
  if (share >= 0.93) return 'FLOCK ACE';
  if (share >= 0.75) return 'SMOKE PRO';
  if (share >= 0.5) return 'COVER CADET';
  return 'FRESH RECRUIT';
}

export interface Hud {
  /** Per-frame refresh of the numbers that animate. */
  frame(state: GameState): void;
  /** Explain a quick tap near the pointer without covering its target. */
  showHold(x: number, y: number): void;
  /** Flash "TIME'S UP" when the round timer runs out. */
  showTimeUp(): void;
  /** Show the title screen. `dailyTitle` names today's final map. */
  showAttract(): void;
  hideAttract(): void;
  /** Open a round. Hard names the arena by number and chases the Hard leader. */
  showRound(index: number, level: Level, total: number, leader: number | null, score: number, mode?: RunMode): void;
  showAim(): void;
  showThrow(): void;
  showResult(result: RoundResult, index: number): void;
  /** Show the run card and the tag entry for this mode's board. */
  showSummary(results: RoundResult[], score: number, par?: number, mode?: RunMode): void;
  /** Clear yesterday's targets and close any expired score entry. */
  expireDaily(): void;
  /** Advance idle timers. Returns true when the HUD wants the game reset to attract. */
  tick(dt: number): boolean;
  /** Feed a key press to the name entry, if it is open. */
  key(event: KeyboardEvent): void;
  /** True while the summary screen is up. */
  inSummary(): boolean;
}

export interface HudActions {
  canSave?(): boolean;
  commit?(receipt: Receipt | null): void;
  /** Start a run. The HARD button asks for Hard, every other title click for Normal. */
  play(mode?: RunMode): void;
  reset(): void;
}

export function createHud(actions: HudActions, totalRounds: number): Hud {
  const pips = el<HTMLDivElement>('pips');
  const roundTitle = el<HTMLDivElement>('round-title');
  const score = el<HTMLSpanElement>('score');
  const timerFill = el<HTMLDivElement>('timer-fill');
  const hint = el<HTMLDivElement>('hint');
  const meter = releaseMeter(el('profile'), el('needle'));
  const banner = el<HTMLDivElement>('banner');
  const toast = el<HTMLDivElement>('toast');
  const attract = el<HTMLElement>('attract');
  const summary = el<HTMLElement>('summary');
  const entry = el<HTMLDivElement>('entry');
  const saved = el<HTMLDivElement>('saved');
  const slots = el<HTMLDivElement>('entry-slots');
  const keys = el<HTMLDivElement>('entry-keys');
  const saveButton = el<HTMLButtonElement>('save');
  const idleFill = el<HTMLDivElement>('idle-fill');
  const entryIdleFill = el<HTMLDivElement>('entry-idle-fill');
  const timeUp = el<HTMLDivElement>('timeup');
  const tally = el('tally');
  const banks = el('banks');
  const icons = el('tally-icons').children;
  const tallyLabel = el('tally-label');
  const hud = el('hud');
  const runMode = el('run-mode');
  const power = el('power');
  const powerValue = el('power-value');
  const powerFill = el('power-fill');
  const windowStrip = el('toast-window');
  const windowFill = el('toast-window-fill');

  // Advice belongs to this throw only. It never enters the saved score.
  const tips = new WeakMap<RoundResult,string>();
  let timedOut = false;
  let leader: number | null = null;
  let tag = '';
  let finalScore = 0;
  let finalSaved = 0;
  let finalPerfect = 0;
  let idle = 0;
  let idleLimit = 0;
  let wantsReset = false;
  let summaryAge = 0;
  /** The board this run plays for. Set by the round and the summary, Normal on the title. */
  let mode: RunMode = 'normal';
  let shownLevel: Level | null = null;

  for (let i = 0; i < totalRounds; i++) {
    const pip = document.createElement('div');
    pip.className = 'pip';
    pips.append(pip);
  }

  function restartAnimation(node: HTMLElement): void {
    node.hidden = false;
    node.style.animation = 'none';
    void node.offsetWidth;
    node.style.animation = '';
  }

  function paintSlots(): void {
    slots.replaceChildren();
    for (let i = 0; i < TAG_LENGTH; i++) {
      const slot = document.createElement('div');
      slot.className = 'slot' + (i === tag.length ? ' now' : '');
      slot.textContent = tag[i] ?? '';
      slots.append(slot);
    }
    saveButton.disabled = tag.length < TAG_LENGTH;
  }

  function type(letter: string): void {
    if (tag.length >= TAG_LENGTH) return;
    tag += letter;
    idle = 0;
    sfx.ui();
    paintSlots();
  }

  function erase(): void {
    if (!tag.length) return;
    tag = tag.slice(0, -1);
    idle = 0;
    paintSlots();
  }

  function commit(): void {
    if (tag.length < TAG_LENGTH || entry.hidden) return;
    const at = Date.now();
    const hard = mode === 'hard';
    const previous = loadToday(at, mode)[0];
    const row: ScoreEntry = { name: tag, score: finalScore, saved: finalSaved, squad: totalRounds * SQUAD_SIZE, at };
    const rank = actions.canSave?.() === false ? 0 : saveScore(hard ? { ...row, mode } : row, mode);
    const record = rank === 1 && !!previous && finalScore > previous.score;
    const lead = record ? finalScore - previous.score : undefined;
    const plain: Receipt = { name: tag, at, rank, record, lead, highlight: false };
    const receipt: Receipt | null = !rank ? null : hard ? { ...plain, mode } : plain;
    actions.commit?.(receipt);
    if (record) sfx.record();
    else if (rank) sfx.ui();
    if (receipt?.highlight) el('summary-kicker').textContent = 'SHOT OF THE DAY';
    if (lead) {
      summary.dataset.record = 'true';
      drawCourier(el('portrait'),finalPerfect,true);
      const margin = 'LEAD OF '+lead.toLocaleString('en-US');
      el('summary-kicker').textContent = margin + (receipt?.highlight ? '   /   SHOT OF THE DAY' : '');
    }
    entry.hidden = true;
    saved.hidden = false;
    el('saved-rank').textContent = rank > 0 ? `${tag}   ·   #${rank} TODAY` : 'SCORE NOT SAVED';
    if (rank > 0) el('placing').textContent = record ? 'NEW HIGH SCORE' : 'SCORE SAVED';
    else {
      el('placing').textContent = 'UNRANKED';
      el('target').textContent = 'TRY AGAIN NEXT RUN';
    }
    renderBoardRows(el('summary-board'), loadToday(Date.now(), mode), 5, rank ? at : undefined, true);
    idle = 0;
    summaryAge = Math.min(summaryAge,45-SAVED_IDLE);
    idleLimit = SAVED_IDLE;
  }

  for (const letter of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') {
    const key = document.createElement('button');
    key.type = 'button';
    key.className = 'key';
    key.textContent = letter;
    key.addEventListener('click', () => type(letter));
    keys.append(key);
  }
  const back = document.createElement('button');
  back.type = 'button';
  back.className = 'key wide';
  back.textContent = 'DEL';
  back.addEventListener('click', erase);
  keys.append(back);

  saveButton.addEventListener('click', commit);
  el('skip').addEventListener('click', () => { wantsReset = true; });
  el('again').addEventListener('click', () => {
    sfx.ui();
    wantsReset = true;
  });
  attract.addEventListener('click', (event) => {
    const target = event.target as HTMLElement | null;
    actions.play(target?.closest?.('#hard') ? 'hard' : 'normal');
  });

  return {
    expireDaily() {
      leader = null;
      if (!banner.hidden) el('banner-title').textContent = 'NEW DAY';
      if (!summary.hidden) {
        summary.dataset.record = 'false';
        drawCourier(el('portrait'), finalPerfect);
        el('summary-kicker').textContent = 'RUN COMPLETE';
        el('placing').textContent = 'UNRANKED';
        el('target').textContent = 'START A NEW RUN';
        el('summary-par').textContent = '';
        el('saved-rank').textContent = 'PREVIOUS DAY';
        entry.hidden = true;
        saved.hidden = false;
        renderBoardRows(el('summary-board'), loadToday(Date.now(), mode), 5);
        idle = 0;
        idleLimit = SAVED_IDLE;
      }
    },

    frame(state) {
      const hard = state.mode === 'hard';
      hud.hidden = state.phase === 'attract' || state.phase === 'summary';
      if (hud.dataset.phase !== state.phase) hud.dataset.phase = state.phase;
      if (state.phase !== 'flight') timeUp.hidden = true;
      const shown = Math.round(state.shownScore).toLocaleString('en-US');
      if (score.textContent !== shown) score.textContent = shown;
      if (state.phase === 'intro') {
        const brief = el('banner-brief');
        const text = state.queued ? 'Keep holding. Charge starts when the banner lifts.' : hard ? HARD_BRIEF : state.level.brief;
        if (brief.textContent !== text) brief.textContent = text;
        brief.classList.toggle('queued',state.queued);
      }
      if (state.charging || state.phase !== 'aim') el('hold-hint').hidden = true;
      const flying = state.phase === 'flight';
      showBanks(banks, flying || state.phase === 'reveal' ? state.flight : null,
        state.phaseTime + (flying ? 0 : state.flightDuration));
      // Squad tally: one icon per runner, filled safe or spotted as each one finishes.
      const running = (state.phase === 'reveal' && state.phaseTime >= TIMING.runStart - 0.2) || state.phase === 'result';
      tally.hidden = !running;
      if (running) {
        const finish = state.level.crossing.b;
        const reviewing = state.phase === 'result' && tips.has(state.resolution!.result);
        tally.style.left = reviewing ? '81%' : finish.y < 700 ? '50%' : finish.x >= WORLD.w / 2 ? '24%' : '76%';
        showTally(tally, icons, tallyLabel, squadPoses(state), state.resolution!.result.bounces);
      }
      power.hidden = !(hard && state.phase === 'aim');
      if (state.phase === 'aim' && hard) {
        // Hard reads a fixed ruler only. No meter, no green, no hint at a good release.
        // At rest the ruler reads zero: the resting charge is not a throw.
        const value = state.charging ? String(Math.round(state.charge)) : '0';
        if (powerValue.textContent !== value) powerValue.textContent = value;
        powerFill.style.transform = `scaleX(${state.charging ? Math.max(0, Math.min(1, pullShare(state))) : 0})`;
        const dir = !state.charging ? '' : state.chargeDir > 0 ? 'up' : 'down';
        if (power.dataset.dir !== dir) power.dataset.dir = dir;
      }
      if (state.phase === 'aim') {
        const hasGreen = hard ? false : meter.frame(state);
        const instruction = hard ? (state.charging ? 'RELEASE TO THROW' : 'HOLD TO CHARGE') :
          state.charging && state.live?.open === 0 ? 'RELEASE NOW' :
          !state.charging ? (hasGreen || state.timeLeft <= 2 ? 'HOLD TO CHARGE' : 'AIM FOR GREEN') :
          hasGreen ? 'RELEASE ON GREEN' : state.timeLeft <= 2 && state.live?.cloud ? 'RELEASE FOR COVER' : 'STEER FOR GREEN';
        if (hint.textContent !== instruction) hint.textContent = instruction;
        hint.classList.toggle('ready', !hard && state.charging && state.live?.open === 0);
        const race = chase(state.score, leader, totalRounds-state.roundIndex,
          isProRound(totalRounds-1,totalRounds), state.timeLeft/state.level.seconds, state.mode);
        const goal = el('chase');
        const text = leader === null ? (hard ? 'SAVE ALL FIVE' : 'GREEN = 5 SAFE') : !race.need ? 'PAST THE RECORD' :
          race.outOfReach ? mastery(state.results).saved+' SAFE SO FAR' :
          race.need.toLocaleString('en-US')+' TO TAKE #1';
        if (goal.textContent !== text) goal.textContent = text;
      }
      const seconds = el('seconds');
      seconds.hidden = state.phase !== 'aim';
      const time = Math.ceil(state.timeLeft) + 's';
      if (seconds.textContent !== time) seconds.textContent = time;
      seconds.classList.toggle('urgent', state.timeLeft <= 3);
      const share = state.phase === 'aim' ? Math.max(0, state.timeLeft / state.level.seconds) : state.phase === 'intro' ? 1 : 0;
      timerFill.style.transform = `scaleX(${share})`;
      timerFill.classList.toggle('low', state.phase === 'aim' && state.timeLeft <= 3);
    },

    showAttract() {
      const leader = loadToday()[0];
      el('best').textContent = `${totalRounds} ${totalRounds === 1 ? 'ARENA' : 'ARENAS'}   /   ${leader ? "TODAY'S BEST   " + leader.name + '   ' + leader.score.toLocaleString('en-US') : "SET TODAY'S FIRST SCORE"}`;
      summary.hidden = true;
      banner.hidden = true;
      toast.hidden = true;
      attract.hidden = false;
      hint.style.opacity = '0';
      roundTitle.textContent = '';
      pips.querySelectorAll('.pip').forEach((p) => (p.className = 'pip'));
      mode = 'normal';
      shownLevel = null;
      hud.dataset.mode = mode;
      runMode.hidden = true;
      power.hidden = true;
      power.dataset.dir = '';
      el('summary-mode').hidden = true;
    },

    hideAttract() {
      attract.hidden = true;
    },

    showRound(index, level, total, best, totalScore, runAs = 'normal') {
      timedOut = false;
      leader = best;
      mode = runAs;
      shownLevel = level;
      const hard = mode === 'hard';
      // Until release a Hard round is only a number: a map name or route could point the way.
      const name = hard ? `ARENA ${index + 1}/${total}` : level.title;
      hud.dataset.mode = mode;
      runMode.hidden = !hard;
      const race = chase(totalScore, best, total-index, isProRound(total-1,total), 1, mode);
      toast.hidden = true;
      const pro = isProRound(index, total);
      el('hud').classList.toggle('pro', pro);
      el('round-no').textContent = pro ? 'PRO   1.5X' : `ROUND ${index+1}/${total}`;
      el('banner-kicker').textContent = pro ? 'FINAL ROUND   /   1.5X POINTS' : index === total - 1 ? 'FINAL ROUND' : `ROUND ${index + 1} OF ${total}`;
      el('banner-title').textContent = pro && best !== null
        ? !race.need ? 'PAST THE RECORD' : race.outOfReach ? 'SAVE THE LAST FIVE' : race.need.toLocaleString('en-US')+' TO TAKE #1'
        : name;
      el('banner-brief').textContent = hard ? HARD_BRIEF : level.brief;
      banner.hidden = false;
      roundTitle.textContent = name;
      el('route-cue').textContent = hard ? '' : routeCue(level);
      pips.querySelectorAll('.pip').forEach((p, i) => p.classList.toggle('now', i === index));
      hint.style.opacity = '0';
    },

    showHold(x, y) {
      const hold = el<HTMLDivElement>('hold-hint');
      const unit = el('stage').getBoundingClientRect().width / WORLD.w;
      const left = Math.max(162, Math.min(x/unit, WORLD.w-162));
      const top = Math.max(124, Math.min(y/unit, 788));
      hold.style.left = `${left*unit}px`;
      hold.style.top = `${(top + (top < 204 ? 92 : -92))*unit}px`;
      restartAnimation(hold);
    },

    showTimeUp() {
      timedOut = true;
      restartAnimation(timeUp);
    },

    showAim() {
      banner.hidden = true;
      hint.style.opacity = '1';
    },

    showThrow() {
      hint.style.opacity = '0';
      // The throw is committed, so the real map name can come back.
      if (shownLevel) roundTitle.textContent = shownLevel.title;
    },

    showResult(result, index) {
      const hard = modeOf(result) === 'hard';
      // Hard gives no advice: the window line is the whole review.
      const cue = hard || result.saved === SQUAD_SIZE ? '' : timedOut ? 'HOLD, THEN RELEASE' : meter.review();
      if (cue) tips.set(result, cue);
      hud.dataset.review = !cue ? '' : timedOut ? 'clock' : 'shot';
      el('advice').textContent = cue;
      toast.style.setProperty('--grade', GRADE_COLOR[result.grade]);
      el('toast-grade').textContent = result.grade === 0 ? '' :
        result.pro && result.grade === 3 ? 'PERFECT FINAL' : GRADE_LABEL[result.grade];
      const exposed = result.saved === SQUAD_SIZE ? '' : `${SQUAD_SIZE-result.saved} EXPOSED`;
      el('toast-out').textContent = hard && timedOut ? ['TIME UP', exposed].filter(Boolean).join('   /   ') : exposed;
      el('toast-percent').textContent = hard ? windowLine(result, timedOut) : `${Math.round(result.ratio * 100)}% HIDDEN`;
      windowStrip.hidden = !hard;
      windowFill.style.transform = `scaleX(${hard && !timedOut && result.saved === SQUAD_SIZE ? windowShare(result.windowMs ?? 0) : 0})`;
      el('toast-points').textContent = `+${result.points.toLocaleString('en-US')}`;
      const chips = el('toast-chips');
      chips.replaceChildren();
      const safe = document.createElement('strong');
      safe.id = 'toast-safe';
      safe.textContent = `${result.saved}/${SQUAD_SIZE} SAFE`;
      chips.append(safe);
      if (hard) {
        const chip = document.createElement('span');
        chip.className = 'chip hard';
        chip.textContent = 'HARD';
        chips.append(chip);
      }
      if (result.pro) {
        const chip = document.createElement('span');
        chip.className = 'chip pro';
        chip.textContent = 'PRO 1.5X';
        chips.append(chip);
      }
      if (result.bounces > 0) {
        const chip = document.createElement('span');
        chip.className = 'chip';
        chip.textContent = chainName(result.bounces);
        chips.append(chip);
      }
      if (!hard && result.timeBonus >= 120) {
        const chip = document.createElement('span');
        chip.className = 'chip speed';
        chip.textContent = 'QUICK';
        chips.append(chip);
      }
      restartAnimation(toast);
      const pip = pips.children[index];
      if (pip) pip.className = `pip g${result.grade}`;
    },

    showSummary(results, total, par, runAs = 'normal') {
      mode = runAs;
      const hard = mode === 'hard';
      const parLine = el('summary-par');
      const fmt = (n:number) => n.toLocaleString('en-US');
      const today = loadToday(Date.now(), mode);
      el('summary-mode').hidden = !hard;
      const best = today[0]?.score ?? null;
      const {rank,next,gap,target} = placing(total,today.map(e=>e.score),par);
      const m = mastery(results);
      const shot = m.best!;
      const race = chase(total,best,0,false);
      el('summary-kicker').textContent = m.perfect === results.length ? 'PERFECT RUN' : 'RUN COMPLETE';
      el('placing').textContent = best === null ? 'FIRST RUN' : total > best ? 'BEAT THE LEADER' :
        total === best ? 'TIED THE LEADER' : fmt(race.need)+' TO TAKE #1';
      el('target').textContent = rank > 1 && next > 1 ? fmt(gap)+' MORE FOR #'+next :
        rank === 1 ? 'NEXT TARGET   '+fmt(target) : 'TARGET   '+fmt(race.target!);
      parLine.textContent = par ? total === par ? 'ON PAR' : fmt(Math.abs(total-par))+(total>par?' ABOVE':' BELOW')+' PAR' : '';
      summary.dataset.record = 'false';
      finalPerfect = m.perfect;
      drawCourier(el('portrait'),finalPerfect);
      el('mastery').textContent = m.perfect+' PERFECT   /   '+(m.chain ?
        'BEST CHAIN   '+m.chain+(m.chain === 1 ? ' BANK' : ' BANKS') : m.perfect ? 'DIRECT COVER' : 'HIDE ALL FIVE FOR PERFECT');
      el('improve').textContent = nextThrow(results, tips);
      el('breakdown').textContent = hard
        ? fmt(m.cover)+' COVER   +   '+fmt(m.speed)+' SPEED   +   '+fmt(m.window)+' WINDOW   +   '+fmt(m.extra)+' FINAL BONUS'
        : fmt(m.cover)+' COVER   +   '+fmt(m.speed)+' SPEED   +   '+fmt(m.banks)+' BANKS'+(m.extra ? '   +   '+fmt(m.extra)+' FINAL BONUS' : '');
      summaryAge = 0;
      parLine.dataset.beat = par && total >= par ? 'yes' : 'no';
      toast.hidden = true;
      banner.hidden = true;
      hint.style.opacity = '0';
      finalScore = total;
      finalSaved = results.reduce((sum, r) => sum + r.saved, 0);
      const squad = results.length * SQUAD_SIZE;
      el('summary-rank').textContent = rankFor(finalSaved, squad);
      el('summary-score').textContent = total.toLocaleString('en-US');
      el('summary-saved').textContent = `${finalSaved}/${squad}`;
      fillCard(el('summary-rounds'), results, shot);
      tag = '';
      paintSlots();
      entry.hidden = false;
      saved.hidden = true;
      summary.hidden = false;
      idle = 0;
      idleLimit = ENTRY_IDLE;
      if (actions.canSave?.() === false) {
        entry.hidden = true;
        saved.hidden = false;
        el('placing').textContent = 'UNRANKED';
        el('target').textContent = 'PLAY THE DAILY SIX TO COMPETE';
        el('saved-rank').textContent = "TODAY'S BEST";
        renderBoardRows(el('summary-board'),today,5);
        idleLimit = SAVED_IDLE;
      }
      wantsReset = false;
    },

    tick(dt) {
      if (summary.hidden) return false;
      idle += dt;
      // Both name entry and the saved screen show how long until the booth resets for the next fan.
      const left = `scaleX(${Math.max(0, Math.min(1-idle/idleLimit, (45-summaryAge)/idleLimit))})`;
      idleFill.style.transform = left;
      entryIdleFill.style.transform = left;
      summaryAge += dt;
      if (idle >= idleLimit || summaryAge >= 45 || wantsReset) {
        wantsReset = false;
        return true;
      }
      return false;
    },

    key(event) {
      if (summary.hidden || entry.hidden) return;
      if (/^[a-zA-Z]$/.test(event.key)) type(event.key.toUpperCase());
      else if (event.key === 'Backspace') erase();
      else if (event.key === 'Enter') commit();
    },

    inSummary() {
      return !summary.hidden;
    },
  };
}
