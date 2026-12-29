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
import {
  CAPTION_TIMING_VERSION,
  fetchCaptions,
  improveSavedTiming,
  joinParts,
  judgePictures,
  pickLongLines,
  pickMoments,
  planReading,
} from '../episodeReader.js';
import { icon } from '../icons.js';
import { buildCues, snapToCues } from '../captionClock.js';
import { decodeSubtitleBytes, hasChinese, parseSrtOrVtt } from '../subtitles.js';
import { getTheme, onThemeChange, toggleTheme } from '../theme.js';
import { escapeHtml, formatTime } from '../utils.js';
import { probeVideo } from '../youtube.js';

const READERS = 3; // parts of an episode Gemini reads at the same time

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

/** What to say when a part can't be read, when to try again, and whether every other part would fail too. */
function describeOcrFailure(status, data) {
  if (data?.code === 'DAILY_QUOTA') {
    return { message: "Gemini's free limit for today is used up.", when: ' tomorrow', isFinal: true };
  }
  if (data?.code === 'NO_API_KEY') return { message: data.error, when: '', isFinal: true };
  if (status === 429) {
    return { message: 'Gemini needs a short break from us.', when: ' in a few minutes', isFinal: true };
  }
  if (status >= 400 && status < 500) {
    return { message: "Gemini can't open this video. It may be private or restricted.", when: '', isFinal: true };
  }
  const message = status === 0 ? 'The connection dropped.' : 'Gemini is too busy right now.';
  return { message, when: ' in a few minutes', isFinal: false };
}

