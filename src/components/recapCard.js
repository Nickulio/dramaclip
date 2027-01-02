import { holdFocus } from '../focus.js';
import { icon } from '../icons.js';
import { countDown } from '../recap.js';
import { escapeHtml } from '../utils.js';

const phrases = (count) => `${count} ${count === 1 ? 'phrase' : 'phrases'}`;

/**
 * What came out of an episode. `next` is the name of the next episode, or null after the last one. With `seconds` the
 * next one starts by itself unless that is stopped. `onNext` may throw when the episode cannot be had.
 */
export function openRecapCard({ title, recap, next = null, seconds = 0, onReview, onNext, onLibrary, onClose }) {
  const { learned, missed, saved } = recap;
  const rows = [
    ['Learned', learned],
    ['Missed', missed.map((clip) => clip.hanzi)],
    ['Saved to Review', saved],
  ];
  const isEmpty = rows.every(([, words]) => words.length === 0);
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop recap-backdrop';
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-modal', 'true');
  backdrop.setAttribute('aria-labelledby', 'recap-title');
  backdrop.innerHTML = `
    <div class="paper-sheet recap-card">
      <div class="quiz-header">
        <div>
          <h2 id="recap-title" class="modal-title">Episode recap</h2>
          <span class="modal-subtitle">${escapeHtml(title)}</span>
        </div>
        <button type="button" class="icon-btn" data-close aria-label="Close the recap">${icon('x', 17)}</button>
      </div>
      ${
        isEmpty
          ? '<p class="recap-empty">You just watched this time. Turn on Quiz, or tap a subtitle word and save it, and your phrases show up here.</p>'
          : `<dl class="recap-rows">${rows
              .map(
                ([name, words]) => `
        <div>
          <dt>${name}<span class="recap-count">${phrases(words.length)}</span></dt>
          <dd lang="zh-CN">${words.map((word) => `<span>${escapeHtml(word)}</span>`).join('')}</dd>
        </div>`
              )
              .join('')}</dl>`
      }
      <div class="recap-actions">
        ${
          missed.length > 0
            ? `<button type="button" class="btn btn-secondary" data-review>${icon('repeat', 16)}<span>Review ${missed.length} missed</span></button>`
            : ''
        }
        ${
          next
            ? `<button type="button" class="btn btn-primary" data-next><span data-next-label>Next episode</span>${icon('arrow-right', 16)}</button>`
            : `<button type="button" class="btn btn-primary" data-library><span>Back to the library</span>${icon('arrow-right', 16)}</button>`
        }
      </div>
      <p class="recap-next muted-small">
        ${next ? `Next: ${escapeHtml(next)}` : ''}
        ${seconds ? '<button type="button" class="btn btn-ghost btn-sm" data-stay>Stay here</button>' : ''}
      </p>
      <p class="recap-status muted-small" role="status"></p>
    </div>`;
  const nextLabel = backdrop.querySelector('[data-next-label]');
  const stayBtn = backdrop.querySelector('[data-stay]');
  let closed = false;
  let stopCounting = () => {};

  function stay() {
    stopCounting();
    nextLabel.textContent = 'Next episode';
    stayBtn?.remove();
  }

  function close() {
    if (closed) return;
    closed = true;
    stopCounting();
    document.removeEventListener('keydown', onKey, true);
    document.body.classList.remove('modal-open');
    backdrop.remove();
    releaseFocus();
  }

  function dismiss() {
    close();
    onClose?.();
  }

  async function goNext() {
    const btn = backdrop.querySelector('[data-next]');
    const statusEl = backdrop.querySelector('.recap-status');
    stay();
    btn.disabled = true;
    statusEl.textContent = 'Getting the episode…';
    try {
      await onNext();
    } catch {
      btn.disabled = false;
      statusEl.textContent = "Couldn't get the next episode. Check your connection and try again.";
    }
  }

  function onKey(e) {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    dismiss();
  }

  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop || e.target.closest('[data-close]')) dismiss();
    else if (e.target.closest('[data-review]')) {
      close();
      onReview();
    } else if (e.target.closest('[data-next]')) goNext();
    else if (e.target.closest('[data-stay]')) stay();
    else if (e.target.closest('[data-library]')) onLibrary();
  });
  document.addEventListener('keydown', onKey, true);
  document.body.classList.add('modal-open');
  document.body.appendChild(backdrop);
  const releaseFocus = holdFocus(backdrop);
  if (seconds && next) {
    stopCounting = countDown(seconds, {
      onTick: (left) => {
        nextLabel.textContent = `Next episode in ${left}`;
      },
      onDone: goNext,
    });
  }
  return { close };
}
