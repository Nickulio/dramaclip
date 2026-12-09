import { analyzeTranscript } from '../analyzer.js';
import {
  getKnownWordsSet,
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

export function renderAnalyzeView(container, { videoId, onBack, onStartWatching }) {
  let destroyed = false;
  let video = null;
  let transcript = null;
  let lexicon = null;
  let targetCount = 10;
  let minSpacingSeconds = 90;
  let previewStops = [];
  let episodeStats = null;
  let transcriptError = null;
  let showingUploadPanel = false;

  const themeIcon = () => (getTheme() === 'dark' ? icon('sun', 18) : icon('moon', 18));

  container.innerHTML = `
    <div class="analyze-shell">
      <header class="app-header player-header">
        <div class="player-header-left">
          <button type="button" id="analyze-back-btn" class="btn btn-ghost btn-back" aria-label="Back to library">
            ${icon('arrow-left', 17)}
            <span>Library</span>
          </button>
          <h1 id="analyze-video-title" class="player-title">Analyzing episode…</h1>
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
            aria-label="Toggle light or dark paper theme"
            title="Switch theme"
          >
            ${themeIcon()}
          </button>
        </div>
      </header>

      <main class="analyze-main">
        <!-- State 1: Analyzing progress -->
        <section id="analyze-progress-view" class="analyze-panel" aria-live="polite">
          <div class="analyze-panel-head">
            <h2 class="analyze-heading">Analyzing episode…</h2>
            <p id="analyze-subtitle-meta" class="muted-small">
              Preparing Chinese transcript and vocabulary index.
            </p>
          </div>
          <ol class="progress-steps" id="progress-steps">
            <li class="progress-step is-active" data-step="transcript">
              <span class="step-marker">1</span>
              <span class="step-text">Fetching Chinese transcript</span>
            </li>
            <li class="progress-step" data-step="dictionary">
              <span class="step-marker">2</span>
              <span class="step-text">Loading CC-CEDICT, HSK 1–6 &amp; frequency lists</span>
            </li>
            <li class="progress-step" data-step="segment">
              <span class="step-marker">3</span>
              <span class="step-text">Segmenting lines &amp; scoring words</span>
            </li>
            <li class="progress-step" data-step="select">
              <span class="step-marker">4</span>
              <span class="step-text">Spacing top stops across the episode</span>
            </li>
          </ol>
        </section>

        <!-- State 2: No captions / Upload SRT or VTT -->
        <section id="analyze-upload-view" class="analyze-panel" hidden>
          <div class="analyze-panel-head">
            <h2 id="upload-heading" class="analyze-heading">No Chinese captions found</h2>
            <p id="upload-error-message" class="upload-message"></p>
          </div>

          <div class="upload-actions">
            <label class="btn btn-primary btn-lg upload-file-label" for="subtitle-file-input">
              ${icon('upload', 18)}
              <span>Upload .srt or .vtt file</span>
            </label>
            <input
              id="subtitle-file-input"
              type="file"
              accept=".srt,.vtt,text/plain"
              class="sr-only"
            />
            <button type="button" id="toggle-paste-btn" class="btn btn-secondary btn-lg">
              ${icon('file-text', 17)}
              <span>Paste subtitles instead</span>
            </button>
            <button type="button" id="skip-to-player-btn" class="btn btn-ghost btn-lg">
              <span>Watch without subtitles</span>
            </button>
          </div>

          <div id="paste-subtitles-box" class="paste-box" hidden>
            <label class="field-label" for="paste-subtitles-input">
              Paste .srt, .vtt, or timestamped lines (e.g. 01:15 你不要误会)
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
                <span>Analyze Pasted Subtitles</span>
              </button>
            </div>
          </div>

          <p id="upload-parse-error" class="form-error" role="alert" hidden></p>
        </section>

        <!-- State 3: Preview List of Chosen Words -->
        <section id="analyze-preview-view" class="preview-section" hidden>
          <div class="preview-summary-bar">
            <div class="preview-summary-left">
              <h2 class="preview-title" id="preview-title">Chosen words for this episode</h2>
              <div class="preview-meta" id="preview-meta"></div>
            </div>

            <div class="preview-summary-controls">
              <div class="stop-count-control">
                <label class="field-label" for="stop-count-select">Stops</label>
                <select id="stop-count-select" class="select-input">
                  <option value="5">5</option>
                  <option value="8">8</option>
                  <option value="10" selected>10</option>
                  <option value="15">15</option>
                  <option value="20">20</option>
                </select>
              </div>
              <button type="button" id="repick-btn" class="btn btn-secondary btn-sm">
                ${icon('refresh-cw', 15)}
                <span>Re-pick</span>
              </button>
              <button type="button" id="replace-subs-btn" class="btn btn-ghost btn-sm">
                ${icon('upload', 15)}
                <span>Replace .srt/.vtt</span>
              </button>
            </div>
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
  const fileInput = container.querySelector('#subtitle-file-input');
  const togglePasteBtn = container.querySelector('#toggle-paste-btn');
  const pasteBox = container.querySelector('#paste-subtitles-box');
  const pasteInput = container.querySelector('#paste-subtitles-input');
  const parsePastedBtn = container.querySelector('#parse-pasted-btn');
  const uploadParseErrorEl = container.querySelector('#upload-parse-error');
  const skipToPlayerBtn = container.querySelector('#skip-to-player-btn');

  const previewView = container.querySelector('#analyze-preview-view');
  const previewTitleEl = container.querySelector('#preview-title');
  const previewMetaEl = container.querySelector('#preview-meta');
  const stopCountSelect = container.querySelector('#stop-count-select');
  const repickBtn = container.querySelector('#repick-btn');
  const replaceSubsBtn = container.querySelector('#replace-subs-btn');
  const previewListEl = container.querySelector('#preview-list');
  const footerSkipAllBtn = container.querySelector('#footer-skip-all-btn');
  const footerStartBtn = container.querySelector('#footer-start-btn');
  const footerStartLabel = container.querySelector('#footer-start-label');

  const unsubTheme = onThemeChange(() => {
    themeBtn.innerHTML = themeIcon();
  });

  themeBtn.addEventListener('click', () => {
    toggleTheme();
  });

  backBtn.addEventListener('click', () => {
    onBack?.();
  });

  function showOnly(viewName) {
    progressView.hidden = viewName !== 'progress';
    uploadView.hidden = viewName !== 'upload';
    previewView.hidden = viewName !== 'preview';
    headerStartBtn.hidden = viewName !== 'preview';
    showingUploadPanel = viewName === 'upload';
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
      ['transcript', '1', 'Fetching Chinese transcript'],
      ['dictionary', '2', 'Loading CC-CEDICT, HSK 1–6 & frequency lists'],
      ['segment', '3', 'Segmenting lines & scoring words'],
      ['select', '4', 'Spacing top stops across the episode'],
    ];
    for (const [key, num, text] of labels) {
      const li = progressStepsEl.querySelector(`[data-step="${key}"]`);
      if (!li) continue;
      li.classList.remove('is-active', 'is-done');
      li.querySelector('.step-marker').textContent = num;
      li.querySelector('.step-text').textContent = text;
    }
  }

  function showUploadFallback(message, heading = 'No Chinese captions found') {
    uploadHeadingEl.textContent = heading;
    uploadErrorMessageEl.textContent =
      message ||
      'No Chinese captions were found on YouTube for this video. Many cdramas use burned-in subtitles — upload an .srt or .vtt file to analyze this episode.';
    uploadParseErrorEl.hidden = true;
    showOnly('upload');
  }

  function renderPreviewList() {
    const count = previewStops.length;
    previewTitleEl.textContent =
      count === 1
        ? '1 word selected for this episode'
        : `${count} words selected for this episode`;

    const sourceLabel =
      transcript?.source === 'upload'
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
    parts.push(`min ${minSpacingSeconds}s spacing`);

    previewMetaEl.textContent = parts.join(' · ');

    footerStartLabel.textContent =
      count > 0 ? `Start Watching (${count} ${count === 1 ? 'stop' : 'stops'})` : 'Start Watching';

    if (count === 0) {
      previewListEl.innerHTML = `
        <div class="clips-empty">
          <p>No words left in this preview.</p>
          <p class="muted-small">Click <strong>Re-pick</strong> to choose fresh words from the transcript, or start watching without automatic pauses.</p>
        </div>
      `;
      return;
    }

    previewListEl.innerHTML = previewStops
      .map((stop, idx) => {
        const tags = [];
        if (stop.isChengyu) {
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

        return `
          <article class="preview-row" data-stop-index="${idx}" data-word="${escapeHtml(stop.hanzi)}">
            <div class="preview-row-time">
              <span class="clip-timestamp">${escapeHtml(formatTime(stop.timestamp))}</span>
              <span class="preview-stop-num">#${idx + 1}</span>
            </div>

            <div class="preview-row-main">
              <div class="preview-word-header">
                <div class="hanzi-stack">
                  <span class="stack-pinyin">${escapeHtml(stop.pinyin)}</span>
                  <span class="stack-hanzi" lang="zh-CN">${escapeHtml(stop.hanzi)}</span>
                </div>
                <div class="preview-meaning-col">
                  <div class="preview-meaning">${escapeHtml(stop.meaning)}</div>
                  <div class="preview-tags">${tags.join('')}</div>
                </div>
              </div>

              <div class="preview-sentence" lang="zh-CN">
                <span class="preview-sentence-time">${escapeHtml(formatTime(stop.lineStart))}</span>
                <span>${highlightWordInSentence(stop.sentence, stop.hanzi)}</span>
              </div>
            </div>

            <div class="preview-row-actions">
              <button
                type="button"
                class="btn btn-ghost btn-sm"
                data-action="mark-known"
                data-index="${idx}"
                title="Mark as known — never quiz again"
              >
                ${icon('check', 15)}
                <span>I know this</span>
              </button>
              <button
                type="button"
                class="icon-btn icon-btn-danger"
                data-action="remove"
                data-index="${idx}"
                aria-label="Remove ${escapeHtml(stop.hanzi)} from this episode"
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
    transcript = tr;
    showOnly('progress');
    setStepState('transcript', 'done', `Transcript ready (${tr.lines.length} lines)`);
    setStepState('dictionary', 'active');

    try {
      lexicon = await loadLexicalData(({ message }) => {
        if (destroyed) return;
        setStepState('dictionary', 'active', message);
      });
      if (destroyed) return;
      setStepState('dictionary', 'done', 'CC-CEDICT, HSK 1–6 & frequency lists ready');

      setStepState('segment', 'active', `Segmenting ${tr.lines.length} subtitle lines…`);
      const knownWords = await getKnownWordsSet();
      if (destroyed) return;

      // Yield briefly so the progress state paints before synchronous segmentation
      await new Promise((r) => setTimeout(r, 40));
      if (destroyed) return;

      setStepState('select', 'active', `Picking up to ${targetCount} stops (≥${minSpacingSeconds}s apart)…`);
      const result = analyzeTranscript({
        lines: tr.lines,
        lexicon,
        knownWords,
        targetCount,
        minSpacingSeconds,
      });

      previewStops = result.stops;
      episodeStats = result.stats;

      setStepState('segment', 'done', `Scored ${result.stats.totalCandidates} candidate words`);
      setStepState(
        'select',
        'done',
        `Selected ${result.stops.length} spaced stops`
      );

      await new Promise((r) => setTimeout(r, 120));
      if (destroyed) return;

      showOnly('preview');
      renderPreviewList();
    } catch (err) {
      if (destroyed) return;
      showUploadFallback(
        err?.message || 'Could not analyze subtitles. Please try uploading an .srt or .vtt file.',
        'Analysis could not finish'
      );
    }
  }

  async function handleSubtitleContent(rawText, source) {
    uploadParseErrorEl.hidden = true;
    const lines = parseSrtOrVtt(rawText);
    if (!lines || lines.length === 0) {
      uploadParseErrorEl.textContent =
        'No timestamped subtitle lines were recognized. Please upload a valid .srt or .vtt file.';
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

  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      await handleSubtitleContent(text, 'upload');
    } catch {
      uploadParseErrorEl.textContent = 'Could not read the selected file.';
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
    showUploadFallback(
      'Upload a different .srt or .vtt file to replace the cached transcript for this episode.',
      'Replace episode subtitles'
    );
  });

  stopCountSelect.addEventListener('change', async () => {
    targetCount = Number(stopCountSelect.value) || 10;
    await setSetting('autoStopCount', targetCount);
    if (transcript) {
      resetProgressUI();
      await runAnalysisOnTranscript(transcript);
    }
  });

  repickBtn.addEventListener('click', async () => {
    if (!transcript) return;
    resetProgressUI();
    await runAnalysisOnTranscript(transcript);
  });

  previewListEl.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;
    const idx = Number(btn.dataset.index);
    const stop = previewStops[idx];
    if (!stop) return;

    if (action === 'mark-known') {
      await markWordKnown(stop.hanzi);
      previewStops.splice(idx, 1);
      if (episodeStats) {
        episodeStats.knownCount += 1;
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
    const [savedVideo, savedCount, savedSpacing, cachedTr] = await Promise.all([
      getVideo(videoId),
      getSetting('autoStopCount', 10),
      getSetting('minSpacingSeconds', 90),
      getTranscript(videoId),
    ]);
    if (destroyed) return;

    targetCount = Number(savedCount) || 10;
    minSpacingSeconds = Number(savedSpacing) || 90;
    if ([5, 8, 10, 15, 20].includes(targetCount)) {
      stopCountSelect.value = String(targetCount);
    }

    video = savedVideo || {
      id: videoId,
      title: `YouTube Video (${videoId})`,
      thumbnailUrl: `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`,
    };
    titleEl.textContent = video.title;
    subtitleMetaEl.textContent = video.title;

    if (cachedTr?.lines?.length > 0) {
      await runAnalysisOnTranscript(cachedTr);
      return;
    }

    // Fetch Chinese transcript from /api/transcript
    showOnly('progress');
    setStepState('transcript', 'active', 'Fetching Chinese captions from YouTube…');

    try {
      const resp = await fetch(`/api/transcript?videoId=${encodeURIComponent(videoId)}`);
      const payload = await resp.json().catch(() => ({}));
      if (destroyed) return;

      if (payload?.title && payload.title !== video.title) {
        video = await saveVideo({ ...video, title: payload.title });
        if (!destroyed) {
          titleEl.textContent = video.title;
          subtitleMetaEl.textContent = video.title;
        }
      }

      if (!resp.ok || !Array.isArray(payload.lines) || payload.lines.length === 0) {
        transcriptError =
          payload?.error ||
          'No Chinese captions were found on YouTube for this video. Upload an .srt or .vtt file instead.';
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
        'Could not reach the transcript service right now. You can upload an .srt or .vtt file instead.'
      );
    }
  }

  init();

  return {
    destroy() {
      destroyed = true;
      unsubTheme();
    },
  };
}