export function renderAnalyzeView(container, { videoId, onBack, onStartWatching }) {
  let destroyed = false;
  let video = null;
  let transcript = null;
  let lexicon = null;
  let targetCount = 15;
  let minSpacingSeconds = 90;
  let studyMode = 'reading'; // 'reading' | 'listening'
  let spoilerFree = false;
  let ipadMode = false;
  let previewStops = [];
  let episodeStats = null;
  let sessionExcludedWords = new Set();
  let activePracticeModal = null;
  let analysisRunId = 0;
  const spotlightTimers = new Set();

  // Reading control. Finished parts are kept on the device so Retry never reads (or pays for) them twice.
  const ocrProgressKey = `ocrProgress:${videoId}`;
  let ocrResume = null; // { captions, verdict, total, parts, inUse } while an episode is only partly read
  let captions = null; // What the video's own captions told us, see fetchCaptions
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
              <span class="step-text">Looking for Chinese subtitles</span>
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
            <h2 id="upload-heading" class="analyze-heading">Add subtitles for this episode</h2>
            <p id="upload-error-message" class="upload-message"></p>
          </div>

          <div class="upload-actions">
            <button type="button" id="start-gemini-ocr-btn" class="btn btn-primary btn-lg">
              ${icon('captions', 18)}
              <span>Read burned-in subtitles (Gemini)</span>
            </button>

            <button type="button" id="use-captions-btn" class="btn btn-secondary btn-lg" title="They may be worded differently from what is on screen" hidden>
              ${icon('captions', 18)}
              <span>Use YouTube's Chinese captions</span>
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
            Gemini reads the Chinese right off the video in short parts and saves each one on this device, so this only happens once per episode. Only have subtitles in another language? Upload those, and pinyin will follow their exact times.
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
        <section id="analyze-ocr-view" class="analyze-panel" hidden>
          <div class="analyze-panel-head">
            <h2 class="analyze-heading">Reading on-screen Chinese subtitles…</h2>
            <p id="ocr-status-text" class="muted-small">Getting ready…</p>
          </div>

          <div class="ocr-progress-track" role="progressbar" aria-label="Reading subtitles" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" id="ocr-progress-track">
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
              <span class="coverage-label">Study mode</span>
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
  const useCaptionsBtn = container.querySelector('#use-captions-btn');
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
      ['transcript', '1', 'Looking for Chinese subtitles'],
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

  function showUploadFallback(
    message = 'Let Gemini read them off the screen, upload an .srt/.vtt file, or paste lines below.',
    heading = 'Add subtitles for this episode'
  ) {
    uploadHeadingEl.textContent = heading;
    uploadErrorMessageEl.textContent = message;
    useCaptionsBtn.hidden = !captions?.chinese;
    uploadParseErrorEl.hidden = true;
    startGeminiOcrBtn.querySelector('span').textContent = ocrResume
      ? `Continue reading (${Object.keys(ocrResume.parts).length} of ${ocrResume.total} parts done)`
      : 'Read burned-in subtitles (Gemini)';
    skipToPlayerBtn.querySelector('span').textContent = episodeStats
      ? 'Keep current subtitles'
      : 'Watch without subtitles';
    showOnly('upload');
  }

  function updateOcrProgressUI(pct, chunkMsg, statusMsg) {
    const clamped = Math.max(0, Math.min(100, Math.round(pct)));
    ocrProgressFill.style.width = `${clamped}%`;
    ocrProgressTrack.setAttribute('aria-valuenow', String(clamped));
    if (chunkMsg) ocrChunkLabel.textContent = chunkMsg;
    if (statusMsg) ocrStatusText.textContent = statusMsg;
    const count = ocrCollectedLines.length;
    ocrLinesCount.textContent = count > 0 ? `${count} ${count === 1 ? 'line' : 'lines'} read so far` : '';

    if (count > 0) {
      ocrUseSoFarBtn.hidden = false;
      ocrLiveSample.hidden = false;
      ocrSampleList.innerHTML = ocrCollectedLines
        .slice(-5)
        .reverse()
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

  function showTitle() {
    const title = String(video.title || '').replace(/\s*—\s*/g, ' · ');
    titleEl.textContent = title;
    subtitleMetaEl.textContent = title;
  }

  /** Fill in what YouTube knows about a video that was saved without a proper title. */
  async function rememberTitle(title) {
    if (!title || (video.title && !/^YouTube Video \(/.test(video.title))) return;
    video = await saveVideo({ ...video, title });
    if (!destroyed) showTitle();
  }

  /** Ask Gemini. Waits out the short breaks it needs, and gives up with a reason we can show. */
  async function askGemini(request, signal, { onWait = () => {}, tries = 6 } = {}) {
    for (let attempt = 1; ; attempt++) {
      let status = 0;
      let data = {};
      try {
        // Answers to GET are kept on the server, so another device gets the same episode for free.
        // Exact times are too long for a link.
        const resp = await (request.cues
          ? fetch('/api/ocr-subs', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              signal,
              body: JSON.stringify({ videoId, ...request }),
            })
          : fetch(`/api/ocr-subs?${new URLSearchParams({ videoId, ...request })}`, { signal }));
        data = await resp.json().catch(() => ({}));
        if (resp.ok && (data.lines || data.texts)) return data;
        status = resp.ok ? 0 : resp.status;
      } catch (err) {
        if (signal.aborted) throw err;
        // Dropped connection, or an iPad that went to sleep: try again like for a busy server
      }

      const failure = describeOcrFailure(status, data);
      const isShortBreak = status === 429 && data?.code !== 'DAILY_QUOTA';
      if ((failure.isFinal && !isShortBreak) || attempt >= tries) throw failure;

      const waitSeconds = Math.min(60, Math.max(attempt * 5, Number(data?.retryAfterSeconds) || 0));
      onWait(waitSeconds);
      await sleepWithAbort(waitSeconds * 1000, signal);
    }
  }

  /**
   * Read the episode's Chinese off the screen, from a pasted link to finished subtitles without
   * any questions asked. Picks up where an earlier attempt stopped.
   * `isBurnedIn` skips the quick look, for when it was wrong and the person says so.
   */
  async function readEpisode({ isBurnedIn = false } = {}) {
    closePracticeModal();
    cancelOcr();
    const myController = new AbortController();
    ocrAbortController = myController;
    const { signal } = myController;
    const isStopped = () => destroyed || signal.aborted || ocrStopEarly;
    ocrStopEarly = false;
    ocrCollectedLines = [];

    ocrErrorNote.hidden = true;
    ocrErrorNote.textContent = '';
    ocrRetryBtn.hidden = true;
    ocrRetryBtn.querySelector('span').textContent = 'Retry';
    ocrUseSoFarBtn.hidden = true;
    ocrUseSoFarBtn.disabled = false;
    ocrLiveSample.hidden = true;
    ocrSampleList.innerHTML = '';
    ocrChunkStrip.innerHTML = '';

    showOnly('ocr');
    updateOcrProgressUI(2, 'Getting ready…', 'Looking for the exact times of the subtitles in this video…');

    try {
      const [found, probe] = await Promise.all([
        // A partly read episode carries on with the plan it started with
        ocrResume?.captions || captions || fetchCaptions(videoId, signal),
        probeVideo(videoId),
      ]);
      if (isStopped()) return;
      captions = found;
      if (probe.isUnplayable) {
        showUploadFallback(
          "YouTube won't play this video here. It may be blocked in your country, private, or not allowed outside YouTube. Try another upload of the same episode.",
          "This video can't be played here"
        );
        return;
      }
      await rememberTitle(captions.title || probe.title);

      const isExact = captions.cues.length > 0;
      const plan = {
        cues: captions.cues,
        durationSeconds: captions.durationSeconds || probe.durationSeconds || video.duration || 2700,
      };
      const parts = planReading(plan);
      const finished = { ...ocrResume?.parts };
      const markRead = (part, lines) => {
        part.state = lines.length > 0 ? 'done' : 'empty';
        finished[part.start] = lines;
        ocrCollectedLines.push(...lines);
      };
      for (const part of parts) {
        part.state = 'pending';
        if (finished[part.start]) markRead(part, finished[part.start]);
      }
      let verdict = ocrResume?.verdict || (isBurnedIn ? 'read' : null);

      const isRead = (part) => part.state === 'done' || part.state === 'empty';
      const readCount = () => parts.filter(isRead).length;
      const showProgress = (status) => {
        const read = readCount();
        ocrChunkStrip.innerHTML = parts
          .map(
            (part) =>
              `<span class="ocr-chunk-cell is-${part.state}" title="${escapeHtml(formatTime(part.start))} to ${escapeHtml(formatTime(part.end))}"></span>`
          )
          .join('');
        updateOcrProgressUI(
          Math.max(4, (read / parts.length) * 100),
          verdict ? `${read} of ${parts.length} parts read` : 'Checking the picture…',
          status
        );
      };
      const onWait = (seconds) => showProgress(`Gemini needs a short break. Carrying on in ${seconds}s…`);
      const keepProgress = async () => {
        ocrResume = { ...ocrResume, captions, verdict, total: parts.length, parts: finished };
        await setSetting(ocrProgressKey, ocrResume).catch(() => {});
      };

      const readPart = async (part, mode) => {
        const range = isExact ? { cues: part.cues } : { startSeconds: part.start, endSeconds: part.end };
        const { lines } = await askGemini({ mode, ...range }, signal, { onWait });
        return lines;
      };

      let failure = null;
      if (!verdict) {
        // A quick look first: it shows whether there is Chinese to read, and whether it needs reading
        const status = 'Taking a quick look at a few scenes to see which subtitles this video has…';
        showProgress(status);
        try {
          // Without captions, some scenes have to be read before we know when a line is up at all
          const scenes = isExact ? [] : [0.5, 0.35, 0.65, 0.2].map((at) => parts[Math.floor(parts.length * at)]);
          const toSample = [...new Set(scenes)];
          const sampledCards = () => parts.flatMap((part) => part.sample || []);
          // Two at a time, until there are enough long lines to go by
          while (toSample.length > 0 && pickLongLines(sampledCards()).length < 5) {
            const pair = toSample.splice(0, 2);
            pair.forEach((part) => (part.state = 'active'));
            showProgress(status);
            await Promise.all(pair.map(async (part) => (part.sample = await readPart(part, 'read'))));
            if (isStopped()) return;
            pair.forEach((part) => (part.state = 'pending'));
          }
          showProgress(status);
          const cards = isExact ? null : sampledCards();
          const moments = isExact ? pickMoments(captions.cues) : pickLongLines(cards);
          const { texts } =
            moments.length > 0 ? await askGemini({ mode: 'look', moments }, signal, { onWait }) : { texts: [] };
          // Lines, but hardly a long one to go by? Nearly every drama has its Chinese burned in
          const isUnclear = cards?.length > 0 && moments.length < 3;
          verdict = isUnclear ? 'read' : judgePictures({ moments, texts, chinese: captions.chinese, cards });
          await keepProgress();
        } catch (err) {
          if (isStopped() || err?.name === 'AbortError') return;
          failure = err;
          for (const part of parts) if (part.state === 'active') part.state = 'pending';
        }
      }
      if (isStopped()) return;

      const needsReading = verdict === 'read' || verdict === 'listen';
      if (needsReading) {
        const status = describeWork(verdict, isExact);
        const queue = parts.filter((part) => !isRead(part));
        let failuresInARow = 0;
        let giveUp = false;
        const reader = async () => {
          while (queue.length > 0 && !giveUp && !isStopped()) {
            const part = queue.shift();
            part.state = 'active';
            showProgress(status);
            try {
              const lines = (verdict === 'read' && part.sample) || (await readPart(part, verdict));
              if (isStopped()) return;
              failuresInARow = 0;
              markRead(part, lines);
              await keepProgress();
            } catch (err) {
              if (isStopped() || err?.name === 'AbortError') return;
              part.state = 'error';
              failure = failure || err;
              failuresInARow += 1;
              // Asking for more parts when they would all fail only wastes time and quota
              giveUp = giveUp || err.isFinal || failuresInARow >= 3;
            }
            showProgress(status);
          }
        };
        await Promise.all(Array.from({ length: READERS }, reader));
        if (isStopped()) return;
      }

      if (failure && (!verdict || readCount() < parts.length)) {
        const read = readCount();
        const left = parts.length - read;
        const { message, when = '' } = failure;
        showProgress(read > 0 ? 'Paused. Everything read so far is saved on this device.' : 'Paused.');
        ocrErrorNote.textContent =
          read > 0
            ? `${message} Tap Continue${when} to read ${left === 1 ? 'the missing part' : `the other ${left} parts`}, or use the lines read so far.`
            : `${message} Tap Retry${when}, or cancel to upload an .srt/.vtt file instead.`;
        ocrErrorNote.hidden = false;
        if (read > 0) ocrRetryBtn.querySelector('span').textContent = 'Continue';
        ocrRetryBtn.hidden = false;
        return;
      }

      const record = needsReading
        ? await finishReading(verdict, isExact, signal)
        : {
            ...captions.chinese,
            source: verdict === 'captions-on-screen' ? 'gemini-ocr' : 'youtube',
            timingVersion: CAPTION_TIMING_VERSION,
          };
      if (isStopped()) return;

      const savedTr = record.lines.length > 0 && (await saveTranscript({ videoId, ...record }));
      ocrResume = null;
      await setSetting(ocrProgressKey, null);
      if (destroyed) return;
      if (!savedTr) {
        showUploadFallback(
          "There are no Chinese subtitles on screen, no Chinese captions, and we couldn't hear any Chinese dialogue. Try another upload of this episode, or add an .srt/.vtt file.",
          'No Chinese found in this video'
        );
        return;
      }

      resetProgressUI();
      await runAnalysisOnTranscript(savedTr);
    } catch (err) {
      if (destroyed || err?.name === 'AbortError') return;
      ocrErrorNote.textContent = `Something went wrong while reading (${err?.message || 'unknown error'}). Parts already read are saved, so you can tap Retry.`;
      ocrErrorNote.hidden = false;
      ocrRetryBtn.hidden = false;
    } finally {
      if (ocrAbortController === myController) {
        ocrAbortController = null;
      }
    }
  }

  function describeWork(verdict, isExact) {
    const work = verdict === 'listen' ? 'Writing down the Chinese by ear, as none is shown on screen.' : 'Reading the Chinese on screen.';
    if (isExact) return `${work} This video's own captions give the exact times, so pinyin will land right with it.`;
    if (captions.status === 'ok') {
      return `${work} This video has no captions to take exact times from, so pinyin will be close but not perfect.`;
    }
    return `${work} YouTube isn't sharing the exact times right now, so we'll ask again when we're done.`;
  }

  /** Turn everything read so far into a transcript. */
  function describeReading(verdict, isExact) {
    return {
      lines: joinParts(ocrCollectedLines, isExact),
      languageCode: 'zh-Hans',
      trackName: verdict === 'listen' ? 'Written down by ear' : 'Burned-in subtitles',
      isAutoGenerated: verdict === 'listen',
      source: verdict === 'listen' ? 'gemini-listen' : 'gemini-ocr',
      timingVersion: isExact ? CAPTION_TIMING_VERSION : 0,
    };
  }

  /** If YouTube held its caption times back when we started, ask once more now that we are done. */
  async function finishReading(verdict, isExact, signal) {
    const record = describeReading(verdict, isExact);
    if (isExact || captions.status === 'ok') return record;
    const { cues } = await fetchCaptions(videoId, signal);
    const lines = snapToCues(record.lines, cues);
    return lines === record.lines ? record : { ...record, lines, timingVersion: CAPTION_TIMING_VERSION };
  }

  function renderPreviewList() {
    const count = previewStops.length;
    previewTitleEl.textContent =
      count === 1
        ? '1 phrase picked for this episode'
        : `${count} phrases picked for this episode`;

    const sourceLabel =
      {
        'gemini-ocr': 'On-screen subtitles',
        'gemini-listen': 'Written down by ear (Gemini)',
        upload: 'Uploaded subtitles',
        paste: 'Pasted subtitles',
      }[transcript?.source] ||
      `YouTube ${transcript?.isAutoGenerated ? 'auto-captions' : 'captions'} (${transcript?.languageCode || 'zh'})`;

    const parts = [
      sourceLabel,
      `${episodeStats?.totalLines || 0} lines`,
    ];
    if (/^gemini/.test(transcript?.source)) {
      parts.push(transcript.timingVersion > 0 ? 'exact timing' : 'approximate timing');
    }
    if (episodeStats?.durationSeconds > 0) {
      parts.push(formatTime(episodeStats.durationSeconds));
    }
    if (episodeStats && episodeStats.totalUniqueWords > 0) {
      parts.push(`${episodeStats.knownPercent}% basic or known words`);
    }
    parts.push(`at least ${minSpacingSeconds}s apart`);
    if (ipadMode && count > 0) {
      const writeCount = previewStops.filter((s) => s.type === 'character').length;
      const translateCount = count - writeCount;
      parts.push(`iPad Mode: ${writeCount} write · ${translateCount} translate`);
    }

    const isPartial = Boolean(ocrResume?.inUse) && transcript?.source === 'gemini-ocr';
    if (isPartial) {
      parts.push(`only ${Object.keys(ocrResume.parts).length} of ${ocrResume.total} parts read`);
    }

    previewMetaEl.textContent = parts.join(' · ');
    previewOcrBtn.querySelector('span').textContent = isPartial
      ? 'Finish reading'
      : transcript?.source === 'gemini-ocr'
        ? 'Read again'
        : 'Read burned-in subs';
    // Nothing to gain from reading it again when the times are exact already
    previewOcrBtn.hidden = transcript?.source === 'gemini-ocr' && transcript.timingVersion > 0;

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
          tags.push('<span class="tag">Common</span>');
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
    setStepState('transcript', 'done', `Chinese subtitles ready (${tr.lines.length} lines)`);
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
    if (!lines.some((l) => hasChinese(l.text))) {
      // No Chinese to learn from, but they do know when each subtitle is up
      captions = { status: 'ok', title: null, durationSeconds: 0, cues: buildCues(lines), chinese: null };
      ocrResume = null;
      await setSetting(ocrProgressKey, null);
      await readEpisode();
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

  const readBurnedIn = () => {
    // The quick look found no Chinese on screen last time, and they are asking for it all the same
    readEpisode({ isBurnedIn: transcript?.timingVersion > 0 && transcript.source !== 'gemini-ocr' });
  };
  startGeminiOcrBtn.addEventListener('click', readBurnedIn);
  previewOcrBtn.addEventListener('click', readBurnedIn);
  ocrRetryBtn.addEventListener('click', readBurnedIn);

  ocrCancelBtn.addEventListener('click', () => {
    cancelOcr();
    if (transcript?.lines?.length > 0) {
      showOnly('preview');
    } else {
      showUploadFallback();
    }
  });

  ocrUseSoFarBtn.addEventListener('click', async () => {
    ocrStopEarly = true;
    cancelOcr();
    const record = describeReading(ocrResume?.verdict, captions?.cues.length > 0);
    if (record.lines.length === 0) return;
    ocrUseSoFarBtn.disabled = true;
    try {
      const savedTr = await saveTranscript({ videoId, ...record });
      if (ocrResume) {
        ocrResume = { ...ocrResume, inUse: true };
        await setSetting(ocrProgressKey, ocrResume);
      }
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
      const text = decodeSubtitleBytes(await file.arrayBuffer());
      await handleSubtitleContent(text, 'upload');
    } catch {
      uploadParseErrorEl.textContent = "Couldn't read that file. Please try choosing it again.";
      uploadParseErrorEl.hidden = false;
    } finally {
      fileInput.value = '';
    }
  });

  useCaptionsBtn.addEventListener('click', async () => {
    const savedTr = await saveTranscript({ videoId, ...captions.chinese, source: 'youtube' });
    if (destroyed) return;
    resetProgressUI();
    await runAnalysisOnTranscript(savedTr);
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
    if (episodeStats) showOnly('preview');
    else onStartWatching?.(videoId);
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
    const [savedVideo, savedCount, savedSpacing, savedStudyMode, savedIpadMode, savedReading, savedTr] = await Promise.all([
      getVideo(videoId),
      getSetting('autoStopCount', 15),
      getSetting('minSpacingSeconds', 90),
      getSetting('studyMode', 'reading'),
      getSetting('ipadMode', false),
      getSetting(ocrProgressKey, null),
      getTranscript(videoId),
    ]);
    if (destroyed) return;

    ocrResume = savedReading?.captions ? savedReading : null;
    syncThemeButton();
    targetCount = Number(savedCount) || 15;
    minSpacingSeconds = Number(savedSpacing) || 90;
    studyMode = savedStudyMode === 'listening' ? 'listening' : 'reading';
    ipadMode = savedIpadMode === true;
    syncStudyModeUI();
    // Settings allows any count from 5 to 30, so list the saved one if it is missing here
    const options = [...stopCountSelect.options];
    if (!options.some((o) => Number(o.value) === targetCount)) {
      const label = String(targetCount);
      stopCountSelect.add(new Option(label, label), options.find((o) => Number(o.value) > targetCount) || null);
    }
    stopCountSelect.value = String(targetCount);

    video = savedVideo || {
      id: videoId,
      title: `YouTube Video (${videoId})`,
      thumbnailUrl: `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`,
    };
    showTitle();

    if (!savedTr?.lines?.length) {
      await readEpisode();
      return;
    }
    // Timed by eye before? See if YouTube shares the exact times today
    const isImproved = await improveSavedTiming(videoId).catch(() => false);
    if (destroyed) return;
    await runAnalysisOnTranscript(isImproved ? await getTranscript(videoId) : savedTr);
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
