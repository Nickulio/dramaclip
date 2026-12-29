import { analyzeTranscript, buildStopsFromCuratedPicks } from '../analyzer.js';
import { openQuizModal } from '../components/quizModal.js';
import {
  getAlreadySeenWordsSet,
  getKnownWordsSet,
  getPhraseFeedbackMap,
  getSetting,
  getTranscript,
  getVideo,
  markWordKnown,
  replaceAutoClipsForVideo,
  saveTranscript,
  saveVideo,
  setSetting,
} from '../db.js';
import { loadLexicalData } from '../dictionary.js';
import { icon } from '../icons.js';
import { parseSrtOrVtt } from '../subtitles.js';
import { getTheme, onThemeChange, toggleTheme } from '../theme.js';
import { escapeHtml, formatTime } from '../utils.js';

const OCR_CHUNK_SECONDS = 90; // 90s chunks allow fps: 2 sub-second precision safely within Vercel limits

function highlightWordInSentence(sentence, word) {
  if (!sentence) return '';
  if (!word) return escapeHtml(sentence);
  const idx = sentence.indexOf(word);
  if (idx === -1) return escapeHtml(sentence);
  const before = escapeHtml(sentence.slice(0, idx));
  const match = escapeHtml(sentence.slice(idx, idx + word.length));
  const after = escapeHtml(sentence.slice(idx + word.length));
  return `${before}<mark class="word-highlight">${match}</mark>${after}`;
}

function mergeOcrLines(allLines) {
  const sorted = [...allLines].sort((a, b) => a.start - b.start);
  const merged = [];
  for (const line of sorted) {
    const prev = merged[merged.length - 1];
    if (prev && prev.text === line.text && Math.abs(line.start - (prev.start + prev.dur)) <= 0.6) {
      const end = Math.max(prev.start + prev.dur, line.start + line.dur);
      prev.dur = Number(Math.min(12, end - prev.start).toFixed(2));
      continue;
    }
    if (prev && prev.start + prev.dur > line.start) {
      prev.dur = Number(Math.max(0.2, line.start - prev.start).toFixed(2));
    }
    merged.push({ ...line });
  }
  return merged;
}

