import { getLevel, LEVELS, wordsOutside } from '../level.js';
import { describePacing } from '../pacing.js';
import { renderAppHeader } from '../components/appNav.js';
import { analyzeTranscript } from '../analyzer.js';
import {
  markTranscriptsStale,
  exportAllData,
  getKnownWordsSet,
  getPhraseFeedbackMap,
  getSetting,
  getStudyStats,
  importAllData,
  listClipsForVideo,
  listKnownWords,
  listPhraseFeedback,
  listTranscripts,
  replaceAutoClipsForVideo,
  setSetting,
  unmarkWordKnown,
} from '../db.js';
import { loadLexicalData } from '../dictionary.js';
import { clearPhraseFeedback } from '../feedback.js';
import { icon } from '../icons.js';
import { smallAi } from '../smallAi.js';
import { canHaveTutor, tutor } from '../tutor.js';
import { escapeHtml } from '../utils.js';

const GAP_OPTIONS = [
  { seconds: 45, label: '45 sec' },
  { seconds: 60, label: '60 sec' },
  { seconds: 90, label: '90 sec' },
  { seconds: 120, label: '2 min' },
  { seconds: 180, label: '3 min' },
  { seconds: 300, label: '5 min' },
];

function gapSecondsToIndex(seconds) {
  const num = Number(seconds) || 90;
  let closestIdx = 1;
  let bestDiff = Infinity;
  GAP_OPTIONS.forEach((opt, idx) => {
    const diff = Math.abs(opt.seconds - num);
    if (diff < bestDiff) {
      bestDiff = diff;
      closestIdx = idx;
    }
  });
  return closestIdx;
}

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
            <span class="stat-label">In review deck</span>
            <span id="set-stat-deck" class="stat-value">0</span>
          </div>
          <div class="stat-cell">
            <span class="stat-label">Day streak</span>
            <span id="set-stat-streak" class="stat-value">0</span>
          </div>
        </section>

        <section class="settings-section">
          <div class="section-header">
            <h2 class="section-title">Episode Pacing</h2>
            <span id="settings-saved-note" class="muted-count" role="status" aria-live="polite" hidden>Saved</span>
          </div>
          <p id="pacing-summary-line" class="muted-small editorial-intro">
            Moving a slider picks new phrases for episodes that have subtitles; ones you already answered or added stay.
          </p>

          <div class="settings-rows">
            <div class="settings-row">
              <div>
                <label class="settings-label" for="setting-level">Your level</label>
                <p class="muted-small">Quizzes skip words that are too easy or too hard for you. Everyday phrases that are on no HSK list stay.</p>
              </div>
              <select id="setting-level" class="text-input settings-select">
                ${LEVELS.map(({ level, label }) => `<option value="${level}">${label}</option>`).join('')}
              </select>
            </div>
            <div class="settings-row settings-row-slider">
              <div class="settings-slider-top">
                <div>
                  <label class="settings-label" for="setting-stop-count">Phrases per episode</label>
                  <p class="muted-small">The most quizzes an episode gets. A long gap below can mean fewer (15 works well for full episodes).</p>
                </div>
                <span id="setting-stop-count-value" class="slider-live-value">Up to 15</span>
              </div>
              <div class="editorial-range-wrap">
                <div class="editorial-range-track">
                  <div id="setting-stop-count-fill" class="editorial-range-fill"></div>
                </div>
                <input
                  id="setting-stop-count"
                  class="editorial-range"
                  type="range"
                  min="5"
                  max="30"
                  step="1"
                  value="15"
                />
                <div class="editorial-range-ticks" aria-hidden="true">
                  <span>5</span>
                  <span>10</span>
                  <span>15</span>
                  <span>20</span>
                  <span>25</span>
                  <span>30</span>
                </div>
              </div>
            </div>

            <div class="settings-row settings-row-slider">
              <div class="settings-slider-top">
                <div>
                  <label class="settings-label" for="setting-spacing">Minimum gap between quizzes</label>
                  <p class="muted-small">Keeps pauses comfortably spaced so you stay inside the story.</p>
                </div>
                <span id="setting-spacing-value" class="slider-live-value">90 sec</span>
              </div>
              <div class="editorial-range-wrap">
                <div class="editorial-range-track">
                  <div id="setting-spacing-fill" class="editorial-range-fill"></div>
                </div>
                <input
                  id="setting-spacing"
                  class="editorial-range"
                  type="range"
                  min="0"
                  max="${GAP_OPTIONS.length - 1}"
                  step="1"
                  value="1"
                />
                <div class="editorial-range-ticks" aria-hidden="true">
                  ${GAP_OPTIONS.map((opt) => `<span>${opt.label}</span>`).join('')}
                </div>
              </div>
            </div>

            <div class="settings-row">
              <div>
                <span class="settings-label">Default watch mode</span>
                <p id="setting-study-mode-desc" class="muted-small">Reading: subtitles on with low-stress phrase checks.</p>
              </div>
              <div class="cc-pos-group study-mode-group" role="group" aria-label="Default study mode">
                <button type="button" class="cc-pos-btn is-active" data-setting-study-mode="reading" aria-pressed="true">Reading</button>
                <button type="button" class="cc-pos-btn" data-setting-study-mode="listening" aria-pressed="false">Listening</button>
              </div>
            </div>

            <div class="settings-row">
              <div>
                <span class="settings-label">Listening quiz every</span>
                <p class="muted-small">How often Listening mode pauses for a quick scene comprehension check (separate from your saved Reading phrases).</p>
              </div>
              <div class="cc-pos-group settings-pos-group" role="group" aria-label="Listening quiz frequency">
                <button type="button" class="cc-pos-btn" data-setting-listen-gap="30" aria-pressed="false">30s</button>
                <button type="button" class="cc-pos-btn is-active" data-setting-listen-gap="45" aria-pressed="true">45s</button>
                <button type="button" class="cc-pos-btn" data-setting-listen-gap="60" aria-pressed="false">60s</button>
                <button type="button" class="cc-pos-btn" data-setting-listen-gap="90" aria-pressed="false">90s</button>
              </div>
            </div>

            <div class="settings-row">
              <div>
                <span class="settings-label">iPad &amp; Apple Pencil Mode</span>
                <p class="muted-small">Lets you set any phrase to Write, so its quiz asks you to draw the characters instead of translating them.</p>
              </div>
              <button
                type="button"
                id="setting-ipad-mode"
                class="settings-switch"
                role="switch"
                aria-checked="false"
              >
                <span id="setting-ipad-mode-label">OFF</span>
              </button>
            </div>

            <div class="settings-row">
              <div>
                <span class="settings-label">Overlay position</span>
                <p class="muted-small">Where the pinyin and Chinese overlays sit on the video. Center keeps them clear of YouTube&rsquo;s captions.</p>
              </div>
              <div class="cc-pos-group settings-pos-group" role="group" aria-label="Default subtitle overlay position">
                <button type="button" class="cc-pos-btn" data-setting-sub-pos="top" aria-pressed="false">Top</button>
                <button type="button" class="cc-pos-btn is-active" data-setting-sub-pos="center" aria-pressed="true">Center</button>
                <button type="button" class="cc-pos-btn" data-setting-sub-pos="low" aria-pressed="false">Low</button>
              </div>
            </div>
          </div>
        </section>

        <section class="settings-section">
          <div class="section-header">
            <h2 class="section-title">Answer Check</h2>
          </div>
          <p class="muted-small editorial-intro">
            Your answers are checked by an AI on this device. Nothing you type is sent anywhere.
          </p>
          <div class="settings-rows">
            <div class="settings-row">
              <div>
                <span class="settings-label">Checks your answers</span>
                <p class="muted-small">Comes by itself with your first quiz (90 MB, once).</p>
              </div>
              <span id="small-ai-status" class="muted-count"></span>
            </div>
            <div class="settings-row">
              <div>
                <span class="settings-label">Tutor</span>
                <p id="tutor-about" class="muted-small">Checks more sharply and comments on what you wrote. Comes by itself with your first quiz too (470 MB, once).</p>
              </div>
              <span id="tutor-status" class="muted-count"></span>
            </div>
          </div>
        </section>

        <section class="settings-section">
          <div class="section-header">
            <h2 class="section-title">Backup &amp; Restore</h2>
          </div>
          <p class="muted-small editorial-intro">
            Stored locally on this device. Export a backup anytime if you switch browsers or move between devices.
          </p>

          <div class="backup-actions">
            <button type="button" id="export-data-btn" class="btn btn-secondary">
              ${icon('download', 16)}
              <span>Export backup (JSON)</span>
            </button>

            <label class="btn btn-ghost upload-file-label" for="import-data-input">
              ${icon('upload', 16)}
              <span>Restore from JSON</span>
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
          <p class="muted-small editorial-intro">
            Phrases you already know are skipped in future episodes and cleared from review. Tap any word below if you want to study it again.
          </p>
          <p id="known-words-status" class="muted-small settings-feedback-note" role="status" aria-live="polite" hidden></p>
          <div id="known-words-list" class="known-words-list"></div>
        </section>

        <section class="settings-section">
          <div class="section-header">
            <h2 class="section-title">Phrase Feedback</h2>
            <span id="feedback-summary-count" class="muted-count">0 rated</span>
          </div>
          <p class="muted-small editorial-intro">
            Optional thumbs up or down at the bottom of Study Cards. Unhelpful picks drop lower on this device.
          </p>
          <p id="feedback-words-status" class="muted-small settings-feedback-note" role="status" aria-live="polite" hidden></p>
          <div id="feedback-words-list" class="known-words-list"></div>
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
  const pacingSummaryEl = container.querySelector('#pacing-summary-line');
  const stopCountInput = container.querySelector('#setting-stop-count');
  const stopCountValueEl = container.querySelector('#setting-stop-count-value');
  const stopCountFillEl = container.querySelector('#setting-stop-count-fill');
  const spacingInput = container.querySelector('#setting-spacing');
  const spacingValueEl = container.querySelector('#setting-spacing-value');
  const spacingFillEl = container.querySelector('#setting-spacing-fill');
  const studyModeBtns = [...container.querySelectorAll('[data-setting-study-mode]')];
  const listenGapBtns = [...container.querySelectorAll('[data-setting-listen-gap]')];
  const studyModeDescEl = container.querySelector('#setting-study-mode-desc');
  const ipadModeBtn = container.querySelector('#setting-ipad-mode');
  const ipadModeLabel = container.querySelector('#setting-ipad-mode-label');
  const subPosBtns = [...container.querySelectorAll('[data-setting-sub-pos]')];
  const savedNoteEl = container.querySelector('#settings-saved-note');
  let studyMode = 'reading';
  let listeningGapSeconds = 45;
  let ipadMode = false;
  let subtitlePosition = 'center';
  const exportBtn = container.querySelector('#export-data-btn');
  const importInput = container.querySelector('#import-data-input');
  const backupStatusEl = container.querySelector('#backup-status');
  const knownCountEl = container.querySelector('#known-words-count');
  const knownStatusEl = container.querySelector('#known-words-status');
  const knownListEl = container.querySelector('#known-words-list');
  const feedbackCountEl = container.querySelector('#feedback-summary-count');
  const feedbackStatusEl = container.querySelector('#feedback-words-status');
  const feedbackListEl = container.querySelector('#feedback-words-list');
  const exportFeedbackBtn = container.querySelector('#export-feedback-btn');

  const levelSelect = container.querySelector('#setting-level');
  getLevel().then((level) => {
    levelSelect.value = String(level);
  });
  levelSelect.addEventListener('change', async () => {
    await setSetting('hskLevel', Number(levelSelect.value));
    await markTranscriptsStale();
    if (!destroyed) flashSaved('Saved. Each episode gets new phrases when you open it');
  });

  let savedTimer = null;
  let knownStatusTimer = null;
  let feedbackStatusTimer = null;

  function updatePacingSummary() {
    if (!pacingSummaryEl) return;
    const count = Math.max(5, Math.min(30, Number(stopCountInput.value) || 15));
const gap = GAP_OPTIONS[Number(spacingInput.value)]?.seconds || 90;
    pacingSummaryEl.textContent = `${describePacing(count, gap)} Moving a slider picks new phrases for episodes that have subtitles; ones you already answered or added stay.`;
  }

  let repickSeq = 0;
  async function repickCachedEpisodesForNewPacing(targetCount, minSpacingSeconds) {
    const seq = ++repickSeq;
    flashSaved('Updating episodes…');
    try {
      const [transcripts, lexicon, knownWords, feedbackMap] = await Promise.all([
        listTranscripts(),
        loadLexicalData(),
        getKnownWordsSet(),
        getPhraseFeedbackMap(),
      ]);
      if (destroyed || seq !== repickSeq) return;

      const eligible = transcripts.filter((tr) => tr?.videoId && Array.isArray(tr.lines) && tr.lines.length >= 5);
      if (eligible.length === 0) {
        flashSaved('Saved on this device');
        return;
      }

      const outside = wordsOutside(lexicon, await getLevel());
      const seenAcross = new Set();
      let updatedCount = 0;

      for (const tr of eligible) {
        if (destroyed || seq !== repickSeq) return;
        const existingClips = await listClipsForVideo(tr.videoId);
        // Preserve already-reviewed auto stops and all manual clips
        const lockedReviewed = existingClips.filter(
          (c) => c.autoGenerated && (c.reviewCount || 0) > 0
        );
        const manualClips = existingClips.filter((c) => !c.autoGenerated);
        const excludeWords = new Set([
          ...lockedReviewed.map((c) => c.hanzi),
          ...manualClips.map((c) => c.hanzi),
        ]);

        const analyzed = analyzeTranscript({
          lines: tr.lines,
          lexicon,
          knownWords,
          seenWords: seenAcross,
          excludeWords: new Set([...excludeWords, ...outside]),
          feedbackMap,
          targetCount: Math.max(1, targetCount - lockedReviewed.length),
          minSpacingSeconds,
        });

        // Respect already-reviewed stops by keeping them alongside newly picked stops
        const freshStops = analyzed.stops.filter((s) => !excludeWords.has(s.hanzi));
        const merged = [
          ...lockedReviewed,
          ...freshStops.map(({ lineIndex, _raw, ...clean }) => clean),
        ].sort((a, b) => a.timestamp - b.timestamp);

        await replaceAutoClipsForVideo(tr.videoId, merged);
        for (const s of merged) {
          if (s?.hanzi) seenAcross.add(s.hanzi);
        }
        updatedCount += 1;
      }

      if (destroyed || seq !== repickSeq) return;
      flashSaved(
        updatedCount > 0
          ? `Saved · updated ${pluralize(updatedCount, 'episode')}`
          : 'Saved on this device'
      );
    } catch {
      if (!destroyed && seq === repickSeq) {
        flashSaved('Saved on this device');
      }
    }
  }

  function syncStopSliderUI(val) {
    const num = Math.max(5, Math.min(30, Number(val) || 15));
    stopCountInput.value = String(num);
    stopCountValueEl.textContent = `Up to ${num}`;
    const pct = ((num - 5) / 25) * 100;
    stopCountFillEl.style.width = `${pct}%`;
    updatePacingSummary();
  }

  function syncGapSliderUI(idx) {
    const safeIdx = Math.max(0, Math.min(GAP_OPTIONS.length - 1, Number(idx) || 0));
    spacingInput.value = String(safeIdx);
    spacingValueEl.textContent = GAP_OPTIONS[safeIdx].label;
    const pct = (safeIdx / (GAP_OPTIONS.length - 1)) * 100;
    spacingFillEl.style.width = `${pct}%`;
    updatePacingSummary();
  }

  function flashSaved(label = 'Saved') {
    savedNoteEl.textContent = label;
    savedNoteEl.hidden = false;
    if (savedTimer) window.clearTimeout(savedTimer);
    savedTimer = window.setTimeout(() => {
      if (!destroyed) savedNoteEl.hidden = true;
    }, 1800);
  }

  function flashKnownStatus(message) {
    knownStatusEl.textContent = message;
    knownStatusEl.hidden = false;
    if (knownStatusTimer) window.clearTimeout(knownStatusTimer);
    knownStatusTimer = window.setTimeout(() => {
      if (!destroyed) knownStatusEl.hidden = true;
    }, 2600);
  }

  function flashFeedbackStatus(message) {
    feedbackStatusEl.textContent = message;
    feedbackStatusEl.hidden = false;
    if (feedbackStatusTimer) window.clearTimeout(feedbackStatusTimer);
    feedbackStatusTimer = window.setTimeout(() => {
      if (!destroyed) feedbackStatusEl.hidden = true;
    }, 2600);
  }

  function pluralize(count, singular, plural = `${singular}s`) {
    return `${count} ${count === 1 ? singular : plural}`;
  }

  function renderKnownWords() {
    knownCountEl.textContent = pluralize(knownWords.length, 'word');

    if (knownWords.length === 0) {
      knownListEl.innerHTML =
        "<p class=\"muted-small\">Tap 'I know this' on any phrase to skip it in future episodes.</p>";
      return;
    }

    knownListEl.innerHTML = knownWords
      .map(
        (row) => `
        <button
          type="button"
          class="known-word-chip"
          data-word="${escapeHtml(row.word)}"
          aria-label="Restore ${escapeHtml(row.word)} to study again"
          title="Tap to move ${escapeHtml(row.word)} back into study"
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
        : `${usefulCount} useful · ${notUsefulCount} not useful`;

    exportFeedbackBtn.hidden = feedbackRows.length === 0;

    if (feedbackRows.length === 0) {
      feedbackListEl.innerHTML =
        '<p class="muted-small">Thumbs up or down on any Study Card helps Dramaclip pick better phrases.</p>';
      return;
    }

    feedbackListEl.innerHTML = feedbackRows
      .map(
        (row) => `
        <button
          type="button"
          class="known-word-chip feedback-word-chip ${row.rating === 'not_useful' ? 'is-down' : ''}"
          data-feedback-word="${escapeHtml(row.word)}"
          aria-label="Clear ${row.rating === 'useful' ? 'useful' : 'not useful'} rating for ${escapeHtml(row.word)}"
          title="Tap to clear rating for ${escapeHtml(row.word)}"
        >
          ${icon(row.rating === 'useful' ? 'thumbs-up' : 'thumbs-down', 12)}
          <span lang="zh-CN">${escapeHtml(row.word)}</span>
          ${icon('x', 12)}
        </button>
      `
      )
      .join('');
  }

  function syncStudyModeUI(mode) {
    studyMode = mode === 'listening' ? 'listening' : 'reading';
    studyModeBtns.forEach((btn) => {
      const active = btn.dataset.settingStudyMode === studyMode;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
    if (studyModeDescEl) {
      studyModeDescEl.textContent =
        studyMode === 'listening'
          ? 'Listening: subtitles off first, scene context check, then replay with CC.'
          : 'Reading: subtitles on with low-stress phrase checks.';
    }
  }

  function syncListenGapUI(sec) {
    const val = [30, 45, 60, 90].includes(Number(sec)) ? Number(sec) : 45;
    listeningGapSeconds = val;
    listenGapBtns.forEach((btn) => {
      const active = Number(btn.dataset.settingListenGap) === val;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
  }

  function syncIpadUI(on) {
    ipadMode = Boolean(on);
    ipadModeBtn.classList.toggle('is-on', ipadMode);
    ipadModeBtn.setAttribute('aria-checked', String(ipadMode));
    ipadModeLabel.textContent = ipadMode ? 'ON' : 'OFF';
  }

  function syncSubPosUI(pos) {
    subtitlePosition = pos === 'top' || pos === 'low' || pos === 'center' ? pos : 'center';
    subPosBtns.forEach((btn) => {
      const active = btn.dataset.settingSubPos === subtitlePosition;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
  }

  async function refresh() {
    const [stats, countSetting, spacingSetting, savedStudyMode, savedListenGap, savedIpadMode, savedSubPos, known, feedback] =
      await Promise.all([
        getStudyStats(),
        getSetting('autoStopCount', 15),
        getSetting('minSpacingSeconds', 90),
        getSetting('studyMode', 'reading'),
        getSetting('listeningGapSeconds', 45),
        getSetting('ipadMode', false),
        getSetting('subtitlePosition', 'center'),
        listKnownWords(),
        listPhraseFeedback(),
      ]);
    if (destroyed) return;

    statKnownEl.textContent = String(stats.knownCount);
    statDueEl.textContent = String(stats.dueCount);
    statDeckEl.textContent = String(stats.deckCount);
    statStreakEl.textContent = String(stats.streak);

    syncStopSliderUI(countSetting || 15);
    syncGapSliderUI(gapSecondsToIndex(spacingSetting || 90));
    syncStudyModeUI(savedStudyMode);
    syncListenGapUI(savedListenGap);
    syncIpadUI(savedIpadMode);
    syncSubPosUI(savedSubPos);

    knownWords = known;
    feedbackRows = feedback;
    renderKnownWords();
    renderFeedback();
    navCtrl.refreshDue();
  }

  stopCountInput.addEventListener('input', () => {
    syncStopSliderUI(stopCountInput.value);
  });
  stopCountInput.addEventListener('change', async () => {
    const val = Number(stopCountInput.value) || 15;
    const idx = Math.max(0, Math.min(GAP_OPTIONS.length - 1, Number(spacingInput.value) || 0));
    syncStopSliderUI(val);
    await setSetting('autoStopCount', val);
    await repickCachedEpisodesForNewPacing(val, GAP_OPTIONS[idx].seconds);
  });

  spacingInput.addEventListener('input', () => {
    syncGapSliderUI(spacingInput.value);
  });
  spacingInput.addEventListener('change', async () => {
    const val = Number(stopCountInput.value) || 15;
    const idx = Math.max(0, Math.min(GAP_OPTIONS.length - 1, Number(spacingInput.value) || 0));
    syncGapSliderUI(idx);
    await setSetting('minSpacingSeconds', GAP_OPTIONS[idx].seconds);
    await repickCachedEpisodesForNewPacing(val, GAP_OPTIONS[idx].seconds);
  });

  studyModeBtns.forEach((btn) => {
    btn.addEventListener('click', async () => {
      const next = btn.dataset.settingStudyMode === 'listening' ? 'listening' : 'reading';
      syncStudyModeUI(next);
      await setSetting('studyMode', studyMode);
      flashSaved(studyMode === 'listening' ? 'Listening Mode default' : 'Reading Mode default');
    });
  });

  listenGapBtns.forEach((btn) => {
    btn.addEventListener('click', async () => {
      const next = Number(btn.dataset.settingListenGap) || 45;
      syncListenGapUI(next);
      await setSetting('listeningGapSeconds', next);
      flashSaved(`Listening quiz every ${next}s`);
    });
  });

  const stateLabel = ({ state, progress }) =>
    ({ loading: `Downloading ${progress}%`, ready: 'Ready', failed: 'Could not be loaded' })[state] || '';
  const stopStatuses = [
    smallAi.onStatus((status) => {
      container.querySelector('#small-ai-status').textContent = stateLabel(status);
    }),
    tutor.onStatus((status) => {
      container.querySelector('#tutor-status').textContent = stateLabel(status);
    }),
  ];

  canHaveTutor().then((isPossible) => {
    if (isPossible || destroyed) return;
    container.querySelector('#tutor-about').textContent =
      'Comments on what you wrote. Only on laptops and tablets that are strong enough for it.';
  });

  ipadModeBtn.addEventListener('click', async () => {
    syncIpadUI(!ipadMode);
    await setSetting('ipadMode', ipadMode);
    flashSaved(ipadMode ? 'iPad Mode ON' : 'iPad Mode OFF');
  });

  subPosBtns.forEach((btn) => {
    btn.addEventListener('click', async () => {
      syncSubPosUI(btn.dataset.settingSubPos);
      await setSetting('subtitlePosition', subtitlePosition);
      flashSaved('Saved on this device');
    });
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
      window.setTimeout(() => URL.revokeObjectURL(url), 60000); // Safari still reads the file after click() returns

      backupStatusEl.textContent = `Backup saved: ${pluralize(data.data.videos.length, 'episode')}, ${pluralize(data.data.reviewDeck.length, 'review card')}, and ${pluralize(data.data.knownWords.length, 'known word')}.`;
      backupStatusEl.hidden = false;
    } catch (err) {
      backupStatusEl.textContent = err?.message || 'Could not create backup. Please try again.';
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
      backupStatusEl.textContent = `Restored ${pluralize(counts.videos || 0, 'episode')}, ${pluralize(counts.reviewDeck || 0, 'review card')}, and ${pluralize(counts.knownWords || 0, 'known word')}.`;
      backupStatusEl.hidden = false;
      await refresh();
    } catch {
      backupStatusEl.textContent = "That file isn't a Dramaclip backup. Choose one you exported here.";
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
    flashKnownStatus(`Restored "${word}". It can appear in future episodes again.`);
  });

  feedbackListEl.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-feedback-word]');
    if (!btn) return;
    const word = btn.dataset.feedbackWord;
    await clearPhraseFeedback(word);
    await refresh();
    flashFeedbackStatus(`Cleared rating for "${word}".`);
  });

  exportFeedbackBtn.addEventListener('click', () => {
    const blob = new Blob(
      [
        JSON.stringify(
          {
            app: 'Dramaclip',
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
    window.setTimeout(() => URL.revokeObjectURL(url), 60000);
    flashFeedbackStatus(`Exported ${pluralize(feedbackRows.length, 'rated phrase')}.`);
  });

  refresh();

  return {
    destroy() {
      destroyed = true;
      stopStatuses.forEach((stop) => stop());
      if (savedTimer) window.clearTimeout(savedTimer);
      if (knownStatusTimer) window.clearTimeout(knownStatusTimer);
      if (feedbackStatusTimer) window.clearTimeout(feedbackStatusTimer);
      navCtrl.destroy();
    },
  };
}
