import { renderAppHeader } from '../components/appNav.js';
import {
  exportAllData,
  getSetting,
  getStudyStats,
  importAllData,
  listKnownWords,
  listPhraseFeedback,
  setSetting,
  unmarkWordKnown,
} from '../db.js';
import { clearPhraseFeedback } from '../feedback.js';
import { icon } from '../icons.js';
import { escapeHtml } from '../utils.js';

export function renderSettingsView(container, { onNavigate }) {
  let destroyed = false;
  let knownWords = [];
  let feedbackRows = [];

  const header = renderAppHeader('settings', { onNavigate });

  container.innerHTML = `
    <div class="page-shell">
      ${header.html}

      <main class="home-main settings-main">
        <section class="stats-strip" aria-label="Study statistics">
          <div class="stat-cell">
            <span class="stat-label">Words known</span>
            <span id="set-stat-known" class="stat-value">0</span>
          </div>
          <div class="stat-cell">
            <span class="stat-label">Cards due</span>
            <span id="set-stat-due" class="stat-value stat-value-accent">0</span>
          </div>
          <div class="stat-cell">
            <span class="stat-label">Review deck</span>
            <span id="set-stat-deck" class="stat-value">0</span>
          </div>
          <div class="stat-cell">
            <span class="stat-label">Day streak</span>
            <span id="set-stat-streak" class="stat-value">0</span>
          </div>
        </section>

        <section class="settings-section">
          <div class="section-header">
            <h2 class="section-title">Episode Preferences</h2>
            <span id="settings-saved-note" class="muted-count" aria-live="polite" hidden>Saved on this device</span>
          </div>
          <p class="muted-small" style="margin-top: 0;">
            Saved automatically on this device. Adjust the pace of your episodes whenever you like.
          </p>

          <div class="settings-rows">
            <div class="settings-row">
              <div>
                <label class="settings-label" for="setting-stop-count">Phrases chosen per episode</label>
                <p class="muted-small">How many pause moments Dramaclip picks when preparing a new episode.</p>
              </div>
              <select id="setting-stop-count" class="select-input">
                <option value="5">5 phrases</option>
                <option value="8">8 phrases</option>
                <option value="10">10 phrases</option>
                <option value="15">15 phrases</option>
                <option value="20">20 phrases</option>
              </select>
            </div>

            <div class="settings-row">
              <div>
                <label class="settings-label" for="setting-spacing">Breathing room between pauses</label>
                <p class="muted-small">Keeps quizzes comfortably spaced so you stay immersed in the story.</p>
              </div>
              <select id="setting-spacing" class="select-input">
                <option value="60">60 seconds</option>
                <option value="90">90 seconds</option>
                <option value="120">2 minutes</option>
                <option value="180">3 minutes</option>
                <option value="300">5 minutes</option>
              </select>
            </div>
          </div>
        </section>

        <section class="settings-section">
          <div class="section-header">
            <h2 class="section-title">Backup &amp; Restore</h2>
          </div>
          <p class="muted-small" style="margin-top: 0;">
            Stored locally — export anytime if you switch devices or want a spare copy of your notebook.
          </p>

          <div class="backup-actions">
            <button type="button" id="export-data-btn" class="btn btn-secondary">
              ${icon('download', 16)}
              <span>Export notebook (JSON)</span>
            </button>

            <label class="btn btn-ghost upload-file-label" for="import-data-input">
              ${icon('upload', 16)}
              <span>Import JSON backup</span>
            </label>
            <input
              id="import-data-input"
              type="file"
              accept=".json,application/json"
              class="sr-only"
            />
          </div>
          <p id="backup-status" class="muted-small backup-status" role="status" aria-live="polite" hidden></p>
        </section>

        <section class="settings-section">
          <div class="section-header">
            <h2 class="section-title">Known Words</h2>
            <span id="known-words-count" class="muted-count">0 words</span>
          </div>
          <p class="muted-small" style="margin-top: 0;">
            Words marked "I know this" are skipped in future episodes and cleared from review. Tap any word below to bring it back.
          </p>
          <div id="known-words-list" class="known-words-list"></div>
          <p id="known-words-status" class="muted-small backup-status" role="status" aria-live="polite" hidden></p>
        </section>

        <section class="settings-section">
          <div class="section-header">
            <h2 class="section-title">Phrase Feedback</h2>
            <span id="feedback-summary-count" class="muted-count">0 rated</span>
          </div>
          <p class="muted-small" style="margin-top: 0;">
            Optional thumbs up or down on Teach Cards. Unhelpful picks show up less often on this device and help tune future suggestions. Tap a phrase below to clear its rating.
          </p>
          <div id="feedback-words-list" class="known-words-list"></div>
          <p id="feedback-words-status" class="muted-small backup-status" role="status" aria-live="polite" hidden></p>
          <div class="feedback-export-row">
            <button type="button" id="export-feedback-btn" class="btn btn-ghost btn-sm" hidden>
              ${icon('download', 14)}
              <span>Export feedback JSON</span>
            </button>
          </div>
        </section>
      </main>
    </div>
  `;

  const navCtrl = header.bind(container);

  const statKnownEl = container.querySelector('#set-stat-known');
  const statDueEl = container.querySelector('#set-stat-due');
  const statDeckEl = container.querySelector('#set-stat-deck');
  const statStreakEl = container.querySelector('#set-stat-streak');
  const stopCountSelect = container.querySelector('#setting-stop-count');
  const spacingSelect = container.querySelector('#setting-spacing');
  const savedNoteEl = container.querySelector('#settings-saved-note');
  const exportBtn = container.querySelector('#export-data-btn');
  const importInput = container.querySelector('#import-data-input');
  const backupStatusEl = container.querySelector('#backup-status');
  const knownCountEl = container.querySelector('#known-words-count');
  const knownListEl = container.querySelector('#known-words-list');
  const knownStatusEl = container.querySelector('#known-words-status');
  const feedbackCountEl = container.querySelector('#feedback-summary-count');
  const feedbackListEl = container.querySelector('#feedback-words-list');
  const feedbackStatusEl = container.querySelector('#feedback-words-status');
  const exportFeedbackBtn = container.querySelector('#export-feedback-btn');

  let savedTimer = null;
  let knownStatusTimer = null;
  let feedbackStatusTimer = null;

  function flashSaved() {
    savedNoteEl.hidden = false;
    if (savedTimer) window.clearTimeout(savedTimer);
    savedTimer = window.setTimeout(() => {
      if (!destroyed) savedNoteEl.hidden = true;
    }, 2000);
  }

  function flashStatus(el, message, timerRef) {
    el.textContent = message;
    el.hidden = false;
    if (timerRef === 'known') {
      if (knownStatusTimer) window.clearTimeout(knownStatusTimer);
      knownStatusTimer = window.setTimeout(() => {
        if (!destroyed) el.hidden = true;
      }, 3500);
    } else {
      if (feedbackStatusTimer) window.clearTimeout(feedbackStatusTimer);
      feedbackStatusTimer = window.setTimeout(() => {
        if (!destroyed) el.hidden = true;
      }, 3500);
    }
  }

  function plural(count, singular, pluralWord = `${singular}s`) {
    return `${count} ${count === 1 ? singular : pluralWord}`;
  }

  function renderKnownWords() {
    knownCountEl.textContent = plural(knownWords.length, 'word');

    if (knownWords.length === 0) {
      knownListEl.innerHTML =
        `<p class="muted-small">Tap 'I know this' on any phrase to skip it in future episodes.</p>`;
      return;
    }

    knownListEl.innerHTML = knownWords
      .map(
        (row) => `
        <button
          type="button"
          class="known-word-chip"
          data-word="${escapeHtml(row.word)}"
          title="Restore ${escapeHtml(row.word)} so it can appear again"
          aria-label="Restore ${escapeHtml(row.word)}"
        >
          <span lang="zh-CN">${escapeHtml(row.word)}</span>
          ${icon('x', 13)}
        </button>
      `
      )
      .join('');
  }

  function renderFeedback() {
    const usefulCount = feedbackRows.filter((r) => r.rating === 'useful').length;
    const notUsefulCount = feedbackRows.length - usefulCount;
    feedbackCountEl.textContent =
      feedbackRows.length === 0
        ? '0 rated'
        : `${usefulCount} helpful · ${notUsefulCount} not helpful`;

    exportFeedbackBtn.hidden = feedbackRows.length === 0;

    if (feedbackRows.length === 0) {
      feedbackListEl.innerHTML =
        '<p class="muted-small">Thumbs up or down on any Teach Card helps Dramaclip pick better phrases.</p>';
      return;
    }

    feedbackListEl.innerHTML = feedbackRows
      .map(
        (row) => `
        <button
          type="button"
          class="known-word-chip feedback-word-chip ${row.rating === 'not_useful' ? 'is-down' : ''}"
          data-feedback-word="${escapeHtml(row.word)}"
          title="Clear rating for ${escapeHtml(row.word)} (${row.rating === 'useful' ? 'helpful' : 'not helpful'})"
          aria-label="Clear rating for ${escapeHtml(row.word)}"
        >
          ${icon(row.rating === 'useful' ? 'thumbs-up' : 'thumbs-down', 12)}
          <span lang="zh-CN">${escapeHtml(row.word)}</span>
          ${icon('x', 12)}
        </button>
      `
      )
      .join('');
  }

  async function refresh() {
    const [stats, countSetting, spacingSetting, known, feedback] = await Promise.all([
      getStudyStats(),
      getSetting('autoStopCount', 10),
      getSetting('minSpacingSeconds', 90),
      listKnownWords(),
      listPhraseFeedback(),
    ]);
    if (destroyed) return;

    statKnownEl.textContent = String(stats.knownCount);
    statDueEl.textContent = String(stats.dueCount);
    statDeckEl.textContent = String(stats.deckCount);
    statStreakEl.textContent = String(stats.streak);

    stopCountSelect.value = String(countSetting || 10);
    spacingSelect.value = String(spacingSetting || 90);

    knownWords = known;
    feedbackRows = feedback;
    renderKnownWords();
    renderFeedback();
    navCtrl.refreshDue();
  }

  stopCountSelect.addEventListener('change', async () => {
    await setSetting('autoStopCount', Number(stopCountSelect.value) || 10);
    flashSaved();
  });

  spacingSelect.addEventListener('change', async () => {
    await setSetting('minSpacingSeconds', Number(spacingSelect.value) || 90);
    flashSaved();
  });

  exportBtn.addEventListener('click', async () => {
    try {
      const data = await exportAllData();
      const blob = new Blob([JSON.stringify(data, null, 2)], {
        type: 'application/json',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const stamp = new Date().toISOString().slice(0, 10);
      a.href = url;
      a.download = `dramaclip-backup-${stamp}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);

      backupStatusEl.textContent = `Backup saved — ${plural(data.data.videos.length, 'episode')}, ${plural(data.data.reviewDeck.length, 'review card')}, and ${plural(data.data.knownWords.length, 'known word')}.`;
      backupStatusEl.hidden = false;
    } catch (err) {
      backupStatusEl.textContent =
        err?.message || "Couldn't save your backup just now. Please try again.";
      backupStatusEl.hidden = false;
    }
  });

  importInput.addEventListener('change', async () => {
    const file = importInput.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const counts = await importAllData(parsed);
      backupStatusEl.textContent = `Notebook restored — ${plural(counts.videos || 0, 'episode')}, ${plural(counts.reviewDeck || 0, 'review card')}, and ${plural(counts.knownWords || 0, 'known word')}.`;
      backupStatusEl.hidden = false;
      await refresh();
    } catch (err) {
      backupStatusEl.textContent =
        err?.message ||
        "Couldn't read that file. Make sure it's a JSON backup exported from Dramaclip.";
      backupStatusEl.hidden = false;
    } finally {
      importInput.value = '';
    }
  });

  knownListEl.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-word]');
    if (!btn) return;
    const word = btn.dataset.word;
    await unmarkWordKnown(word);
    await refresh();
    if (!destroyed) {
      flashStatus(
        knownStatusEl,
        `Restored "${word}" — it can appear in future episodes again.`,
        'known'
      );
    }
  });

  feedbackListEl.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-feedback-word]');
    if (!btn) return;
    const word = btn.dataset.feedbackWord;
    await clearPhraseFeedback(word, 'settings');
    await refresh();
    if (!destroyed) {
      flashStatus(feedbackStatusEl, `Cleared your rating for "${word}".`, 'feedback');
    }
  });

  exportFeedbackBtn.addEventListener('click', () => {
    const blob = new Blob(
      [
        JSON.stringify(
          {
            app: 'DramaClip',
            exportedAt: new Date().toISOString(),
            total: feedbackRows.length,
            useful: feedbackRows.filter((r) => r.rating === 'useful').length,
            notUseful: feedbackRows.filter((r) => r.rating === 'not_useful').length,
            ratings: feedbackRows,
          },
          null,
          2
        ),
      ],
      { type: 'application/json' }
    );
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `dramaclip-feedback-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    flashStatus(
      feedbackStatusEl,
      `Saved ${plural(feedbackRows.length, 'feedback note')} as JSON.`,
      'feedback'
    );
  });

  refresh();

  return {
    destroy() {
      destroyed = true;
      if (savedTimer) window.clearTimeout(savedTimer);
      if (knownStatusTimer) window.clearTimeout(knownStatusTimer);
      if (feedbackStatusTimer) window.clearTimeout(feedbackStatusTimer);
      navCtrl.destroy();
    },
  };
}
