import { renderAppHeader } from '../components/appNav.js';
import {
  exportAllData,
  getSetting,
  getStudyStats,
  importAllData,
  listKnownWords,
  setSetting,
  unmarkWordKnown,
} from '../db.js';
import { icon } from '../icons.js';
import { escapeHtml } from '../utils.js';

export function renderSettingsView(container, { onNavigate }) {
  let destroyed = false;
  let knownWords = [];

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
            <span id="settings-saved-note" class="muted-count" hidden>Saved</span>
          </div>

          <div class="settings-rows">
            <div class="settings-row">
              <div>
                <label class="settings-label" for="setting-stop-count">Words chosen per episode</label>
                <p class="muted-small">Default number of automatic pause stops picked when analyzing a video.</p>
              </div>
              <select id="setting-stop-count" class="select-input">
                <option value="5">5 words</option>
                <option value="8">8 words</option>
                <option value="10">10 words</option>
                <option value="15">15 words</option>
                <option value="20">20 words</option>
              </select>
            </div>

            <div class="settings-row">
              <div>
                <label class="settings-label" for="setting-spacing">Minimum gap between quizzes</label>
                <p class="muted-small">Keeps pauses comfortably spaced so you stay immersed in the episode.</p>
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

          <div class="backup-actions">
            <button type="button" id="export-data-btn" class="btn btn-secondary">
              ${icon('download', 16)}
              <span>Export all data (JSON)</span>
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
          <p id="backup-status" class="muted-small backup-status" hidden></p>
        </section>

        <section class="settings-section">
          <div class="section-header">
            <h2 class="section-title">Known Words</h2>
            <span id="known-words-count" class="muted-count">0 words</span>
          </div>
          <p class="muted-small" style="margin-top: 0;">
            Words marked "I know this" are skipped in future episode analysis and removed from review. Tap any word below to restore it.
          </p>
          <div id="known-words-list" class="known-words-list"></div>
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

  let savedTimer = null;
  function flashSaved() {
    savedNoteEl.hidden = false;
    if (savedTimer) window.clearTimeout(savedTimer);
    savedTimer = window.setTimeout(() => {
      if (!destroyed) savedNoteEl.hidden = true;
    }, 1500);
  }

  function renderKnownWords() {
    knownCountEl.textContent =
      knownWords.length === 1 ? '1 word' : `${knownWords.length} words`;

    if (knownWords.length === 0) {
      knownListEl.innerHTML =
        '<p class="muted-small">No words marked as known yet.</p>';
      return;
    }

    knownListEl.innerHTML = knownWords
      .map(
        (row) => `
        <button
          type="button"
          class="known-word-chip"
          data-word="${escapeHtml(row.word)}"
          title="Remove ${escapeHtml(row.word)} from known words"
        >
          <span lang="zh-CN">${escapeHtml(row.word)}</span>
          ${icon('x', 13)}
        </button>
      `
      )
      .join('');
  }

  async function refresh() {
    const [stats, countSetting, spacingSetting, known] = await Promise.all([
      getStudyStats(),
      getSetting('autoStopCount', 10),
      getSetting('minSpacingSeconds', 90),
      listKnownWords(),
    ]);
    if (destroyed) return;

    statKnownEl.textContent = String(stats.knownCount);
    statDueEl.textContent = String(stats.dueCount);
    statDeckEl.textContent = String(stats.deckCount);
    statStreakEl.textContent = String(stats.streak);

    stopCountSelect.value = String(countSetting || 10);
    spacingSelect.value = String(spacingSetting || 90);

    knownWords = known;
    renderKnownWords();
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

      backupStatusEl.textContent = `Exported ${data.data.videos.length} videos, ${data.data.reviewDeck.length} review cards, and ${data.data.knownWords.length} known words.`;
      backupStatusEl.hidden = false;
    } catch (err) {
      backupStatusEl.textContent = err?.message || 'Export failed.';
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
      backupStatusEl.textContent = `Imported ${counts.videos || 0} videos, ${counts.reviewDeck || 0} review cards, and ${counts.knownWords || 0} known words.`;
      backupStatusEl.hidden = false;
      await refresh();
    } catch (err) {
      backupStatusEl.textContent = err?.message || 'Could not import JSON backup.';
      backupStatusEl.hidden = false;
    } finally {
      importInput.value = '';
    }
  });

  knownListEl.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-word]');
    if (!btn) return;
    await unmarkWordKnown(btn.dataset.word);
    await refresh();
  });

  refresh();

  return {
    destroy() {
      destroyed = true;
      if (savedTimer) window.clearTimeout(savedTimer);
      navCtrl.destroy();
    },
  };
}