export function renderAnalyzeView(container, { videoId, onBack, onStartWatching }) {
  let destroyed = false;
  let video = null;
  let videoDurationSeconds = 0;
  let transcript = null;
  let lexicon = null;
  let targetCount = 15;
  let minSpacingSeconds = 90;
  let studyMode = 'reading'; // 'reading' | 'listening'
  let spoilerFree = false;
  let ipadMode = false;
  let previewStops = [];
  let episodeStats = null;
  let transcriptError = null;
  let sessionExcludedWords = new Set();
  let activePracticeModal = null;
  let analysisRunId = 0;
  const spotlightTimers = new Set();

  // OCR run control
  let ocrAbortController = null;
  let ocrStopEarly = false;
  let ocrCollectedLines = [];

  const themeIcon = () => (getTheme() === 'dark' ? icon('sun', 18) : icon('moon', 18));
  const themeTooltip = () =>
    getTheme() === 'dark' ? 'Switch to light paper' : 'Switch to dark paper';

  container.innerHTML = `
    <div class="analyze-shell">
      <header class="app-header player-header">
        <div class="player-header-left">
          <button type="button" id="analyze-back-btn" class="btn btn-ghost btn-back" aria-label="Back to library">
            ${icon('arrow-left', 17)}
            <span>Library</span>
          </button>
          <h1 id="analyze-video-title" class="player-title">Getting your episode ready…</h1>
        </div>

        <div class="player-header-controls">
          <button type="button" id="header-start-btn" class="btn btn-primary" hidden>
            ${icon('play', 16)}
            <span>Start Watching</span>
          </button>
          <button
            type="button"
            id="theme-toggle-btn"
            class="icon-btn"
            aria-label="${themeTooltip()}"
            title="${themeTooltip()}"
          >
            ${themeIcon()}
          </button>
        </div>
      </header>

      <main class="analyze-main">
        <!-- State 1: Analyzing progress -->
        <section id="analyze-progress-view" class="analyze-panel" aria-live="polite">
          <div class="analyze-panel-head">
            <h2 class="analyze-heading">Getting your episode ready…</h2>
            <p id="analyze-subtitle-meta" class="muted-small">
              Finding Chinese subtitles and everyday phrases worth learning.
            </p>
          </div>
          <ol class="progress-steps" id="progress-steps">
            <li class="progress-step is-active" data-step="transcript">
              <span class="step-marker">1</span>
              <span class="step-text">Looking for Chinese captions</span>
            </li>
            <li class="progress-step" data-step="dictionary">
              <span class="step-marker">2</span>
              <span class="step-text">Loading dictionary &amp; spoken phrases</span>
            </li>
            <li class="progress-step" data-step="segment">
              <span class="step-marker">3</span>
              <span class="step-text">Scanning dialogue</span>
            </li>
            <li class="progress-step" data-step="select">
              <span class="step-marker">4</span>
              <span class="step-text">Picking everyday phrases natives use</span>
            </li>
          </ol>
        </section>

        <!-- State 2: No captions / Burned-in OCR + Upload SRT or VTT -->
        <section id="analyze-upload-view" class="analyze-panel" hidden>
          <div class="analyze-panel-head">
            <h2 id="upload-heading" class="analyze-heading">No YouTube Chinese captions here yet</h2>
            <p id="upload-error-message" class="upload-message"></p>
          </div>

          <div class="upload-actions">
            <button type="button" id="start-gemini-ocr-btn" class="btn btn-primary btn-lg">
              ${icon('captions', 18)}
              <span>Read burned-in subtitles (Gemini)</span>
            </button>

            <label class="btn btn-secondary btn-lg upload-file-label" for="subtitle-file-input">
              ${icon('upload', 18)}
              <span>Upload .srt or .vtt</span>
            </label>
            <input
              id="subtitle-file-input"
              type="file"
              accept=".srt,.vtt,text/plain"
              class="sr-only"
            />
            <button type="button" id="toggle-paste-btn" class="btn btn-ghost btn-lg">
              ${icon('file-text', 17)}
              <span>Paste subtitles</span>
            </button>
            <button type="button" id="skip-to-player-btn" class="btn btn-ghost btn-lg">
              <span>Watch without subtitles</span>
            </button>
          </div>

          <p class="ocr-hint muted-small">
            Gemini reads the Chinese lines right off the video in 3-minute chunks and saves them on this device, so you only have to do this once per episode.
          </p>

          <div id="paste-subtitles-box" class="paste-box" hidden>
            <label class="field-label" for="paste-subtitles-input">
              Paste .srt, .vtt, or timestamped lines (like 01:15 你不要误会)
            </label>
            <textarea
              id="paste-subtitles-input"
              rows="7"
              lang="zh-CN"
              class="text-input text-area"
              placeholder="00:12 你今天怎么样？&#10;01:45 其实我对这件事很担心。"
            ></textarea>
            <div class="paste-box-actions">
              <button type="button" id="parse-pasted-btn" class="btn btn-primary">
                <span>Find phrases in these lines</span>
              </button>
            </div>
          </div>

          <p id="upload-parse-error" class="form-error" role="alert" hidden></p>
        </section>

        <!-- State 3: Gemini Burned-in Subtitle OCR Progress -->
        <section id="analyze-ocr-view" class="analyze-panel" aria-live="polite" hidden>
          <div class="analyze-panel-head">
            <h2 class="analyze-heading">Reading on-screen Chinese subtitles…</h2>
            <p id="ocr-status-text" class="muted-small">Checking episode length…</p>
          </div>

          <div class="ocr-progress-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" id="ocr-progress-track">
            <div class="ocr-progress-fill" id="ocr-progress-fill" style="width: 0%"></div>
          </div>

          <div class="ocr-progress-meta">
            <span id="ocr-chunk-label">Starting…</span>
            <span id="ocr-lines-count">0 lines read so far</span>
          </div>

          <div id="ocr-chunk-strip" class="ocr-chunk-strip" aria-label="Episode reading progress"></div>

          <div id="ocr-live-sample" class="ocr-live-sample" hidden>
            <div class="ocr-sample-label">Just read from the screen</div>
            <ul id="ocr-sample-list" class="ocr-sample-list" lang="zh-CN"></ul>
          </div>

          <p id="ocr-error-note" class="form-error" role="alert" hidden></p>

          <div class="ocr-actions">
            <button type="button" id="ocr-cancel-btn" class="btn btn-ghost">
              <span>Cancel</span>
            </button>
            <div class="ocr-actions-right">
              <button type="button" id="ocr-retry-btn" class="btn btn-secondary" hidden>
                ${icon('refresh-cw', 15)}
                <span>Retry</span>
              </button>
              <button type="button" id="ocr-use-so-far-btn" class="btn btn-primary" hidden>
                <span>Stop &amp; use lines so far</span>
              </button>
            </div>
          </div>
        </section>

        <!-- State 4: Preview List of Chosen Words -->
        <section id="analyze-preview-view" class="preview-section" hidden>
          <div class="preview-summary-bar">
            <div class="preview-summary-left">
              <h2 class="preview-title" id="preview-title">Phrases picked for this episode</h2>
              <div class="preview-meta" id="preview-meta"></div>
            </div>

            <div class="preview-summary-controls">
              <div class="stop-count-control">
                <label class="field-label" for="stop-count-select">Stops</label>
                <select id="stop-count-select" class="select-input">
                  <option value="8">8</option>
                  <option value="12">12</option>
                  <option value="15" selected>15</option>
                  <option value="20">20</option>
                  <option value="25">25</option>
                  <option value="30">30</option>
                </select>
              </div>
              <button
                type="button"
                id="preview-ipad-toggle"
                class="btn btn-ghost btn-sm ipad-mode-toggle"
                aria-pressed="false"
                title="Toggle iPad Apple Pencil character writing practice"
              >
                ${icon('pen-tool', 15)}
                <span id="preview-ipad-label">iPad Mode: OFF</span>
              </button>
              <button type="button" id="repick-btn" class="btn btn-secondary btn-sm" title="Pick a fresh set of phrases from this episode">
                ${icon('refresh-cw', 15)}
                <span>Re-pick fresh</span>
              </button>
              <button type="button" id="preview-ocr-btn" class="btn btn-ghost btn-sm" title="Read burned-in Chinese subtitles directly from video with Gemini">
                ${icon('captions', 15)}
                <span>Read burned-in subs</span>
              </button>
              <button type="button" id="replace-subs-btn" class="btn btn-ghost btn-sm">
                ${icon('upload', 15)}
                <span>Upload .srt/.vtt</span>
              </button>
            </div>
          </div>

          <div id="study-mode-strip" class="study-mode-strip" role="region" aria-label="Choose how to study this episode">
            <div class="study-mode-strip-left">
              <span class="coverage-label">Analyze mode</span>
              <p id="study-mode-desc" class="muted-small">
                Subtitles on. Low-stress reading, ruby pinyin, and phrase stops.
              </p>
            </div>
            <div class="study-mode-strip-actions">
              <button
                type="button"
                id="spoiler-free-toggle"
                class="btn btn-ghost btn-sm"
                aria-pressed="false"
                title="Hide text previews until you start listening"
                hidden
              >
                ${icon('eye', 14)}
                <span id="spoiler-free-label">Hide spoilers</span>
              </button>
              <div class="cc-pos-group study-mode-group" role="group" aria-label="Study mode">
                <button type="button" class="cc-pos-btn is-active" data-study-mode-btn="reading" aria-pressed="true">
                  ${icon('book-open', 14)}
                  <span>Reading</span>
                </button>
                <button type="button" class="cc-pos-btn" data-study-mode-btn="listening" aria-pressed="false">
                  ${icon('headphones', 14)}
                  <span>Listening</span>
                </button>
              </div>
            </div>
          </div>

          <div id="coverage-timeline" class="coverage-timeline" aria-label="Episode phrase timeline" hidden>
            <div class="coverage-head">
              <span class="coverage-label">Episode Coverage</span>
              <span id="coverage-span-label" class="slider-index">0:00 to 0:00</span>
            </div>
            <div id="coverage-track" class="coverage-track"></div>
          </div>

          <div id="preview-list" class="preview-list"></div>

          <div class="preview-footer-actions">
            <button type="button" id="footer-skip-all-btn" class="btn btn-ghost">
              <span>Watch without stops</span>
            </button>
            <button type="button" id="footer-start-btn" class="btn btn-primary btn-lg">
              ${icon('play', 17)}
              <span id="footer-start-label">Start Watching</span>
            </button>
          </div>
        </section>
      </main>
    </div>
  `;

  const backBtn = container.querySelector('#analyze-back-btn');
  const titleEl = container.querySelector('#analyze-video-title');
  const headerStartBtn = container.querySelector('#header-start-btn');
  const themeBtn = container.querySelector('#theme-toggle-btn');

  const progressView = container.querySelector('#analyze-progress-view');
  const subtitleMetaEl = container.querySelector('#analyze-subtitle-meta');
  const progressStepsEl = container.querySelector('#progress-steps');

  const uploadView = container.querySelector('#analyze-upload-view');
  const uploadHeadingEl = container.querySelector('#upload-heading');
  const uploadErrorMessageEl = container.querySelector('#upload-error-message');
  const startGeminiOcrBtn = container.querySelector('#start-gemini-ocr-btn');
  const fileInput = container.querySelector('#subtitle-file-input');
  const togglePasteBtn = container.querySelector('#toggle-paste-btn');
  const pasteBox = container.querySelector('#paste-subtitles-box');
  const pasteInput = container.querySelector('#paste-subtitles-input');
  const parsePastedBtn = container.querySelector('#parse-pasted-btn');
  const uploadParseErrorEl = container.querySelector('#upload-parse-error');
  const skipToPlayerBtn = container.querySelector('#skip-to-player-btn');

  const ocrView = container.querySelector('#analyze-ocr-view');
  const ocrStatusText = container.querySelector('#ocr-status-text');
  const ocrProgressTrack = container.querySelector('#ocr-progress-track');
  const ocrProgressFill = container.querySelector('#ocr-progress-fill');
  const ocrChunkLabel = container.querySelector('#ocr-chunk-label');
  const ocrLinesCount = container.querySelector('#ocr-lines-count');
  const ocrChunkStrip = container.querySelector('#ocr-chunk-strip');
  const ocrLiveSample = container.querySelector('#ocr-live-sample');
  const ocrSampleList = container.querySelector('#ocr-sample-list');
  const coverageTimeline = container.querySelector('#coverage-timeline');
  const coverageSpanLabel = container.querySelector('#coverage-span-label');
  const coverageTrack = container.querySelector('#coverage-track');
  const ocrErrorNote = container.querySelector('#ocr-error-note');
  const ocrCancelBtn = container.querySelector('#ocr-cancel-btn');
  const ocrRetryBtn = container.querySelector('#ocr-retry-btn');
  const ocrUseSoFarBtn = container.querySelector('#ocr-use-so-far-btn');

  const previewView = container.querySelector('#analyze-preview-view');
  const previewTitleEl = container.querySelector('#preview-title');
  const previewMetaEl = container.querySelector('#preview-meta');
  const stopCountSelect = container.querySelector('#stop-count-select');
  const repickBtn = container.querySelector('#repick-btn');
  const ipadToggleBtn = container.querySelector('#preview-ipad-toggle');
  const ipadToggleLabel = container.querySelector('#preview-ipad-label');
  const studyModeBtns = [...container.querySelectorAll('[data-study-mode-btn]')];
  const studyModeDescEl = container.querySelector('#study-mode-desc');
  const spoilerFreeToggleBtn = container.querySelector('#spoiler-free-toggle');
  const spoilerFreeLabelEl = container.querySelector('#spoiler-free-label');
  const previewOcrBtn = container.querySelector('#preview-ocr-btn');
  const replaceSubsBtn = container.querySelector('#replace-subs-btn');
  const previewListEl = container.querySelector('#preview-list');
  const footerSkipAllBtn = container.querySelector('#footer-skip-all-btn');
  const footerStartBtn = container.querySelector('#footer-start-btn');
  const footerStartLabel = container.querySelector('#footer-start-label');

  function syncThemeButton() {
    const tip = themeTooltip();
    themeBtn.innerHTML = themeIcon();
    themeBtn.setAttribute('aria-label', tip);
    themeBtn.setAttribute('title', tip);
  }

  const unsubTheme = onThemeChange(syncThemeButton);
  syncThemeButton();

  themeBtn.addEventListener('click', () => {
    toggleTheme();
  });

  backBtn.addEventListener('click', () => {
    cancelOcr();
    onBack?.();
  });

  function closePracticeModal() {
    if (activePracticeModal) {
      activePracticeModal.close?.();
      activePracticeModal = null;
    }
  }

  function cancelOcr() {
    ocrStopEarly = true;
    if (ocrAbortController) {
      try {
        ocrAbortController.abort();
      } catch {
        // Ignore
      }
      ocrAbortController = null;
    }
  }

  function showOnly(viewName) {
    progressView.hidden = viewName !== 'progress';
    uploadView.hidden = viewName !== 'upload';
    ocrView.hidden = viewName !== 'ocr';
    previewView.hidden = viewName !== 'preview';
    headerStartBtn.hidden = viewName !== 'preview';
  }

  function setStepState(stepKey, state, customText = null) {
    const li = progressStepsEl.querySelector(`[data-step="${stepKey}"]`);
    if (!li) return;
    li.classList.remove('is-active', 'is-done');
    if (state === 'active') li.classList.add('is-active');
    if (state === 'done') {
      li.classList.add('is-done');
      li.querySelector('.step-marker').innerHTML = icon('check', 14);
    }
    if (customText) {
      li.querySelector('.step-text').textContent = customText;
    }
  }

  function resetProgressUI() {
    const labels = [
      ['transcript', '1', 'Looking for Chinese captions'],
      ['dictionary', '2', 'Loading dictionary & spoken phrases'],
      ['segment', '3', 'Scanning dialogue'],
      ['select', '4', 'Picking everyday phrases natives use'],
    ];
    for (const [key, num, text] of labels) {
      const li = progressStepsEl.querySelector(`[data-step="${key}"]`);
      if (!li) continue;
      li.classList.remove('is-active', 'is-done');
      li.querySelector('.step-marker').textContent = num;
      li.querySelector('.step-text').textContent = text;
    }
  }

  function showUploadFallback(message, heading = 'No YouTube Chinese captions here yet') {
    uploadHeadingEl.textContent = heading;
    uploadErrorMessageEl.textContent =
      message ||
      "That's totally common for cdramas. Most have subtitles burned right into the video. Let Gemini read them from the screen, upload an .srt/.vtt file, or paste lines below.";
    uploadParseErrorEl.hidden = true;
    showOnly('upload');
  }

  function updateOcrProgressUI(pct, chunkMsg, statusMsg) {
    const clamped = Math.max(0, Math.min(100, Math.round(pct)));
    ocrProgressFill.style.width = `${clamped}%`;
    ocrProgressTrack.setAttribute('aria-valuenow', String(clamped));
    if (chunkMsg) ocrChunkLabel.textContent = chunkMsg;
    if (statusMsg) ocrStatusText.textContent = statusMsg;
    ocrLinesCount.textContent =
      ocrCollectedLines.length === 1
        ? '1 line read so far'
        : `${ocrCollectedLines.length} lines read so far`;

    if (ocrCollectedLines.length > 0) {
      ocrUseSoFarBtn.hidden = false;
      ocrLiveSample.hidden = false;
      const recent = [...ocrCollectedLines]
        .sort((a, b) => a.start - b.start)
        .slice(-5)
        .reverse();
      ocrSampleList.innerHTML = recent
        .map(
          (l) => `
          <li class="ocr-sample-item">
            <span class="slider-index">${escapeHtml(formatTime(l.start))}</span>
            <span>${escapeHtml(l.text)}</span>
          </li>
        `
        )
        .join('');
    }
  }

  async function sleepWithAbort(ms, signal) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(new DOMException('Aborted', 'AbortError'));
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      const onAbort = () => {
        clearTimeout(timer);
        reject(new DOMException('Aborted', 'AbortError'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  async function startGeminiBurnedInOcr() {
    closePracticeModal();
    cancelOcr();
    const myController = new AbortController();
    ocrAbortController = myController;
    const { signal } = myController;
    ocrStopEarly = false;
    ocrCollectedLines = [];

    ocrErrorNote.hidden = true;
    ocrErrorNote.textContent = '';
    ocrRetryBtn.hidden = true;
    ocrUseSoFarBtn.hidden = true;
    ocrUseSoFarBtn.disabled = false;
    ocrLiveSample.hidden = true;
    ocrSampleList.innerHTML = '';
    if (ocrChunkStrip) ocrChunkStrip.innerHTML = '';

    showOnly('ocr');
    updateOcrProgressUI(2, 'Checking episode length…', 'Measuring this episode so we can read every scene from start to finish…');

    try {
      // Determine video duration if not already known
      if (!videoDurationSeconds || videoDurationSeconds <= 0) {
        const metaResp = await fetch('/api/ocr-subs', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal,
          body: JSON.stringify({ videoId, mode: 'meta' }),
        });
        if (metaResp.ok) {
          const meta = await metaResp.json();
          if (meta?.durationSeconds > 0) {
            videoDurationSeconds = meta.durationSeconds;
          }
          if (
            meta?.title &&
            (!video?.title || /^YouTube Video \(/.test(video.title))
          ) {
            video = await saveVideo({ ...video, title: meta.title });
            if (!destroyed) titleEl.textContent = video.title;
          }
        }
      }

      if (destroyed || signal.aborted) return;

      if ((!videoDurationSeconds || videoDurationSeconds <= 0) && video?.duration > 0) {
        videoDurationSeconds = video.duration;
      }
      const durationWasKnown = videoDurationSeconds > 0;
      const totalSeconds = durationWasKnown
        ? Math.min(5400, videoDurationSeconds)
        : 2700;
      const chunks = [];
      for (let s = 0; s < totalSeconds; s += OCR_CHUNK_SECONDS) {
        chunks.push({
          idx: chunks.length,
          start: s,
          end: Math.min(totalSeconds, s + OCR_CHUNK_SECONDS),
          state: 'pending',
        });
      }

      function renderChunkStrip() {
        if (!ocrChunkStrip) return;
        ocrChunkStrip.innerHTML = chunks
          .map(
            (ch) =>
              `<span class="ocr-chunk-cell is-${ch.state}" title="${escapeHtml(formatTime(ch.start))}–${escapeHtml(formatTime(ch.end))}"></span>`
          )
          .join('');
      }

      function updateLiveSample(newLines) {
        if (!newLines?.length) return;
        const recent = [...ocrCollectedLines]
          .sort((a, b) => a.start - b.start)
          .slice(-5)
          .reverse();
        ocrSampleList.innerHTML = recent
          .map(
            (l) =>
              `<li class="ocr-sample-item"><span class="slider-index">${escapeHtml(formatTime(l.start))}</span> <span>${escapeHtml(l.text)}</span></li>`
          )
          .join('');
        ocrLiveSample.hidden = false;
      }

      renderChunkStrip();

      let completedCount = 0;
      let cursor = 0;
      let firstError = null;
      const CONCURRENCY = 2;

      async function readChunk(chunk) {
        chunk.state = 'active';
        renderChunkStrip();
        const rangeLabel = `${formatTime(chunk.start)} – ${formatTime(chunk.end)}`;

        let attempts = 0;
        while (attempts < 3) {
          attempts += 1;
          const resp = await fetch('/api/ocr-subs', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal,
            body: JSON.stringify({
              videoId,
              startSeconds: chunk.start,
              endSeconds: chunk.end,
              fps: 2,
            }),
          });
          const data = await resp.json().catch(() => ({}));
          if (resp.ok) {
            return Array.isArray(data?.lines) ? data.lines : [];
          }
          if ((resp.status === 429 || resp.status === 503 || resp.status === 502) && attempts < 3) {
            updateOcrProgressUI(
              Math.max(5, (completedCount / chunks.length) * 100),
              `Part ${chunk.idx + 1} of ${chunks.length} (${rangeLabel})`,
              `Gemini is briefly busy. Retrying ${rangeLabel} in ${attempts * 5}s…`
            );
            await sleepWithAbort(attempts * 5000, signal);
            continue;
          }
          throw new Error(
            data?.detail ||
              data?.error ||
              `Gemini request failed on ${rangeLabel} (HTTP ${resp.status}).`
          );
        }
        return [];
      }

      async function worker() {
        while (cursor < chunks.length && !destroyed && !signal.aborted && !ocrStopEarly) {
          const chunk = chunks[cursor++];
          const rangeLabel = `${formatTime(chunk.start)} – ${formatTime(chunk.end)}`;
          updateOcrProgressUI(
            Math.max(5, (completedCount / chunks.length) * 100),
            `Reading ${completedCount + 1} of ${chunks.length} (${rangeLabel})`,
            `Scanning on-screen Chinese dialogue across the entire episode (2 parts at once)…`
          );
          try {
            const foundLines = await readChunk(chunk);
            if (destroyed || signal.aborted || ocrStopEarly) return;
            chunk.state = foundLines.length > 0 ? 'done' : 'empty';
            if (foundLines.length > 0) {
              ocrCollectedLines.push(...foundLines);
              updateLiveSample(foundLines);
              ocrUseSoFarBtn.hidden = false;
              const partialMerged = mergeOcrLines(ocrCollectedLines);
              saveTranscript({
                videoId,
                lines: partialMerged,
                languageCode: 'zh-Hans',
                trackName: 'Burned-in subtitles (Gemini)',
                isAutoGenerated: false,
                source: 'gemini-ocr',
              }).catch(() => {});
            }
          } catch (err) {
            if (destroyed || signal.aborted || ocrStopEarly || err?.name === 'AbortError') {
              return;
            }
            chunk.state = 'error';
            if (!firstError) firstError = err;
          }
          if (destroyed || signal.aborted || ocrStopEarly) return;
          completedCount += 1;
          renderChunkStrip();
          const donePct = (completedCount / chunks.length) * 100;
          updateOcrProgressUI(
            donePct,
            `Finished ${completedCount} of ${chunks.length} parts`,
            completedCount < chunks.length
              ? `${ocrCollectedLines.length} lines read. Continuing through the full episode…`
              : `Finished reading the entire episode!`
          );
          if (completedCount < chunks.length && !ocrStopEarly) {
            try {
              await sleepWithAbort(400, signal);
            } catch (err) {
              if (err?.name === 'AbortError' || signal.aborted) return;
              throw err;
            }
          }
        }
      }

      await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));

      if (destroyed || signal.aborted || ocrStopEarly) return;

      const merged = mergeOcrLines(ocrCollectedLines);
      if (merged.length === 0) {
        if (firstError) throw firstError;
        ocrErrorNote.textContent =
          "We didn't spot any on-screen Chinese subtitles in those parts. You can tap Retry, upload an .srt/.vtt file or paste lines instead, or watch without automatic pauses.";
        ocrErrorNote.hidden = false;
        ocrRetryBtn.hidden = false;
        return;
      }

      if (firstError) {
        ocrErrorNote.textContent = `Some parts hit a temporary hiccup (${firstError.message}), so we saved the ${merged.length} lines we read and are analyzing them now.`;
        ocrErrorNote.hidden = false;
      }

      const savedTr = await saveTranscript({
        videoId,
        lines: merged,
        languageCode: 'zh-Hans',
        trackName: 'Burned-in subtitles (Gemini)',
        isAutoGenerated: false,
        source: 'gemini-ocr',
      });
      if (destroyed) return;

      resetProgressUI();
      await runAnalysisOnTranscript(savedTr);
    } catch (err) {
      if (destroyed || err?.name === 'AbortError') return;

      if (ocrCollectedLines.length > 0) {
        ocrErrorNote.textContent = `${err?.message || 'Stopped early.'} You can tap Retry, or tap "Stop & use lines so far" to build stops from the ${ocrCollectedLines.length} lines already read.`;
        ocrErrorNote.hidden = false;
        ocrRetryBtn.hidden = false;
        ocrUseSoFarBtn.hidden = false;
      } else {
        ocrErrorNote.textContent =
          `${err?.message || "Couldn't read the on-screen subtitles this time."} You can tap Retry, or cancel to upload an .srt/.vtt file instead.`;
        ocrErrorNote.hidden = false;
        ocrRetryBtn.hidden = false;
      }
    } finally {
      if (ocrAbortController === myController) {
        ocrAbortController = null;
      }
    }
  }

  function renderPreviewList() {
    const count = previewStops.length;
    previewTitleEl.textContent =
      count === 1
        ? '1 phrase picked for this episode'
        : `${count} phrases picked for this episode`;

    const sourceLabel =
      transcript?.source === 'gemini-ocr'
        ? 'On-screen subtitles (Gemini)'
        : transcript?.source === 'upload'
          ? 'Uploaded subtitles'
          : transcript?.source === 'paste'
            ? 'Pasted subtitles'
            : transcript?.isAutoGenerated
              ? `YouTube auto-captions (${transcript.languageCode || 'zh'})`
              : `YouTube captions (${transcript?.languageCode || 'zh'})`;

    const parts = [
      sourceLabel,
      `${episodeStats?.totalLines || 0} lines`,
    ];
    if (episodeStats?.durationSeconds > 0) {
      parts.push(formatTime(episodeStats.durationSeconds));
    }
    if (episodeStats && episodeStats.totalUniqueWords > 0) {
      parts.push(`${episodeStats.knownPercent}% words known`);
    }
    parts.push(`at least ${minSpacingSeconds}s apart`);
    if (ipadMode && count > 0) {
      const writeCount = previewStops.filter((s) => s.type === 'character').length;
      const translateCount = count - writeCount;
      parts.push(`iPad Mode: ${writeCount} write · ${translateCount} translate`);
    }

    previewMetaEl.textContent = parts.join(' · ');

    if (ipadToggleBtn && ipadToggleLabel) {
      ipadToggleBtn.classList.toggle('is-active', ipadMode);
      ipadToggleBtn.setAttribute('aria-pressed', String(ipadMode));
      ipadToggleLabel.textContent = ipadMode ? 'iPad Mode: ON' : 'iPad Mode: OFF';
    }

    syncStudyModeUI();

    const startVerb = studyMode === 'listening' ? 'Start Listening' : 'Start Watching';
    footerStartLabel.textContent =
      count > 0 ? `${startVerb} (${count} ${count === 1 ? 'stop' : 'stops'})` : startVerb;
    const headerStartSpan = headerStartBtn.querySelector('span');
    if (headerStartSpan) headerStartSpan.textContent = startVerb;

    if (count === 0) {
      if (coverageTimeline) coverageTimeline.hidden = true;
      previewListEl.innerHTML = `
        <div class="clips-empty">
          <p>No phrases left in this preview.</p>
          <p class="muted-small">Tap <strong>Re-pick fresh</strong> for a new set of phrases, or start watching without automatic pauses.</p>
        </div>
      `;
      return;
    }

    const redact = studyMode === 'listening' && spoilerFree;

    // Render interactive Episode Coverage timeline
    const totalDur = Math.max(
      episodeStats?.durationSeconds || 0,
      previewStops[previewStops.length - 1]?.timestamp || 0,
      60
    );
    if (coverageTimeline && coverageTrack && coverageSpanLabel) {
      coverageTimeline.hidden = false;
      coverageSpanLabel.textContent = `0:00 to ${formatTime(totalDur)}`;
      coverageTrack.innerHTML = previewStops
        .map((stop, idx) => {
          const pct = Math.min(98, Math.max(2, (stop.timestamp / totalDur) * 100));
          const pinTitle = redact
            ? `#${idx + 1} Hidden stop (${escapeHtml(formatTime(stop.timestamp))})`
            : `#${idx + 1} ${escapeHtml(stop.hanzi)} (${escapeHtml(formatTime(stop.timestamp))})`;
          const pinAria = redact
            ? `Jump to stop ${idx + 1} at ${escapeHtml(formatTime(stop.timestamp))}`
            : `Jump to phrase ${idx + 1}: ${escapeHtml(stop.hanzi)} at ${escapeHtml(formatTime(stop.timestamp))}`;
          return `
            <button
              type="button"
              class="coverage-pin"
              style="left: ${pct.toFixed(1)}%"
              data-jump-card="${idx}"
              title="${pinTitle}"
              aria-label="${pinAria}"
            >
              <span>${idx + 1}</span>
            </button>
          `;
        })
        .join('');
    }

    previewListEl.innerHTML = previewStops
      .map((stop, idx) => {
        const tags = [];
        if (stop.phraseLabel) {
          tags.push(`<span class="tag tag-accent">${escapeHtml(stop.phraseLabel)}</span>`);
        } else if (stop.isConversational || stop.isCurated) {
          tags.push('<span class="tag tag-accent">Spoken</span>');
        } else if (stop.isChengyu) {
          tags.push('<span class="tag tag-accent">Chengyu</span>');
        }
        if (stop.hskLevel) {
          tags.push(`<span class="tag">HSK ${stop.hskLevel}</span>`);
        }
        if (stop.episodeCount > 1) {
          tags.push(`<span class="tag">${stop.episodeCount}× in episode</span>`);
        }
        if (stop.freqRank && stop.freqRank <= 3000) {
          tags.push('<span class="tag">High freq</span>');
        }

        const rowClass = redact ? 'preview-row spoiler-hidden' : 'preview-row';
        const modeGroupLabel = redact ? `Study mode for stop ${idx + 1}` : `Study mode for ${escapeHtml(stop.hanzi)}`;
        const practiceTitle = redact
          ? `Practice writing stop ${idx + 1} with Apple Pencil`
          : `Practice writing ${escapeHtml(stop.hanzi)} right now with Apple Pencil`;
        const removeAria = redact
          ? `Remove stop ${idx + 1} from this episode`
          : `Remove ${escapeHtml(stop.hanzi)} from this episode`;

        return `
          <article class="${rowClass}" data-stop-index="${idx}" data-word="${redact ? '' : escapeHtml(stop.hanzi)}">
            <div class="preview-row-time">
              <span class="clip-timestamp">${escapeHtml(formatTime(stop.timestamp))}</span>
              <span class="preview-stop-num">#${idx + 1}</span>
            </div>

            <div class="preview-row-main">
              <div class="preview-word-header">
                <div class="hanzi-stack">
                  ${
                    redact
                      ? `<span class="stack-pinyin spoiler-mask">Hidden</span>
                         <span class="stack-hanzi spoiler-mask">Hidden for listening</span>`
                      : `<span class="stack-pinyin">${escapeHtml(stop.pinyin)}</span>
                         <span class="stack-hanzi" lang="zh-CN">${escapeHtml(stop.hanzi)}</span>`
                  }
                </div>
                <div class="preview-meaning-col">
                  ${
                    redact
                      ? `<div class="preview-meaning spoiler-mask">Hidden until you listen</div>`
                      : `<div class="preview-meaning">${escapeHtml(stop.meaning)}</div>`
                  }
                  <div class="preview-tags">${tags.join('')}</div>
                </div>
              </div>

              ${
                stop.note
                  ? redact
                    ? `<div class="tip-callout spoiler-mask"><span class="tip-callout-label">How natives use it</span>Hidden for listening</div>`
                    : `<div class="tip-callout"><span class="tip-callout-label">How natives use it</span>${escapeHtml(stop.note)}</div>`
                  : ''
              }

              <div class="preview-sentence" ${redact ? '' : 'lang="zh-CN"'}>
                <span class="preview-sentence-time">${escapeHtml(formatTime(stop.lineStart))}</span>
                ${
                  redact
                    ? `<span class="spoiler-mask">Hidden for listening</span>`
                    : `<span>${highlightWordInSentence(stop.sentence, stop.hanzi)}</span>`
                }
              </div>
            </div>

            <div class="preview-row-actions">
              ${
                ipadMode
                  ? `<div class="stop-mode-switch" role="group" aria-label="${modeGroupLabel}">
                      <button
                        type="button"
                        class="stop-mode-btn ${stop.type !== 'character' ? 'is-active' : ''}"
                        data-action="set-mode"
                        data-mode="phrase"
                        data-index="${idx}"
                        aria-pressed="${stop.type !== 'character' ? 'true' : 'false'}"
                        title="Recognize & translate when paused"
                      >Translate</button>
                      <button
                        type="button"
                        class="stop-mode-btn ${stop.type === 'character' ? 'is-active' : ''}"
                        data-action="set-mode"
                        data-mode="character"
                        data-index="${idx}"
                        aria-pressed="${stop.type === 'character' ? 'true' : 'false'}"
                        title="Practice writing with Apple Pencil when paused"
                      >Write</button>
                    </div>
                    <button
                      type="button"
                      class="btn btn-secondary btn-sm"
                      data-action="practice-write"
                      data-index="${idx}"
                      title="${practiceTitle}"
                    >
                      ${icon('pen-tool', 14)}
                      <span>Practice</span>
                    </button>`
                  : ''
              }
              <button
                type="button"
                class="btn btn-ghost btn-sm"
                data-action="mark-known"
                data-index="${idx}"
                title="Mark as known, never quiz again"
              >
                ${icon('check', 15)}
                <span>I know this</span>
              </button>
              <button
                type="button"
                class="icon-btn icon-btn-danger"
                data-action="remove"
                data-index="${idx}"
                aria-label="${removeAria}"
                title="Remove from this episode"
              >
                ${icon('x', 16)}
              </button>
            </div>
          </article>
        `;
      })
      .join('');
  }

  async function runAnalysisOnTranscript(tr) {
    const myRun = ++analysisRunId;
    transcript = tr;
    showOnly('progress');
    setStepState('transcript', 'done', `Found Chinese captions (${tr.lines.length} lines)`);
    setStepState('dictionary', 'active');

    try {
      lexicon = await loadLexicalData(({ message }) => {
        if (destroyed || myRun !== analysisRunId) return;
        setStepState('dictionary', 'active', message);
      });
      if (destroyed || myRun !== analysisRunId) return;
      setStepState('dictionary', 'done', 'Dictionary & spoken phrases ready');

      setStepState('segment', 'active', `Scanning ${tr.lines.length} lines of dialogue…`);
      const [knownWords, seenWords, feedbackMap] = await Promise.all([
        getKnownWordsSet(),
        getAlreadySeenWordsSet(videoId),
        getPhraseFeedbackMap(),
      ]);
      if (destroyed || myRun !== analysisRunId) return;

      await new Promise((r) => setTimeout(r, 40));
      if (destroyed || myRun !== analysisRunId) return;

      setStepState('select', 'active', `Picking up to ${targetCount} fresh everyday phrases (≥${minSpacingSeconds}s apart)…`);
      const result = analyzeTranscript({
        lines: tr.lines,
        lexicon,
        knownWords,
        seenWords,
        excludeWords: sessionExcludedWords,
        feedbackMap,
        targetCount,
        minSpacingSeconds,
      });

      let finalStops = result.stops;
      let curatedCount = 0;

      // Gemini full-episode conversational curator (sees BOTH top candidates AND full-episode dialogue lines!)
      if (result.candidates?.length >= 3 || result.sampleLines?.length >= 6) {
        setStepState('select', 'active', 'Asking Gemini to hand-pick the most useful spoken phrases across the whole episode…');
        const controller = new AbortController();
        const timer = window.setTimeout(() => controller.abort(), 24000);
        try {
          const resp = await fetch('/api/curate-phrases', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: controller.signal,
            body: JSON.stringify({
              videoTitle: video?.title || '',
              targetCount,
              alreadySeenWords: [...seenWords, ...sessionExcludedWords].slice(0, 60),
              candidates: result.candidates.map(({ _raw, ...c }) => c),
              sampleLines: result.sampleLines || [],
            }),
          });
          if (resp.ok) {
            const payload = await resp.json();
            if (Array.isArray(payload?.picks) && payload.picks.length > 0) {
              const merged = buildStopsFromCuratedPicks({
                curatorPool: result.candidates,
                parsedLines: result.parsedLines || [],
                lexicon,
                fallbackStops: result.stops,
                picks: payload.picks,
                targetCount,
                minSpacingSeconds,
              });
              if (merged.length > 0) {
                finalStops = merged;
                curatedCount = merged.filter((s) => s.isCurated).length;
              }
            }
          }
        } catch {
          // Offline or timeout, seamlessly keep upgraded local conversational ranking
        } finally {
          window.clearTimeout(timer);
        }
      }

      if (destroyed || myRun !== analysisRunId) return;
      previewStops = finalStops;
      episodeStats = result.stats;

      setStepState('segment', 'done', `Found ${result.stats.totalCandidates} candidate phrases`);
      setStepState(
        'select',
        'done',
        curatedCount > 0
          ? `Picked ${finalStops.length} everyday phrases (${curatedCount} hand-picked)`
          : `Picked ${finalStops.length} everyday phrases`
      );

      await new Promise((r) => setTimeout(r, 120));
      if (destroyed || myRun !== analysisRunId) return;

      showOnly('preview');
      renderPreviewList();
    } catch (err) {
      if (destroyed || myRun !== analysisRunId) return;
      showUploadFallback(
        err?.message || "We couldn't finish reading those subtitles. Try letting Gemini read on-screen subtitles or uploading an .srt/.vtt file.",
        "Couldn't finish scanning"
      );
    }
  }

  async function handleSubtitleContent(rawText, source) {
    uploadParseErrorEl.hidden = true;
    const lines = parseSrtOrVtt(rawText);
    if (!lines || lines.length === 0) {
      uploadParseErrorEl.textContent =
        "We couldn't find any timestamped lines in there. Try a standard .srt or .vtt file, or put times like 01:15 before each line.";
      uploadParseErrorEl.hidden = false;
      return;
    }

    const savedTr = await saveTranscript({
      videoId,
      lines,
      languageCode: 'zh',
      trackName: source === 'upload' ? 'Uploaded Subtitles' : 'Pasted Subtitles',
      isAutoGenerated: false,
      source,
    });
    if (destroyed) return;

    resetProgressUI();
    await runAnalysisOnTranscript(savedTr);
  }

  async function saveAndWatch(stopsToSave) {
    headerStartBtn.disabled = true;
    footerStartBtn.disabled = true;
    try {
      await replaceAutoClipsForVideo(videoId, stopsToSave);
      if (!destroyed) {
        onStartWatching?.(videoId);
      }
    } finally {
      if (!destroyed) {
        headerStartBtn.disabled = false;
        footerStartBtn.disabled = false;
      }
    }
  }

  // --- Event listeners ---

  startGeminiOcrBtn.addEventListener('click', startGeminiBurnedInOcr);
  previewOcrBtn.addEventListener('click', startGeminiBurnedInOcr);
  ocrRetryBtn.addEventListener('click', startGeminiBurnedInOcr);

  ocrCancelBtn.addEventListener('click', () => {
    cancelOcr();
    if (transcript?.lines?.length > 0) {
      showOnly('preview');
    } else {
      showUploadFallback(transcriptError);
    }
  });

  ocrUseSoFarBtn.addEventListener('click', async () => {
    ocrStopEarly = true;
    cancelOcr();
    const merged = mergeOcrLines(ocrCollectedLines);
    if (merged.length === 0) return;
    ocrUseSoFarBtn.disabled = true;
    try {
      const savedTr = await saveTranscript({
        videoId,
        lines: merged,
        languageCode: 'zh-Hans',
        trackName: 'Burned-in subtitles (Gemini)',
        isAutoGenerated: false,
        source: 'gemini-ocr',
      });
      if (destroyed) return;
      resetProgressUI();
      await runAnalysisOnTranscript(savedTr);
    } catch (err) {
      if (destroyed) return;
      ocrErrorNote.textContent = err?.message || "Couldn't save the lines read so far. Please try again.";
      ocrErrorNote.hidden = false;
    } finally {
      if (!destroyed) ocrUseSoFarBtn.disabled = false;
    }
  });

  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      await handleSubtitleContent(text, 'upload');
    } catch {
      uploadParseErrorEl.textContent = "Couldn't read that file. Please try choosing it again.";
      uploadParseErrorEl.hidden = false;
    } finally {
      fileInput.value = '';
    }
  });

  togglePasteBtn.addEventListener('click', () => {
    pasteBox.hidden = !pasteBox.hidden;
    if (!pasteBox.hidden) {
      pasteInput.focus();
    }
  });

  parsePastedBtn.addEventListener('click', async () => {
    await handleSubtitleContent(pasteInput.value, 'paste');
  });

  skipToPlayerBtn.addEventListener('click', () => {
    onStartWatching?.(videoId);
  });

  replaceSubsBtn.addEventListener('click', () => {
    closePracticeModal();
    showUploadFallback(
      'Swap in a fresh subtitle track anytime. Let Gemini read on-screen Chinese subtitles, upload an .srt/.vtt file, or paste lines below.',
      'Replace episode subtitles'
    );
  });

  stopCountSelect.addEventListener('change', async () => {
    closePracticeModal();
    targetCount = Number(stopCountSelect.value) || 15;
    await setSetting('autoStopCount', targetCount);
    if (transcript) {
      resetProgressUI();
      await runAnalysisOnTranscript(transcript);
    }
  });

  coverageTrack?.addEventListener('click', (e) => {
    const pin = e.target.closest('[data-jump-card]');
    if (!pin) return;
    const idx = pin.dataset.jumpCard;
    const card = previewListEl.querySelector(`[data-stop-index="${idx}"]`);
    if (!card) return;
    card.scrollIntoView({ behavior: 'smooth', block: 'center' });
    card.classList.add('is-spotlighted');
    const timer = window.setTimeout(() => {
      spotlightTimers.delete(timer);
      card.classList.remove('is-spotlighted');
    }, 1100);
    spotlightTimers.add(timer);
  });

  repickBtn.addEventListener('click', async () => {
    if (!transcript) return;
    closePracticeModal();
    // Skip currently displayed phrases so Re-pick actually serves fresh ones!
    for (const s of previewStops) {
      if (s?.hanzi) sessionExcludedWords.add(s.hanzi);
    }
    if (sessionExcludedWords.size > 40) {
      sessionExcludedWords.clear();
    }
    resetProgressUI();
    await runAnalysisOnTranscript(transcript);
  });

  function syncStudyModeUI() {
    const isListening = studyMode === 'listening';
    studyModeBtns.forEach((btn) => {
      const active = btn.dataset.studyModeBtn === studyMode;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
    if (studyModeDescEl) {
      studyModeDescEl.textContent = isListening
        ? 'Subtitles hidden on first pass. Ear-first context check, then replay the scene with CC.'
        : 'Subtitles on. Low-stress reading, ruby pinyin, and phrase stops.';
    }
    if (spoilerFreeToggleBtn) {
      spoilerFreeToggleBtn.hidden = !isListening;
      spoilerFreeToggleBtn.classList.toggle('is-active', isListening && spoilerFree);
      spoilerFreeToggleBtn.setAttribute('aria-pressed', String(isListening && spoilerFree));
      spoilerFreeToggleBtn.title = spoilerFree
        ? 'Show hanzi, pinyin, meanings, and dialogue'
        : 'Hide text previews until you start listening';
    }
    if (spoilerFreeLabelEl) {
      spoilerFreeLabelEl.textContent = spoilerFree ? 'Show spoilers' : 'Hide spoilers';
    }
  }

  spoilerFreeToggleBtn?.addEventListener('click', () => {
    spoilerFree = !spoilerFree;
    renderPreviewList();
  });

  studyModeBtns.forEach((btn) => {
    btn.addEventListener('click', async () => {
      const next = btn.dataset.studyModeBtn === 'listening' ? 'listening' : 'reading';
      if (next === studyMode) return;
      studyMode = next;
      await setSetting('studyMode', studyMode);
      renderPreviewList();
    });
  });

  ipadToggleBtn?.addEventListener('click', async () => {
    ipadMode = !ipadMode;
    await setSetting('ipadMode', ipadMode);
    renderPreviewList();
  });

  previewListEl.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;
    const idx = Number(btn.dataset.index);
    const stop = previewStops[idx];
    if (!stop) return;

    if (action === 'set-mode') {
      stop.type = btn.dataset.mode === 'character' ? 'character' : 'phrase';
      renderPreviewList();
      return;
    }

    if (action === 'practice-write') {
      activePracticeModal?.close?.();
      activePracticeModal = openQuizModal({
        clip: {
          ...stop,
          type: 'character',
          videoId,
        },
        onGraded() {
          // Keep preview clean; progress already recorded in reviewDeck
        },
        onContinue() {
          activePracticeModal = null;
        },
      });
      return;
    }

    if (action === 'mark-known') {
      if (btn.disabled) return;
      btn.disabled = true;
      try {
        await markWordKnown(stop.hanzi);
      } catch {
        if (!destroyed) btn.disabled = false;
        return;
      }
      if (destroyed) return;
      const currentIdx = previewStops.indexOf(stop);
      if (currentIdx !== -1) {
        previewStops.splice(currentIdx, 1);
      }
      if (episodeStats) {
        const nextKnown = episodeStats.knownCount + 1;
        episodeStats.knownCount =
          episodeStats.totalUniqueWords > 0
            ? Math.min(episodeStats.totalUniqueWords, nextKnown)
            : nextKnown;
        if (episodeStats.totalUniqueWords > 0) {
          episodeStats.knownPercent = Math.min(
            100,
            Math.round((episodeStats.knownCount / episodeStats.totalUniqueWords) * 100)
          );
        }
      }
      renderPreviewList();
      return;
    }

    if (action === 'remove') {
      previewStops.splice(idx, 1);
      renderPreviewList();
    }
  });

  headerStartBtn.addEventListener('click', () => saveAndWatch(previewStops));
  footerStartBtn.addEventListener('click', () => saveAndWatch(previewStops));
  footerSkipAllBtn.addEventListener('click', () => saveAndWatch([]));

  // --- Boot flow ---

  async function init() {
    const [savedVideo, savedCount, savedSpacing, savedStudyMode, savedIpadMode, cachedTr] = await Promise.all([
      getVideo(videoId),
      getSetting('autoStopCount', 15),
      getSetting('minSpacingSeconds', 90),
      getSetting('studyMode', 'reading'),
      getSetting('ipadMode', false),
      getTranscript(videoId),
    ]);
    if (destroyed) return;

    syncThemeButton();
    targetCount = Number(savedCount) || 15;
    minSpacingSeconds = Number(savedSpacing) || 90;
    studyMode = savedStudyMode === 'listening' ? 'listening' : 'reading';
    ipadMode = savedIpadMode === true;
    syncStudyModeUI();
    if ([8, 12, 15, 20, 25, 30].includes(targetCount)) {
      stopCountSelect.value = String(targetCount);
    }

    video = savedVideo || {
      id: videoId,
      title: `YouTube Video (${videoId})`,
      thumbnailUrl: `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`,
    };
    titleEl.textContent = String(video.title || '').replace(/\s*—\s*/g, ' · ');
    subtitleMetaEl.textContent = String(video.title || '').replace(/\s*—\s*/g, ' · ');

    if (cachedTr?.lines?.length > 0) {
      await runAnalysisOnTranscript(cachedTr);
      return;
    }

    // Fetch Chinese transcript from /api/transcript
    showOnly('progress');
    setStepState('transcript', 'active', 'Looking for Chinese captions on YouTube…');

    try {
      const resp = await fetch(`/api/transcript?videoId=${encodeURIComponent(videoId)}`);
      const payload = await resp.json().catch(() => ({}));
      if (destroyed) return;

      if (payload?.durationSeconds > 0) {
        videoDurationSeconds = payload.durationSeconds;
      }

      if (
        payload?.title &&
        (!video.title || /^YouTube Video \(/.test(video.title))
      ) {
        video = await saveVideo({ ...video, title: payload.title });
        if (!destroyed) {
          titleEl.textContent = String(video.title || '').replace(/\s*—\s*/g, ' · ');
          subtitleMetaEl.textContent = String(video.title || '').replace(/\s*—\s*/g, ' · ');
        }
      }

      if (!resp.ok || !Array.isArray(payload.lines) || payload.lines.length === 0) {
        transcriptError =
          payload?.error ||
          "That's totally common for cdramas. Most have subtitles burned right into the video. Let Gemini read them from the screen, upload an .srt/.vtt file, or paste lines below.";
        showUploadFallback(transcriptError);
        return;
      }

      const savedTr = await saveTranscript({
        videoId,
        lines: payload.lines,
        languageCode: payload.languageCode || 'zh',
        trackName: payload.trackName || 'Chinese',
        isAutoGenerated: Boolean(payload.isAutoGenerated),
        source: 'youtube',
      });
      if (destroyed) return;

      await runAnalysisOnTranscript(savedTr);
    } catch {
      if (destroyed) return;
      showUploadFallback(
        "Couldn't reach YouTube captions right now. You can let Gemini read on-screen subtitles directly, upload an .srt/.vtt file, or watch without pauses."
      );
    }
  }

  init();

  return {
    destroy() {
      destroyed = true;
      analysisRunId += 1;
      for (const timer of spotlightTimers) {
        window.clearTimeout(timer);
      }
      spotlightTimers.clear();
      closePracticeModal();
      cancelOcr();
      unsubTheme();
    },
  };
}
