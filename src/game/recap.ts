import { PRO_MULTIPLIER, scoreThrow, SQUAD_SIZE, type RoundResult } from '../core/resolution';
import { LEVELS } from './levels';
import { routeCue } from './routeCue';

function course(r: RoundResult) {
  return LEVELS.find(l => l.id === r.levelId)!;
}

export function nextThrow(results: RoundResult[], tips?: WeakMap<RoundResult,string>) {
  // Compare the cover component only. Timing and bank bonuses depend
  // on the next throw and should never be promised on the recap.
  const full = scoreThrow(1,0,0,false).basePoints;
  // Round the new total before taking the difference, just as the
  // scorer does. A half point may already have rounded up in r.points.
  const recover = (r: RoundResult) =>
    Math.round((full+r.timeBonus+r.styleBonus)*(r.pro ? PRO_MULTIPLIER : 1)) - r.points;
  const weakest = results.reduce((a,b) => recover(a) > recover(b) ||
    (recover(a) === recover(b) && a.points <= b.points) ? a : b);
  const level = course(weakest);
  const advice = tips?.get(weakest);
  const cue = weakest.ratio < 1 ? (advice && advice !== 'TRY A NEW ANGLE' ? advice :
    routeCue(level)+'   /   RELEASE ON GREEN') :
    weakest.bounces === 0 ? 'Try a bank shot for a 75 point bonus.' :
    weakest.bounces === 1 ? 'Two banks and full cover earn a 150 point bonus.' :
    'Aim for the first green pass to earn more speed points.';
  const gain = recover(weakest);
  const reward = gain ? '   /   5 SAFE = +'+gain.toLocaleString('en-US')+' COVER' : '';
  return level.title.toUpperCase()+'   /   '+cue+reward;
}

export function fillCard(list: HTMLElement, results: RoundResult[], best: RoundResult) {
  list.replaceChildren();
  const compact = results.length > 6;
  list.dataset.compact = String(compact);
  for (const r of results) {
    const row = document.createElement('div');
    row.className = 'run-row';
    const title = document.createElement('strong');
    title.textContent = course(r).title;
    const label = document.createElement('b');
    if (r === best && r.points > 0) {
      label.textContent = 'BEST';
      row.classList.add('best');
    }
    const count = document.createElement('span');
    if (compact) count.textContent = r.saved+'/'+SQUAD_SIZE;
    else {
      count.className = 'tally-icons';
      count.setAttribute('aria-label', r.saved+' of '+SQUAD_SIZE+' safe');
      for (let i=0; i<SQUAD_SIZE; i++) {
        const face = document.createElement('i');
        face.className = i < r.saved ? 'safe' : 'spotted';
        count.append(face);
      }
    }
    const points = document.createElement('strong');
    points.textContent = r.points.toLocaleString('en-US');
    const multiplier = document.createElement('b');
    multiplier.textContent = r.pro ? '1.5X' : '';
    row.append(title,label,count,multiplier,points);
    list.append(row);
  }
}
