import { escapeHtml } from '../utils.js';

// Time to change one's mind, or just to read it
const UNDO_MS = 5000;
const readingTime = (message) => Math.max(2000, message.length * 60);
let removeCurrent = null;

/** A short message at the bottom of the screen, with a way to take back what just happened. */
export function showToast(message, { actionLabel = 'Undo', onAction = null } = {}) {
  removeCurrent?.();
  const el = document.createElement('div');
  el.className = 'toast';
  el.setAttribute('role', 'status');
  el.innerHTML = `<span>${escapeHtml(message)}</span>${onAction ? `<button type="button">${escapeHtml(actionLabel)}</button>` : ''}`;
  const timer = window.setTimeout(remove, onAction ? UNDO_MS : readingTime(message));
  function remove() {
    window.clearTimeout(timer);
    el.remove();
    if (removeCurrent === remove) removeCurrent = null;
  }
  removeCurrent = remove;
  el.querySelector('button')?.addEventListener('click', () => {
    remove();
    onAction();
  });
  document.body.append(el);
}
