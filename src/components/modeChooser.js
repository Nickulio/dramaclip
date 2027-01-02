import { getSetting, setSetting } from '../db.js';
import { holdFocus } from '../focus.js';
import { icon } from '../icons.js';
import { escapeHtml } from '../utils.js';

const MODES = [
  {
    id: 'reading',
    name: 'Reading',
    icon: 'book-open',
    about: 'Subtitles on. Low-stress phrase cards with pinyin and meanings.',
  },
  {
    id: 'listening',
    name: 'Listening',
    icon: 'headphones',
    about: 'Subtitles off first. Guess what happened in the scene, then replay with CC.',
  },
  {
    id: 'watching',
    name: 'Just watch',
    cta: 'Start watching',
    icon: 'play',
    about: 'Watch with subtitles. No quizzes.',
  },
];

/**
 * Asks how to watch an episode, and saves that. `onPick` gets everything ready and goes to the player. When
 * that fails, the popup stays and says so.
 */
export async function openModeChooser({ title, subtitle = '', onPick }) {
  const [studyMode, hasQuizzes, hasPicked] = await Promise.all([
    getSetting('studyMode', ''),
    getSetting('quizModeEnabled', true),
    getSetting('modePicked', false), // the first visit sets a mode too, and nobody has used that one yet
  ]);
  const lastMode = hasQuizzes === false ? 'watching' : studyMode === 'listening' ? 'listening' : 'reading';
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop mode-chooser-backdrop';
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-modal', 'true');
  backdrop.setAttribute('aria-labelledby', 'mode-chooser-title');
  backdrop.innerHTML = `
    <div class="paper-sheet mode-chooser-sheet">
      <div class="quiz-header">
        <div class="quiz-header-left">
          <h2 id="mode-chooser-title" class="flashcard-kicker">Choose how to watch</h2>
        </div>
        <button type="button" id="mode-chooser-close" class="icon-btn" aria-label="Close">
          ${icon('x', 17)}
        </button>
      </div>

      <div class="mode-chooser-ep">
        <div class="mode-chooser-ep-title">${escapeHtml(title)}</div>
        ${subtitle ? `<div class="mode-chooser-ep-sub">${escapeHtml(subtitle)}</div>` : ''}
      </div>

      <div class="mode-chooser-grid">
        ${MODES.map(
          (mode) => `
          <button type="button" class="mode-chooser-card ${mode.id === lastMode ? 'is-recommended' : ''}" data-pick-mode="${mode.id}">
            <div class="mode-chooser-card-head">
              <span class="mode-chooser-card-title">${icon(mode.icon, 18)} <span>${mode.name}</span></span>
              ${mode.id === lastMode ? `<span class="tag tag-accent">${hasPicked ? 'Last used' : 'Start here'}</span>` : ''}
            </div>
            <p class="mode-chooser-card-desc">${mode.about}</p>
            <span class="mode-chooser-card-cta">${mode.cta || `Start ${mode.name}`} ${icon('arrow-right', 15)}</span>
          </button>`
        ).join('')}
      </div>
      <p id="mode-chooser-status" class="muted-small mode-chooser-status" role="status" hidden></p>
    </div>
  `;

  let closed = false;
  const statusEl = backdrop.querySelector('#mode-chooser-status');
  const cards = [...backdrop.querySelectorAll('[data-pick-mode]')];

  function close() {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKey, true);
    document.body.classList.remove('modal-open');
    backdrop.remove();
    releaseFocus();
  }

  function onKey(e) {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation(); // one Escape closes one layer, not the drawer underneath too
    close();
  }

  function showStatus(message) {
    statusEl.textContent = message;
    statusEl.hidden = !message;
  }

  backdrop.addEventListener('click', async (e) => {
    if (e.target === backdrop || e.target.closest('#mode-chooser-close')) {
      close();
      return;
    }
    const card = e.target.closest('[data-pick-mode]');
    if (!card) return;
    cards.forEach((btn) => (btn.disabled = true));
    const slow = window.setTimeout(() => showStatus('Getting the episode…'), 400);
    try {
      const picked = card.dataset.pickMode;
      await setSetting('studyMode', picked === 'listening' ? 'listening' : 'reading');
      await setSetting('quizModeEnabled', picked !== 'watching');
      await setSetting('modePicked', true);
      if (!closed) await onPick(() => !closed);
      close();
    } catch {
      showStatus("Couldn't get this episode. Check your connection and try again.");
      cards.forEach((btn) => (btn.disabled = false));
    } finally {
      window.clearTimeout(slow);
    }
  });

  document.addEventListener('keydown', onKey, true);
  document.body.classList.add('modal-open');
  document.body.appendChild(backdrop);
  const releaseFocus = holdFocus(backdrop);
  return { close };
}
