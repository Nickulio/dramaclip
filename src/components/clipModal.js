import { deleteClip, preloadStrokeDataForChars, saveClip } from '../db.js';
import { holdFocus } from '../focus.js';
import { icon } from '../icons.js';
import {
  escapeHtml,
  extractHanziChars,
  formatTime,
  parseTimeInput,
} from '../utils.js';

/**
 * Open the Create / Edit Clip paper sheet.
 * Every text field is a plain <input> or <textarea> without blocking key handlers
 * so iPadOS Scribble works naturally with Apple Pencil. Hanzi uses lang="zh-CN".
 */
export function openClipModal({
  videoId,
  timestamp = 0,
  clip = null,
  onSaved,
  onDeleted,
  onClose,
}) {
  const isEdit = Boolean(clip);
  const initialType = clip?.type === 'character' ? 'character' : 'phrase';
  const initialTime = isEdit ? clip.timestamp : timestamp;

  const overlay = document.createElement('div');
  overlay.className = 'modal-backdrop';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-labelledby', 'clip-modal-title');

  overlay.innerHTML = `
    <div class="paper-sheet clip-modal-card">
      <div class="modal-header">
        <div>
          <h2 id="clip-modal-title" class="modal-title">${isEdit ? 'Edit Clip' : 'Save Clip'}</h2>
          <span class="modal-subtitle">${isEdit ? `Saved at ${escapeHtml(formatTime(initialTime))}` : `Paused at ${escapeHtml(formatTime(initialTime))}. Save this word to your notebook.`}</span>
        </div>
        <button type="button" class="icon-btn" id="clip-modal-close" aria-label="Close">
          ${icon('x', 18)}
        </button>
      </div>

      <form id="clip-form" class="clip-form" novalidate>
        <p class="modal-helper">Works smoothly with typing, dictation, or Apple Pencil Scribble.</p>
        <div class="form-row-split">
          <div class="form-field">
            <span class="field-label">Clip Type</span>
            <div class="segmented" role="radiogroup" aria-label="Clip type">
              <label class="segmented-option">
                <input type="radio" name="type" value="character" ${initialType === 'character' ? 'checked' : ''} />
                <span>Character <small>Handwriting</small></span>
              </label>
              <label class="segmented-option">
                <input type="radio" name="type" value="phrase" ${initialType === 'phrase' ? 'checked' : ''} />
                <span>Phrase <small>Meaning</small></span>
              </label>
            </div>
          </div>

          <div class="form-field form-field-time">
            <label class="field-label" for="clip-time-input">Timestamp</label>
            <input
              id="clip-time-input"
              name="timestamp"
              type="text"
              class="text-input"
              value="${escapeHtml(formatTime(initialTime))}"
              placeholder="0:00"
              inputmode="text"
            />
          </div>
        </div>

        <div class="form-row-split">
          <div class="form-field">
            <label class="field-label" for="clip-hanzi-input">Hanzi (汉字)</label>
            <input
              id="clip-hanzi-input"
              name="hanzi"
              type="text"
              lang="zh-CN"
              class="text-input input-hanzi"
              value="${escapeHtml(clip?.hanzi || '')}"
              placeholder="喜欢"
              autocomplete="off"
              autocorrect="off"
              spellcheck="false"
            />
          </div>

          <div class="form-field">
            <label class="field-label" for="clip-pinyin-input">Pinyin</label>
            <input
              id="clip-pinyin-input"
              name="pinyin"
              type="text"
              class="text-input"
              value="${escapeHtml(clip?.pinyin || '')}"
              placeholder="xǐ huan"
              autocomplete="off"
              autocorrect="off"
              autocapitalize="off"
              spellcheck="false"
            />
          </div>
        </div>

        <div class="form-field">
          <label class="field-label" for="clip-meaning-input">English Meaning</label>
          <input
            id="clip-meaning-input"
            name="meaning"
            type="text"
            class="text-input"
            value="${escapeHtml(clip?.meaning || '')}"
            placeholder="to like; to be fond of"
          />
        </div>

        <div class="form-field">
          <label class="field-label" for="clip-note-input">Note (optional)</label>
          <textarea
            id="clip-note-input"
            name="note"
            rows="2"
            class="text-input text-area"
            placeholder="How it was used, a tone reminder, or a quick memory cue"
          >${escapeHtml(clip?.note || '')}</textarea>
        </div>

        <p id="clip-form-error" class="form-error" role="alert" hidden></p>

        <div class="modal-actions">
          ${
            isEdit
              ? `<button type="button" id="clip-delete-btn" class="btn btn-danger-ghost">${icon('trash', 16)}<span>Delete</span></button>`
              : '<span></span>'
          }
          <div class="modal-actions-right">
            <button type="button" id="clip-cancel-btn" class="btn btn-ghost">Cancel</button>
            <button type="submit" id="clip-save-btn" class="btn btn-primary">
              ${isEdit ? 'Save Changes' : 'Save Clip'}
            </button>
          </div>
        </div>
      </form>
    </div>
  `;

  document.body.classList.add('modal-open');
  document.body.appendChild(overlay);
  const releaseFocus = holdFocus(overlay);

  const form = overlay.querySelector('#clip-form');
  const hanziInput = overlay.querySelector('#clip-hanzi-input');
  const pinyinInput = overlay.querySelector('#clip-pinyin-input');
  const meaningInput = overlay.querySelector('#clip-meaning-input');
  const noteInput = overlay.querySelector('#clip-note-input');
  const timeInput = overlay.querySelector('#clip-time-input');
  const errorEl = overlay.querySelector('#clip-form-error');
  const saveBtn = overlay.querySelector('#clip-save-btn');

  function onKeyDown(e) {
    // Safari reports the Escape that closes a Pinyin candidate list as 229 without isComposing
    if (e.key === 'Escape' && !e.isComposing && e.keyCode !== 229) {
      e.stopPropagation();
      closeModal();
    }
  }

  function removeModalDom() {
    document.removeEventListener('keydown', onKeyDown);
    document.body.classList.remove('modal-open');
    overlay.remove();
    releaseFocus();
  }

  function closeModal() {
    removeModalDom();
    onClose?.();
  }

  document.addEventListener('keydown', onKeyDown);
  overlay.querySelector('#clip-modal-close').addEventListener('click', closeModal);
  overlay.querySelector('#clip-cancel-btn').addEventListener('click', closeModal);
  // Only a press that starts outside closes the sheet, and never while it holds unsaved text
  const textFields = [hanziInput, pinyinInput, meaningInput, noteInput];
  let backdropPointerDown = false;
  overlay.addEventListener('pointerdown', (e) => {
    backdropPointerDown = e.target === overlay;
  });
  overlay.addEventListener('click', (e) => {
    const hasUnsavedText = textFields.some((el) => el.value !== el.defaultValue);
    if (backdropPointerDown && e.target === overlay && !hasUnsavedText) closeModal();
    backdropPointerDown = false;
  });

  const deleteBtn = overlay.querySelector('#clip-delete-btn');
  if (deleteBtn && clip) {
    deleteBtn.addEventListener('click', async () => {
      const ok = window.confirm(`Remove "${clip.hanzi || clip.meaning}" from this episode?`);
      if (!ok) return;
      await deleteClip(clip.id);
      removeModalDom();
      onDeleted?.(clip.id);
    });
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const type = form.querySelector('input[name="type"]:checked')?.value || 'phrase';
    const hanzi = hanziInput.value.trim();
    const pinyin = pinyinInput.value.trim();
    const meaning = meaningInput.value.trim();
    const note = noteInput.value.trim();
    // The box shows whole seconds: keep the exact saved moment unless it was edited
    const typedTime = timeInput.value.trim();
    const timestamp =
      !typedTime || typedTime === formatTime(initialTime) ? initialTime : parseTimeInput(typedTime);
    const movedBy = timestamp - initialTime;

    if (!hanzi) {
      errorEl.textContent = 'Add the Hanzi first so we know what to save.';
      errorEl.hidden = false;
      hanziInput.focus();
      return;
    }

    if (type === 'character' && extractHanziChars(hanzi).length === 0) {
      errorEl.textContent = 'Character clips need at least one Chinese character (汉字) for handwriting practice.';
      errorEl.hidden = false;
      hanziInput.focus();
      return;
    }

    if (!meaning && !pinyin) {
      errorEl.textContent = 'Add a quick meaning or pinyin so this note makes sense later.';
      errorEl.hidden = false;
      meaningInput.focus();
      return;
    }

    if (typedTime && !/^(\d+:){0,2}\d+(\.\d+)?$/.test(typedTime)) {
      errorEl.textContent = 'Write the time like 13:50.';
      errorEl.hidden = false;
      timeInput.focus();
      return;
    }

    errorEl.hidden = true;
    saveBtn.disabled = true;
    saveBtn.textContent = 'Saving…';

    try {
      const saved = await saveClip({
        id: clip?.id,
        videoId,
        timestamp,
        // The replay range travels with the clip
        lineStart: clip?.lineStart != null ? clip.lineStart + movedBy : null,
        lineEnd: clip?.lineEnd != null ? clip.lineEnd + movedBy : null,
        type,
        hanzi,
        pinyin,
        meaning,
        note,
      });

      if (saved.type === 'character') {
        const chars = extractHanziChars(saved.hanzi);
        if (chars.length > 0) {
          preloadStrokeDataForChars(chars).catch(() => {});
        }
      }

      removeModalDom();
      onSaved?.(saved);
    } catch (err) {
      errorEl.textContent = err?.message || 'Could not save just now. Please try again.';
      errorEl.hidden = false;
      saveBtn.disabled = false;
      saveBtn.textContent = isEdit ? 'Save Changes' : 'Save Clip';
    }
  });

  if (!isEdit && window.matchMedia('(pointer: fine)').matches) {
    hanziInput.focus();
  }

  return { close: closeModal };
}
