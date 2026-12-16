import type { Vec } from '../core/types';
import type { Game } from './game';
import { WORLD } from './levels';

/** One owner across both canvases. Capture normally delivers the release.
 * Window listeners also cover browsers that refuse or lose capture. */
export function bindInput(
  stage: HTMLElement, game: Game, toWorld: (event: PointerEvent) => Vec,
  unlock: () => void, lastPointer: Vec,
) {
  let owner: number | null = null;
  let pending: PointerEvent | null = null;

  function cancel() {
    const id = owner;
    owner = null;
    pending = null;
    game.cancel();
    if (id !== null && stage.hasPointerCapture?.(id)) stage.releasePointerCapture(id);
  }

  function aim(event: PointerEvent) {
    lastPointer.x = event.clientX;
    lastPointer.y = event.clientY;
    if (event.pointerType === 'touch') {
      const box = stage.getBoundingClientRect();
      game.state.touch = {
        x: (event.clientX - box.left) * WORLD.w / box.width,
        y: (event.clientY - box.top) * WORLD.h / box.height,
      };
    }
    game.pointer(toWorld(event));
  }

  stage.addEventListener('pointerdown', event => {
    if (!(event.target instanceof HTMLCanvasElement) || owner !== null || !event.isPrimary || event.button !== 0) return;
    if (game.state.phase !== 'aim' && game.state.phase !== 'intro') return;
    owner = event.pointerId;
    pending = null;
    unlock();
    try {
      stage.setPointerCapture(owner);
    } catch {
      // Window listeners still receive releases inside the browser.
    }
    aim(event);
    game.press(event.timeStamp / 1000);
  });
  window.addEventListener('pointermove', event => {
    if (owner === null) {
      if (!(event.target instanceof HTMLCanvasElement) || event.pointerType !== 'mouse' || event.buttons) return;
    } else {
      if (event.pointerId !== owner) return;
      if (!(event.buttons & 1)) return cancel();
    }
    pending = event;
  });
  window.addEventListener('pointerup', event => {
    if (owner !== event.pointerId) return;
    if (event.button !== 0) return cancel();
    pending = null;
    owner = null;
    game.release(event.timeStamp / 1000);
  });
  const lost = (event: PointerEvent) => {
    if (owner === event.pointerId) cancel();
  };
  window.addEventListener('pointercancel', lost);
  window.addEventListener('lostpointercapture', lost);
  // Without capture we cannot rely on an up event beyond the window.
  // Moving over the letterbox or HUD is still a valid drag.
  window.addEventListener('pointerout', event => {
    if (event.relatedTarget === null && owner === event.pointerId && !stage.hasPointerCapture?.(owner)) cancel();
  });
  window.addEventListener('blur', cancel);
  window.addEventListener('pagehide', cancel);
  document.addEventListener('visibilitychange', () => { if (document.hidden) cancel(); });
  stage.addEventListener('contextmenu', event => event.preventDefault());

  return {
    cancel,
    flush() {
      if (pending && (game.state.phase === 'aim' || game.state.phase === 'intro')) aim(pending);
      pending = null;
    },
  };
}
