import { saveVideo } from '../db.js';
import { holdFocus } from '../focus.js';
import { icon } from '../icons.js';
import { extractYouTubeId, fetchYouTubeTitle } from '../utils.js';

/**
 * Clean flat paper modal for adding a YouTube episode or clip from the header [+] button.
 * Works from any top-level tab (Library, Review, Stats & Settings).
 * Text input stays plain (no blocking key handlers) for full iPadOS Scribble compatibility.
 */
export function openAddVideoModal({ onAdded, onClose } = {}) {
  const existing = document.querySelector('.add-video-modal-backdrop');
  if (existing) {
    existing.querySelector('#modal-yt-url-input')?.focus();
    return null;
  }

  const overlay = document.createElement('div');
  overlay.className = 'modal-backdrop add-video-modal-backdrop';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-labelledby', 'add-video-modal-title');

  document.body.classList.add('modal-open');

  overlay.innerHTML = `
    <div class="paper-sheet modal-card add-video-modal-card">
      <div class="modal-header">
        <h2 id="add-video-modal-title" class="modal-title">Add New Series</h2>
        <button type="button" id="add-modal-close" class="icon-btn" aria-label="Close modal" title="Close">
          ${icon('x', 18)}
        </button>
      </div>

      <form id="modal-add-video-form" class="add-video-form" novalidate>
        <div class="form-field">
          <label class="field-label" for="modal-yt-url-input">YouTube episode link or video ID</label>
          <input
            id="modal-yt-url-input"
            name="url"
            type="text"
            class="text-input input-lg"
            placeholder="https://www.youtube.com/watch?v=..."
            autocomplete="off"
            autocorrect="off"
            autocapitalize="off"
            spellcheck="false"
            enterkeyhint="go"
          />
          <p class="modal-helper">
            Works with youtube.com/watch?v=..., youtu.be/..., or an 11-character video ID.
          </p>
          <p class="modal-helper">
            Paste a single episode link (not a playlist) and hit Add &amp; Analyze. Dramaclip grabs Chinese subtitles when available, or reads burned-in lines with Gemini.
          </p>
          <p id="modal-add-video-error" class="form-error" role="alert" hidden></p>
        </div>

        <div class="modal-actions">
          <button type="button" id="add-modal-cancel" class="btn btn-secondary">
            <span>Cancel</span>
          </button>
          <button type="submit" id="modal-add-video-btn" class="btn btn-primary">
            ${icon('plus', 17)}
            <span>Add &amp; Analyze</span>
          </button>
        </div>
      </form>
    </div>
  `;

  let isAdding = false;
  let closed = false;

  const form = overlay.querySelector('#modal-add-video-form');
  const input = overlay.querySelector('#modal-yt-url-input');
  const errorEl = overlay.querySelector('#modal-add-video-error');
  const submitBtn = overlay.querySelector('#modal-add-video-btn');
  const closeBtn = overlay.querySelector('#add-modal-close');
  const cancelBtn = overlay.querySelector('#add-modal-cancel');

  function showError(msg) {
    if (!msg) {
      errorEl.textContent = '';
      errorEl.hidden = true;
      return;
    }
    errorEl.textContent = msg;
    errorEl.hidden = false;
  }

  function closeModal() {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKeyDown);
    document.body.classList.remove('modal-open');
    overlay.remove();
    releaseFocus();
    onClose?.();
  }

  function onKeyDown(e) {
    if (e.key === 'Escape') {
      closeModal();
    }
  }

  document.addEventListener('keydown', onKeyDown);

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) closeModal();
  });
  closeBtn.addEventListener('click', closeModal);
  cancelBtn.addEventListener('click', closeModal);

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (isAdding) return;

    const raw = input.value.trim();
    const videoId = extractYouTubeId(raw);
    if (!videoId) {
      if (raw.includes('playlist?list=') || raw.includes('list=PL')) {
        showError('That looks like a playlist link. Open an individual episode from it and paste that single video URL (or 11-character ID) here.');
      } else {
        showError('Hmm, that doesn’t look like a YouTube link yet. Try a full video URL or its 11-character ID.');
      }
      input.focus();
      return;
    }

    showError('');
    isAdding = true;
    submitBtn.disabled = true;
    submitBtn.innerHTML = '<span>Adding to notebook…</span>';

    try {
      const fetchedTitle = await fetchYouTubeTitle(videoId);
      const saved = await saveVideo({
        id: videoId,
        title: fetchedTitle || `YouTube Video (${videoId})`,
        thumbnailUrl: `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`,
      });
      closeModal();
      onAdded?.(saved.id);
    } catch (err) {
      showError(err?.message || 'Couldn’t save that episode right now. Please try again in a moment.');
      isAdding = false;
      submitBtn.disabled = false;
      submitBtn.innerHTML = `${icon('plus', 17)}<span>Add &amp; Analyze</span>`;
    }
  });

  document.body.appendChild(overlay);
  const releaseFocus = holdFocus(overlay);
  if (window.matchMedia('(pointer: fine)').matches) {
    input.focus();
  }

  return { close: closeModal };
}
