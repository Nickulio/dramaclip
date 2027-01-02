import { openLineCard } from '../components/lineCard.js';
import { createTranscriptPanel } from '../components/transcriptPanel.js';
import { pinyinItems, toPinyin } from '../pinyin.js';
import {
  deleteClip,
  getKnownWordsSet,
  getSetting,
  getTranscript,
  getVideo,
  listClipsForVideo,
  listReviewDeck,
  saveClip,
  saveVideo,
  saveVideoProgress,
  setSetting,
} from '../db.js';
import { prepareAnswerCheck } from '../answerCheck.js';
import { openClipModal } from '../components/clipModal.js';
import { openPauseQuizModal } from '../components/pauseQuizModal.js';
import { openRecapCard } from '../components/recapCard.js';
import { openQuizModal } from '../components/quizModal.js';
import { holdFocus } from '../focus.js';
import { icon } from '../icons.js';
import { pauseBetween, stepLine } from '../lineStep.js';
import { stopTiming } from '../retimeStops.js';
import { mergeOcrLines } from '../ocrLines.js';
import { countDown, creditsStart, episodeAfter, sumUp } from '../recap.js';
import { episodeTag, findEpisode, listSeries, nameOfWayBack, openEpisode, openIfReady } from '../series.js';
import { describeCount } from '../spacing.js';
import { addToLog } from '../studyLog.js';
import { textBetween } from '../subtitles.js';
import { keepImprovingTiming } from '../timing.js';
import { getTheme, onThemeChange, toggleTheme } from '../theme.js';
import { escapeHtml, formatTime, gradeLabel } from '../utils.js';
import { createYouTubeController, YT_STATE } from '../youtube.js';

const POLL_INTERVAL_MS = 250;
const BAR_IDLE_MS = 3000; // full screen: how long a bar stays after the last movement
const BAR_LEAVE_MS = 500; // full screen: how long a bar stays after the pointer moves off it
const EDGE_ZONE_PX = 110; // full screen: how close to an edge brings its bar in
const STALL_MS = 3000;
const START_WAIT_MS = 4000;
const HELP_WAIT_MS = 10000;
const STARTED_AFTER_SECONDS = 5;
const LOG_EVERY_SECONDS = 20;
const BUFFERING_SIGN_MS = 700;
const HOVER_REST_MS = 150;
const YOUTUBE_ICON_MS = 4500;
const CENTER_REACH_PX = 48;
const NEXT_EPISODE_SECONDS = 10;
const EPISODE_OVER = 'That was the episode.';
const DEFAULT_INTRO_SKIP_SECONDS = 90;
const LISTENING_GAP_OPTIONS = [30, 45, 60, 90];
const zhWordSegmenter =
  typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter('zh', { granularity: 'word' })
    : null;

/** Better times for some lines arrive every few seconds. Their pinyin stays the same, so work it out once. */
const pinyinCache = new Map();
function pinyinOf(text) {
  if (!pinyinCache.has(text)) pinyinCache.set(text, pinyinItems(text));
  return pinyinCache.get(text);
}

/**
 * Build strictly non-overlapping display subtitle segments with accurate full-line pinyin.
 * On burned-in OCR episodes (`lockToCards: true`), keep each subtitle card 1-to-1 so
 * pinyin appears and vanishes at the EXACT same moment as the burned-in Chinese card.
 */
function buildDisplaySubtitleSegments(lines, { lockToCards = false, maxChars = 14 } = {}) {
  if (!Array.isArray(lines) || lines.length === 0) return [];
  const segments = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const rawText = String(line?.text || '').trim();
    if (!rawText) continue;

    const start = Math.max(0, Number(line.start) || 0);
    const rawEnd = start + Math.max(0.25, Number(line.dur) || 2.0);
    const nextStart = i + 1 < lines.length ? Number(lines[i + 1]?.start) : Infinity;
    const end = Math.max(start + 0.2, Math.min(rawEnd, nextStart));

    // Compute pinyin across the FULL line so tone sandhi and polyphones stay exact
    const pyItems = pinyinOf(rawText);
    const fullChars = pyItems.map((it) => ({
      ch: it.origin || '',
      py: it.isZh ? it.pinyin || '' : it.origin || '',
      isZh: Boolean(it.isZh),
    }));

    function slicePinyin(startIdx, endIdx) {
      let offset = 0;
      const pyTokens = [];
      for (const item of fullChars) {
        const itemStart = offset;
        offset += item.ch.length;
        if (itemStart >= startIdx && itemStart < endIdx) {
          if (item.isZh) {
            pyTokens.push(item.py);
          } else if (/[0-9A-Za-z]/.test(item.ch)) {
            const last = pyTokens[pyTokens.length - 1];
            if (last && /^[0-9A-Za-z]+$/.test(last)) {
              pyTokens[pyTokens.length - 1] = last + item.ch;
            } else {
              pyTokens.push(item.ch);
            }
          }
        }
      }
      return pyTokens.join(' ');
    }

    if (lockToCards) {
      segments.push({
        start: Number(start.toFixed(3)),
        end: Number(end.toFixed(3)),
        text: rawText,
        pinyin: slicePinyin(0, rawText.length),
      });
      continue;
    }

    const rawParts = rawText
      .split(/[\s，,。！？；、]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    const chunks = [];
    for (const part of rawParts) {
      if (part.length <= maxChars) {
        chunks.push(part);
        continue;
      }
      const tokens = zhWordSegmenter
        ? [...zhWordSegmenter.segment(part)].map((seg) => seg.segment)
        : [...part];
      let cur = '';
      for (const tok of tokens) {
        if (cur && (cur + tok).length > maxChars) {
          chunks.push(cur);
          cur = tok;
        } else {
          cur += tok;
        }
      }
      if (cur) chunks.push(cur);
    }

    if (chunks.length === 0) continue;

    const totalWeight = chunks.reduce((sum, ch) => sum + Math.max(1, ch.length), 0);
    let cursor = start;
    let searchFrom = 0;

    for (const chunkText of chunks) {
      const idx = rawText.indexOf(chunkText, searchFrom);
      const startIdx = idx >= 0 ? idx : searchFrom;
      const endIdx = startIdx + chunkText.length;
      searchFrom = Math.max(searchFrom, endIdx);

      const share = (end - start) * (Math.max(1, chunkText.length) / totalWeight);
      const segStart = Number(cursor.toFixed(3));
      const segEnd = Number((cursor + share).toFixed(3));
      cursor += share;

      segments.push({
        start: segStart,
        end: segEnd,
        text: chunkText,
        pinyin: slicePinyin(startIdx, endIdx),
      });
    }
  }

  return segments;
}

function countHanziChars(text) {
  return (String(text || '').match(/[\u4e00-\u9fff]/g) || []).length;
}

/**
 * Build an in-memory Listening Mode schedule combining saved episode phrase stops
 * with dialogue checkpoints roughly every `gapSeconds` so learners get frequent
 * ear-first checks without polluting saved Reading stops or Review deck.
 */
function buildListeningStops(transcriptLines, savedClips, introWindows, gapSeconds = 45) {
  const gap = Math.max(25, Math.min(180, Number(gapSeconds) || 45));
  const base = Array.isArray(savedClips) ? [...savedClips] : [];
  if (!Array.isArray(transcriptLines) || transcriptLines.length < 8) {
    return base.sort((a, b) => a.timestamp - b.timestamp);
  }

  const introEnd = introWindows?.[0]?.end ? Math.max(0, introWindows[0].end) : 95;
  const stops = base.map((c) => ({ ...c }));

  function isTooClose(t) {
    return stops.some((s) => Math.abs((s.timestamp || 0) - t) < gap);
  }

  function prevStopBefore(t) {
    let best = introEnd;
    for (const s of stops) {
      if ((s.timestamp || 0) <= t && (s.timestamp || 0) > best) {
        best = s.timestamp;
      }
    }
    return best;
  }

  for (let i = 0; i < transcriptLines.length; i++) {
    const line = transcriptLines[i];
    const text = String(line?.text || '').trim();
    const nextStart = Number(transcriptLines[i + 1]?.start ?? Infinity);
    const { lineStart: start, lineEnd: end, stopTimestamp: stopTime } = stopTiming(line, nextStart);

    if (start < introEnd + 2) continue;
    if (countHanziChars(text) < 5) continue;
    if (isTooClose(stopTime)) continue;
    const sinceLastStop = stopTime - prevStopBefore(stopTime);
    if (sinceLastStop < gap) continue;
    // Prefer a natural pause in the talk, but never wait more than 12s for one
    if (nextStart - end < 0.6 && sinceLastStop < gap + 12) continue;

    let contextPrevLine = '';
    let contextPrevLineStart = null;
    if (i > 0) {
      const prev = transcriptLines[i - 1];
      const prevText = String(prev?.text || '').trim();
      const prevStart = Number(prev?.start) || 0;
      if (prevText && prevText !== text && start - prevStart <= 20) {
        contextPrevLine = prevText;
        contextPrevLineStart = prevStart;
      }
    }

    stops.push({
      id: `listen-${Math.round(stopTime * 10)}-${i}`,
      videoId: base[0]?.videoId || '',
      type: 'phrase',
      autoGenerated: true,
      isListeningCheckpoint: true,
      hanzi: text,
      pinyin: toPinyin(text),
      meaning: '',
      sentence: text,
      contextPrevLine,
      contextPrevLineStart,
      lineStart: start,
      lineEnd: end,
      timestamp: stopTime,
    });
  }

  return stops.sort((a, b) => a.timestamp - b.timestamp);
}
const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5];
const SUBTITLE_SIZES = { small: 'S', medium: 'M', large: 'L' };
const SUBTITLE_BACKS = { solid: 'Solid', light: 'Light', none: 'None' };

function normalizePlaybackRate(val) {
  const n = Number(val);
  return SPEEDS.includes(n) ? n : 1;
}

/**
 * Detect at most ONE opening intro window (theme song / credits gap) from episode transcript lines.
 * Strictly bounded to the opening minutes so Skip Intro never lingers mid-episode.
 */
function detectIntroWindows(lines) {
  if (!Array.isArray(lines) || lines.length === 0) return [];

  // Case 1: Intro starts at 0:00 and first dialogue begins between 0:45 and 4:00
  const firstStart = Number(lines[0]?.start) || 0;
  if (firstStart >= 45 && firstStart <= 240) {
    return [{ start: 0, end: Math.max(0, firstStart - 0.5) }];
  }

  // Case 2: Cold open followed by a single opening theme song gap (>= 55s silence) starting before 3:30
  for (let i = 0; i < lines.length - 1; i++) {
    const curEnd = (Number(lines[i].start) || 0) + Math.max(1, Number(lines[i].dur) || 2.5);
    const nextStart = Number(lines[i + 1].start) || 0;
    if (curEnd > 210) break;
    const gap = nextStart - curEnd;
    if (gap >= 55 && gap <= 210 && nextStart <= 340) {
      return [{ start: curEnd, end: Math.max(curEnd, nextStart - 0.5) }];
    }
  }

  return [];
}

/** Going on to the next episode stays in full screen. */
let staysFullscreen = false;

export function renderPlayerView(container, { videoId, initialTime = null, onBack, onAnalyze, onOpenVideo }) {
  let video = null;
  let clips = [];
  let episodePhrases = new Map(); // what each phrase of the episode means there, the known ones too
  let listeningStops = [];
  let listeningGapSeconds = 45;
  let transcriptLines = [];
  let englishLines = []; // of the same scenes, when the series comes with them
  let displaySubtitleSegments = [];
  let transcriptSource = null;
  let introWindows = [];
  let manualSkipDismissed = false;
  let ytController = null;
  let playerLoad = null; // aborting it takes the player away, loaded or not
  let isSetUp = false; // the episode's own settings and phrases are in
  let quizMode = true;
  let studyMode = 'reading'; // 'reading' | 'listening'
  let savedReadingEnCC = true;
  let savedReadingSoftZh = true;
  let savedReadingBurnedZh = false;
  let savedReadingSoftPy = false;
  let savedReadingBurnedPy = true;
  let englishCCEnabled = true;
  let englishCCKey = 'ytEnglishCCEnabled'; // the setting it is saved in
  let pinyinSubsEnabled = false;
  let chineseSubsEnabled = true;
  let subtitleSyncOffset = 0;
  let subtitlePosition = 'center'; // 'top' | 'center' | 'low'
  let ipadMode = false;
  let playerMuted = false;
  let playerVolume = 100;
  let lastNonZeroVolume = 100;
  let playbackRatePref = 1;
  let ccMenuOpen = false;
  let isFullscreen = false;
  let isScrubbing = false;
  let quizMarksHtml = '';
  let videoCovered = true;
  let lastRawTime = -1;
  let watchedSeconds = 0; // on this visit, with the picture moving
  let unloggedSeconds = 0;
  let lastAdvanceAt = 0;
  let isPlayingState = false;
  let drawerOpen = false;
  let drawerOpenedAt = 0;
  let pollTimer = null;
  let barTimer = null;
  let activeModal = null;
  let activeReplay = null; // { start, end, onDone, forceCC, restoreState, seekIssuedAt, seenBeforeEnd }
  let pendingSeek = null; // { target, expiresAt }
  const quietClipIds = new Set(); // asked already, and going back a line does not ask them again
  let autoPauseLines = false;
  let hoverPause = false;
  let pausedBy = null; // 'line' or 'hover' when the app paused and not the learner
  let heldLine = null; // the line it paused after: its subtitle stays up
  let skipPausesUntil = 0; // after a jump, the line before it may still be ending
  let toggledAt = 0;
  let stopImproving = null;
  let clipsListHtml = '';

  // Track quiz triggers: once per pass, reset when user seeks back past a clip
  const triggeredClipIds = new Set();
  let lastPolledTime = 0;
  let currentTimeDisplay = 0;
  let lastSavedProgressAt = 0;
  let lastSubtitleText = '';
  let destroyed = false;

  const themeIcon = () => (getTheme() === 'dark' ? icon('sun', 17) : icon('moon', 17));
  const themeTooltip = () =>
    getTheme() === 'dark' ? 'Switch to light paper' : 'Switch to dark paper';

  container.innerHTML = `
    <div class="immersive-shell is-loading" id="immersive-shell" data-sub-pos="center">
      <!-- Full-viewport edge-to-edge YouTube stage (no native YouTube fullscreen) -->
      <div class="immersive-video-stage">
        <!-- YouTube is far wider than this frame, so its title, share and logo land outside. The picture and captions stay. -->
        <div class="yt-frame">
          <div id="yt-holder"></div>
          <svg id="center-state" class="center-state" viewBox="0 0 24 24" aria-hidden="true" hidden><circle cx="12" cy="12" r="12" /><path class="center-play" d="M8 6.7v10.6L18.1 12z" /><path class="center-pause" d="M7.8 6.8h2.6v10.4H7.8zM13.6 6.8h2.6v10.4h-2.6z" /></svg>
          <div id="buffering-sign" class="buffering-sign" role="status" hidden><svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="8" /></svg>Loading…</div>
          <button type="button" id="video-poster" class="video-poster">
            <img id="video-poster-img" alt="" />
            <span class="btn btn-primary video-poster-cta">
              ${icon('play', 18)}
              <span id="video-poster-label">Loading…</span>
            </span>
          </button>
        </div>
        <div id="yt-player-fallback" class="yt-player-fallback" hidden></div>
      </div>

      <!-- Comes up when the video has been loading for a while. YouTube stays visible behind it, in case it is asking for something -->
      <div id="playback-help" class="playback-help paper-sheet" role="status" hidden></div>

      <!-- Sits over the video once it has started, so YouTube never sees the pointer and shows none of its own buttons -->
      <div id="video-cover" class="video-cover" hidden></div>

      <!-- Top bar: always there, except in full screen where it slides in near the top edge -->
      <header class="immersive-topbar" id="immersive-topbar">
        <div class="player-header-left">
          <button type="button" id="back-home-btn" class="btn btn-ghost btn-sm btn-back" >
            ${icon('arrow-left', 16)}
            <span id="back-home-label">Library</span>
          </button>
          <h1 id="player-video-title" class="player-title">Loading episode…</h1>
        </div>

        <div class="player-header-controls">
          <div class="cc-menu-wrap">
            <button
              type="button"
              id="cc-menu-btn"
              class="quiz-toggle is-on"
              aria-expanded="false"
              aria-controls="cc-popover"
              title="Subtitle &amp; caption options"
            >
              ${icon('captions', 16)}
              <span id="cc-btn-label" class="toggle-text">CC: EN</span>
            </button>

            <div id="cc-popover" class="cc-popover paper-sheet" role="group" aria-label="Captions and subtitles" hidden>
              <div class="cc-popover-head">
                <span>Subtitles &amp; CC</span>
                <button type="button" id="cc-popover-close" class="icon-btn cc-popover-close-btn" aria-label="Close caption menu">
                  ${icon('x', 15)}
                </button>
              </div>

              <div class="cc-mode-row">
                <span class="cc-pos-label">Watch mode</span>
                <div class="cc-pos-group" role="group" aria-label="Study watch mode">
                  <button type="button" class="cc-pos-btn is-active" data-watch-mode-btn="reading" aria-pressed="true">Reading</button>
                  <button type="button" class="cc-pos-btn" data-watch-mode-btn="listening" aria-pressed="false">Listening</button>
                  <button type="button" class="cc-pos-btn" data-watch-mode-btn="watching" aria-pressed="false">Just watch</button>
                </div>
              </div>

              <div id="cc-listen-gap-row" class="cc-pos-row" hidden>
                <span class="cc-pos-label">Quiz every</span>
                <div class="cc-pos-group" role="group" aria-label="Listening quiz frequency">
                  ${LISTENING_GAP_OPTIONS.map(
                    (sec) =>
                      `<button type="button" class="cc-pos-btn ${sec === 45 ? 'is-active' : ''}" data-listen-gap-btn="${sec}" aria-pressed="${sec === 45 ? 'true' : 'false'}">${sec}s</button>`
                  ).join('')}
                </div>
              </div>

              <button type="button" id="toggle-en-cc" class="cc-option-row" role="switch" aria-checked="true">
                <div class="cc-option-text">
                  <span class="cc-option-title">English CC</span>
                  <span class="cc-option-desc">YouTube captions on the video</span>
                </div>
                <span id="en-cc-state" class="cc-state-pill is-on">ON</span>
              </button>

              <button type="button" id="toggle-py-subs" class="cc-option-row" role="switch" aria-checked="false">
                <div class="cc-option-text">
                  <span class="cc-option-title">Pinyin overlay</span>
                  <span id="py-subs-desc" class="cc-option-desc">Synced pinyin matching what&rsquo;s spoken</span>
                </div>
                <span id="py-subs-state" class="cc-state-pill">OFF</span>
              </button>

              <button type="button" id="toggle-zh-subs" class="cc-option-row" role="switch" aria-checked="false">
                <div class="cc-option-text">
                  <span class="cc-option-title">Chinese overlay</span>
                  <span id="zh-subs-desc" class="cc-option-desc">Dramaclip synced Chinese text</span>
                </div>
                <span id="zh-subs-state" class="cc-state-pill">OFF</span>
              </button>

              <div class="cc-pos-row">
                <span class="cc-pos-label">Pause</span>
                <div class="cc-pos-group" role="group" aria-label="When to pause">
                  <button type="button" class="cc-pos-btn" data-pause-setting="autoPauseLines" aria-pressed="false" title="Pause at the end of every line, until you press Space or play">After each line</button>
                  <button type="button" class="cc-pos-btn hover-pause-btn" data-pause-setting="hoverPause" aria-pressed="false" title="Pause while the mouse rests on the subtitle">On hover</button>
                </div>
              </div>

              <div class="cc-pos-row">
                <span class="cc-pos-label">Overlay position</span>
                <div class="cc-pos-group" role="group" aria-label="Subtitle overlay position">
                  <button type="button" class="cc-pos-btn" data-sub-pos-btn="top" aria-pressed="false">Top</button>
                  <button type="button" class="cc-pos-btn is-active" data-sub-pos-btn="center" aria-pressed="true">Center</button>
                  <button type="button" class="cc-pos-btn" data-sub-pos-btn="low" aria-pressed="false">Low</button>
                </div>
              </div>

              <div class="cc-pos-row">
                <span class="cc-pos-label">Overlay size</span>
                <div class="cc-pos-group" role="group" aria-label="Subtitle overlay size">
                  ${Object.entries(SUBTITLE_SIZES)
                    .map(([id, label]) => `<button type="button" class="cc-pos-btn" data-sub-size="${id}" aria-label="${id}" aria-pressed="false">${label}</button>`)
                    .join('')}
                </div>
              </div>

              <div class="cc-pos-row">
                <span class="cc-pos-label">Background</span>
                <div class="cc-pos-group" role="group" aria-label="Background behind the overlay">
                  ${Object.entries(SUBTITLE_BACKS)
                    .map(([id, label]) => `<button type="button" class="cc-pos-btn" data-sub-back="${id}" aria-pressed="false">${label}</button>`)
                    .join('')}
                </div>
              </div>

              <div class="cc-pos-row">
                <span class="cc-pos-label">Timing sync</span>
                <div class="cc-pos-group" role="group" aria-label="Fine subtitle timing sync offset">
                  <button type="button" class="cc-pos-btn" id="sync-minus-btn" aria-label="Show 0.1s earlier">-0.1s</button>
                  <button type="button" class="cc-pos-btn is-active" id="sync-value-btn" title="Tap to reset sync to 0.0s">0.0s</button>
                  <button type="button" class="cc-pos-btn" id="sync-plus-btn" aria-label="Show 0.1s later">+0.1s</button>
                </div>
              </div>

              <div id="cc-no-subs-cta" class="cc-no-subs-cta" hidden>
                <span class="muted-small">No Chinese subtitles saved for this episode yet.</span>
                <button type="button" id="cc-analyze-btn" class="btn btn-secondary btn-sm btn-block">
                  ${icon('captions', 14)}
                  <span>Read burned-in or add subtitles</span>
                </button>
              </div>
            </div>
          </div>

          <button
            type="button"
            id="quiz-mode-toggle"
            class="quiz-toggle is-on"
            role="switch"
            aria-checked="true"
            title="Pause automatically at saved words"
          >
            ${icon('book-open', 16)}
            <span class="quiz-toggle-label">Quiz: <span class="quiz-toggle-state">ON</span></span>
          </button>

          <button type="button" id="open-drawer-btn" class="btn btn-secondary btn-sm">
            ${icon('list', 16)}
            <span id="drawer-btn-label">Phrases</span>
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

      <!-- Synced Chinese subtitle line at the bottom (toggleable) -->
      <div id="subtitle-overlay" class="subtitle-overlay" hidden>
        <button type="button" id="subtitle-line-btn" class="subtitle-line" lang="zh-CN" title="Tap a word for its meaning"></button>
      </div>

      <!-- Quiet flat cinema-ink Skip Intro button (stays accessible during intro even when controls fade) -->
      <button
        type="button"
        id="skip-intro-btn"
        class="skip-intro-btn"
        hidden
      >
        <span>Skip Intro</span>
        <span id="skip-intro-meta" class="skip-intro-meta"></span>
        ${icon('skip-forward', 15)}
      </button>

      <!-- Comes up with the closing credits -->
      <div id="recap-prompt" class="recap-prompt paper-sheet" role="region" aria-label="End of the episode" hidden>
        <span id="recap-prompt-text"></span>
        <div class="recap-prompt-actions">
          <button type="button" class="btn btn-secondary btn-sm" data-recap="open">Recap</button>
          <button type="button" class="btn btn-primary btn-sm" data-recap="next">Next episode</button>
          <button type="button" class="btn btn-ghost btn-sm" data-recap="dismiss">Not now</button>
        </div>
      </div>

      <!-- Bottom playback & next-stop status bar: always there, except in full screen where it slides in near the bottom edge -->
      <footer class="immersive-bottombar" id="immersive-bottombar">
        <div class="episode-progress" id="episode-progress">
          <div class="episode-progress-track">
            <div class="episode-progress-fill" id="episode-progress-fill"></div>
            <div id="quiz-marks" aria-hidden="true"></div>
          </div>
          <div class="episode-progress-thumb" id="episode-progress-thumb"></div>
          <span class="episode-progress-tip" id="episode-progress-tip" aria-hidden="true" hidden></span>
          <!-- For the keyboard and screen readers. The pointer is handled on the whole strip. -->
          <input type="range" id="episode-progress-input" min="0" max="0" step="1" value="0" aria-label="Position in the episode" />
        </div>
        <div class="status-left">
          <div class="seek-controls" role="group" aria-label="Playback controls">
            <button type="button" id="play-pause-btn" class="btn btn-secondary btn-sm play-pause-btn" aria-label="Play video" title="Play / Pause (Space)">
              ${icon('play', 15)}
            </button>
            <button type="button" id="prev-line-btn" class="btn btn-ghost btn-sm line-step-btn" aria-label="Previous line" title="Previous line ([)">
              ${icon('chevron-left', 18)}
            </button>
            <button type="button" id="replay-sentence-btn" class="btn btn-ghost btn-sm replay-sentence-btn" aria-label="Replay the last line" title="Replay the last line (R)">
              ${icon('repeat', 16)}
            </button>
            <button type="button" id="next-line-btn" class="btn btn-ghost btn-sm line-step-btn" aria-label="Next line" title="Next line (])">
              ${icon('chevron-right', 18)}
            </button>
            <button type="button" id="seek-back-10-btn" class="btn btn-ghost btn-sm seek-step-btn" aria-label="Rewind 10 seconds" title="Back 10 seconds (Left arrow)">
              ${icon('rotate-ccw', 15)}
              <span>10s</span>
            </button>
            <button type="button" id="seek-fwd-10-btn" class="btn btn-ghost btn-sm seek-step-btn" aria-label="Skip forward 10 seconds" title="Forward 10 seconds (Right arrow)">
              <span>10s</span>
              ${icon('rotate-cw', 15)}
            </button>
          </div>
          <div class="volume-control" role="group" aria-label="Volume controls">
            <button
              type="button"
              id="mute-toggle-btn"
              class="btn btn-ghost btn-sm mute-toggle-btn"
              aria-label="Mute video"
              aria-pressed="false"
              title="Mute / Unmute (M)"
            >
              ${icon('volume', 16)}
            </button>
            <div class="volume-slider-wrap">
              <div class="volume-slider-track" aria-hidden="true">
                <div id="volume-slider-fill" class="volume-slider-fill" style="width: 100%"></div>
              </div>
              <input
                id="volume-slider"
                class="volume-slider"
                type="range"
                min="0"
                max="100"
                step="5"
                value="100"
                aria-label="Volume"
              />
            </div>
          </div>
          <div class="speed-menu-wrap">
            <button type="button" id="speed-btn" class="btn btn-ghost btn-sm speed-cycle-btn" aria-haspopup="true" aria-expanded="false" title="Playback speed">
              <span id="speed-label">1×</span>
            </button>
            <div id="speed-menu" class="speed-menu" role="group" aria-label="Playback speed" hidden>
              ${SPEEDS.map((rate) => `<button type="button" class="speed-option" data-speed="${rate}" aria-pressed="false">${rate}×</button>`).join('')}
            </div>
          </div>
          <span class="time-readout"><span id="current-time-readout">0:00</span><span id="total-time-readout" class="time-total"></span></span>
        </div>
        <div class="status-right">
          <div class="replay-controls" id="replay-controls" hidden>
            <span id="replay-label" class="replay-label" aria-live="polite"></span>
            <button type="button" id="replay-return-btn" class="btn btn-primary btn-sm">
              ${icon('arrow-left', 15)}
              <span>Back to card</span>
            </button>
          </div>
          <button type="button" id="jump-next-quiz-btn" class="btn btn-secondary btn-sm" hidden title="Jump straight to the next quiz line">
            ${icon('skip-forward', 14)}
            <span>Next quiz</span>
            <span id="jump-next-quiz-time" class="next-quiz-time"></span>
          </button>
          <button type="button" id="fullscreen-btn" class="btn btn-ghost btn-sm fullscreen-btn" aria-label="Full screen" title="Full screen (F)">
            ${icon('maximize', 16)}
          </button>
        </div>
      </footer>

      <!-- Slide-over Paper Stops Drawer -->
      <div id="stops-drawer-backdrop" class="drawer-backdrop" hidden>
        <aside class="stops-drawer paper-sheet" aria-label="Phrases and transcript">
          <div class="drawer-header">
            <div>
              <h2 class="modal-title">Study this episode</h2>
              <span id="drawer-subtitle" class="modal-subtitle">No phrases yet</span>
            </div>
            <button type="button" id="close-drawer-btn" class="icon-btn" aria-label="Close">
              ${icon('x', 18)}
            </button>
          </div>

          <div class="filter-tabs drawer-tabs" role="tablist" aria-label="What to show">
            <button type="button" class="filter-tab is-active" role="tab" aria-selected="true" data-drawer-tab="phrases">Phrases</button>
            <button type="button" class="filter-tab" role="tab" aria-selected="false" data-drawer-tab="transcript">Transcript</button>
          </div>

          <div class="drawer-toolbar" data-drawer-page="phrases">
            <button type="button" id="drawer-analyze-btn" class="btn btn-secondary btn-sm">
              ${icon('sliders', 15)}
              <span>Words &amp; Subtitles</span>
            </button>
            <button type="button" id="drawer-manual-clip-btn" class="btn btn-ghost btn-sm">
              ${icon('plus', 15)}
              <span>Add manual clip</span>
            </button>
          </div>

          <div id="clips-list" class="clips-list drawer-clips-list" data-drawer-page="phrases"></div>
          <div id="drawer-transcript" class="drawer-transcript" data-drawer-page="transcript" hidden>
            <button type="button" id="side-transcript-btn" class="btn btn-secondary btn-sm side-transcript-btn">
              ${icon('panel-right', 15)}
              <span>Keep it beside the video</span>
            </button>
            <div id="transcript-panel" class="transcript-panel"></div>
          </div>
        </aside>
      </div>

      <!-- On a wide screen the transcript can stay open here, and the video makes room for it -->
      <aside id="side-transcript" class="side-transcript" aria-label="Transcript" hidden>
        <div class="side-transcript-head">
          <h2 class="modal-title">Transcript</h2>
          <button type="button" id="side-transcript-close" class="icon-btn" aria-label="Close the transcript">${icon('x', 17)}</button>
        </div>
      </aside>
    </div>
  `;

  const shellEl = container.querySelector('#immersive-shell');
  const backBtn = container.querySelector('#back-home-btn');
  const titleEl = container.querySelector('#player-video-title');
  const ccMenuBtn = container.querySelector('#cc-menu-btn');
  const ccBtnLabel = container.querySelector('#cc-btn-label');
  const ccPopover = container.querySelector('#cc-popover');
  const ccPopoverClose = container.querySelector('#cc-popover-close');
  const toggleEnCCBtn = container.querySelector('#toggle-en-cc');
  const enCCStateEl = container.querySelector('#en-cc-state');
  const togglePySubsBtn = container.querySelector('#toggle-py-subs');
  const pySubsDescEl = container.querySelector('#py-subs-desc');
  const pySubsStateEl = container.querySelector('#py-subs-state');
  const toggleZhSubsBtn = container.querySelector('#toggle-zh-subs');
  const zhSubsDescEl = container.querySelector('#zh-subs-desc');
  const zhSubsStateEl = container.querySelector('#zh-subs-state');
  const ccNoSubsCta = container.querySelector('#cc-no-subs-cta');
  const ccAnalyzeBtn = container.querySelector('#cc-analyze-btn');
  const quizToggleBtn = container.querySelector('#quiz-mode-toggle');
  const openDrawerBtn = container.querySelector('#open-drawer-btn');
  const drawerBtnLabel = container.querySelector('#drawer-btn-label');
  const themeBtn = container.querySelector('#theme-toggle-btn');

  const topBarEl = container.querySelector('#immersive-topbar');
  const bottomBarEl = container.querySelector('#immersive-bottombar');
  const fullscreenBtn = container.querySelector('#fullscreen-btn');
  const replayControlsEl = container.querySelector('#replay-controls');
  const replayLabelEl = container.querySelector('#replay-label');
  const replayReturnBtn = container.querySelector('#replay-return-btn');
  const videoCoverEl = container.querySelector('#video-cover');
  const ytHolderEl = container.querySelector('#yt-holder');
  const centerStateEl = container.querySelector('#center-state');
  const posterEl = container.querySelector('#video-poster');
  const posterImg = container.querySelector('#video-poster-img');
  const posterLabel = container.querySelector('#video-poster-label');
  const subtitleOverlayEl = container.querySelector('#subtitle-overlay');
  const speedBtn = container.querySelector('#speed-btn');
  const speedMenu = container.querySelector('#speed-menu');
  const subtitleLineBtn = container.querySelector('#subtitle-line-btn');
  const skipIntroBtn = container.querySelector('#skip-intro-btn');
  const skipIntroMeta = container.querySelector('#skip-intro-meta');
  const playPauseBtn = container.querySelector('#play-pause-btn');
  const seekBack10Btn = container.querySelector('#seek-back-10-btn');
  const seekFwd10Btn = container.querySelector('#seek-fwd-10-btn');
  const timeReadoutEl = container.querySelector('#current-time-readout');
  const totalTimeEl = container.querySelector('#total-time-readout');
  const progressEl = container.querySelector('#episode-progress');
  const progressFill = container.querySelector('#episode-progress-fill');
  const progressThumb = container.querySelector('#episode-progress-thumb');
  const progressTip = container.querySelector('#episode-progress-tip');
  const progressInput = container.querySelector('#episode-progress-input');
  const quizMarksEl = container.querySelector('#quiz-marks');
  const jumpNextQuizBtn = container.querySelector('#jump-next-quiz-btn');
  const jumpNextQuizTime = container.querySelector('#jump-next-quiz-time');
  const ytFallbackEl = container.querySelector('#yt-player-fallback');
  const playbackHelpEl = container.querySelector('#playback-help');
  const bufferingEl = container.querySelector('#buffering-sign');

  const drawerBackdropEl = container.querySelector('#stops-drawer-backdrop');
  const drawerSubtitleEl = container.querySelector('#drawer-subtitle');
  const closeDrawerBtn = container.querySelector('#close-drawer-btn');
  const drawerAnalyzeBtn = container.querySelector('#drawer-analyze-btn');
  const drawerManualClipBtn = container.querySelector('#drawer-manual-clip-btn');
  const clipsListEl = container.querySelector('#clips-list');

  function syncThemeButton() {
    const tip = themeTooltip();
    themeBtn.innerHTML = themeIcon();
    themeBtn.setAttribute('aria-label', tip);
    themeBtn.setAttribute('title', tip);
  }

  const unsubTheme = onThemeChange(syncThemeButton);

  themeBtn.addEventListener('click', toggleTheme);

  // --- Bars and Full Screen ---
  // Both bars stay put and the video sits between them. Full screen hides both and gives the video the
  // whole window; a bar slides back in while the pointer is near its edge, or after a tap on the video.

  const isAppleTouch =
    /iP(ad|hone|od)/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

  // iPadOS leaves its own full screen on a downward swipe, which would throw you out mid-character when writing
  const canUseNativeFullscreen = Boolean(document.documentElement.requestFullscreen) && !isAppleTouch;

  // The bars wrap to two rows on narrow screens, so measure them instead of guessing
  function measureBars() {
    document.documentElement.style.setProperty('--bar-t', `${topBarEl.offsetHeight}px`);
    document.documentElement.style.setProperty('--bar-b', `${bottomBarEl.offsetHeight}px`);
  }
  const barObserver = new ResizeObserver(measureBars);
  barObserver.observe(topBarEl);
  barObserver.observe(bottomBarEl);
  measureBars();

  // A mouse resting on a bar, or dragging one of its sliders, keeps the bars open. A finger leaves
  // its last spot "hovered" after it lifts, so touch goes by the timer alone.
  let hasMouse = false;
  let isDragging = false;
  let isNearEdge = false;
  const isUsingBar = () =>
    hasMouse && (isDragging || topBarEl.matches(':hover') || bottomBarEl.matches(':hover'));

  function clearBarTimer() {
    if (barTimer !== null) {
      window.clearTimeout(barTimer);
      barTimer = null;
    }
  }

  function hideBarsAfter(ms) {
    clearBarTimer();
    barTimer = window.setTimeout(() => {
      barTimer = null;
      if (destroyed) return;
      if (ccMenuOpen || !speedMenu.hidden || drawerOpen || isUsingBar() || isPaused()) hideBarsAfter(BAR_LEAVE_MS);
      else hideBars();
    }, ms);
  }

  function hideBars() {
    clearBarTimer();
    shellEl.classList.remove('show-topbar', 'show-bottombar');
    syncCenterIcon();
  }

  // Paused by you, not by a quiz: both bars open and stay until the video plays again
  const isPaused = () => hasPlayed && !isPlayingState && !pausedBy && !isCardOpen();

  function showBars({ top = false, bottom = false } = {}) {
    if (!isFullscreen) return;
    if (top) shellEl.classList.add('show-topbar');
    if (bottom) shellEl.classList.add('show-bottombar');
    hideBarsAfter(BAR_IDLE_MS);
    syncCenterIcon();
  }

  const barsShowing = () =>
    shellEl.classList.contains('show-topbar') || shellEl.classList.contains('show-bottombar');

  function setFullscreen(on) {
    if (on === isFullscreen) return;
    isFullscreen = on;
    if (on) setCCMenuOpen(false);
    hideBars();
    shellEl.classList.toggle('is-fullscreen', on);
    if (on && isPaused()) showBars({ top: true, bottom: true });
    const label = on ? 'Exit full screen' : 'Full screen';
    fullscreenBtn.innerHTML = icon(on ? 'minimize' : 'maximize', 16);
    fullscreenBtn.setAttribute('aria-label', label);
    fullscreenBtn.title = `${label} (F)`;
    if (canUseNativeFullscreen) {
      // The whole page goes full screen, not just the player, so quizzes still appear on top
      if (on && !document.fullscreenElement) document.documentElement.requestFullscreen({ navigationUI: 'hide' }).catch(() => {});
      else if (!on && document.fullscreenElement) document.exitFullscreen().catch(() => {});
    }
  }

  const toggleFullscreen = () => setFullscreen(!isFullscreen);
  fullscreenBtn.addEventListener('click', toggleFullscreen);

  const handleFullscreenChange = () => {
    if (!document.fullscreenElement) setFullscreen(false);
    else if (!isFullscreen) document.exitFullscreen().catch(() => {}); // it came in after a second, quick press
  };
  document.addEventListener('fullscreenchange', handleFullscreenChange);

  shellEl.addEventListener('pointermove', (e) => {
    hasMouse = e.pointerType !== 'touch';
    if (!isFullscreen || !hasMouse || e.target.closest('.side-transcript')) return;
    isDragging = e.buttons !== 0 && barsShowing();
    const top = e.clientY <= Math.max(EDGE_ZONE_PX, topBarEl.offsetHeight + 16);
    const bottom = e.clientY >= window.innerHeight - Math.max(EDGE_ZONE_PX, bottomBarEl.offsetHeight + 16);
    const wasNearEdge = isNearEdge;
    isNearEdge = top || bottom;
    if (isNearEdge) showBars({ top, bottom });
    else if (wasNearEdge && barsShowing()) hideBarsAfter(BAR_LEAVE_MS);
  });

  const notePointerDown = (e) => {
    hasMouse = e.pointerType !== 'touch';
  };
  const notePointerUp = () => {
    isDragging = false;
  };
  shellEl.addEventListener('pointerdown', notePointerDown, true);
  shellEl.addEventListener('pointerup', notePointerUp, true);

  // Tapping or typing in a bar gives it more time
  [topBarEl, bottomBarEl].forEach((bar) => {
    ['pointerdown', 'focusin', 'input'].forEach((type) =>
      bar.addEventListener(type, () => showBars({ top: bar === topBarEl, bottom: bar === bottomBarEl })),
    );
  });

  // --- Keeping YouTube's own buttons out of sight ---
  // Our start screen, centre icon and clear cover sit over the player. All of it steps aside when YouTube
  // needs a tap of its own: a Skip button on an ad, or a message about why the video will not start.

  let hasPlayed = false;
  let playWanted = false;
  let startTimer = null;
  let youtubeShowsIcon = false;
  let iconTimer = null;
  let usesFinger = false;

  function setCovered(covered) {
    videoCovered = covered;
    videoCoverEl.hidden = !covered;
    // Or Tab walks on into YouTube's hidden buttons, and the browser scrolls the picture away to show them
    ytHolderEl.inert = covered;
    shellEl.classList.toggle('is-uncovered', !covered);
  }

  function stepAside() {
    posterEl.hidden = true;
    centerStateEl.toggleAttribute('hidden', true);
    setCovered(false);
  }

  function showPoster(label) {
    posterLabel.textContent = label;
    posterEl.hidden = false;
    centerStateEl.toggleAttribute('hidden', true);
  }

  // YouTube shows its own icon in the middle for a few seconds after each start, and keeps it up if you
  // pause right then. The rest of the time ours fills in, so there is always one and never two.
  function onIconStart() {
    youtubeShowsIcon = true;
    window.clearTimeout(iconTimer);
    iconTimer = window.setTimeout(() => {
      youtubeShowsIcon = false;
      syncCenterIcon();
    }, YOUTUBE_ICON_MS);
    syncCenterIcon();
  }

  function onIconPause() {
    window.clearTimeout(iconTimer);
    syncCenterIcon();
  }

  /** While paused, and while playing in full screen after a tap brought the bars in. */
  function syncCenterIcon() {
    const isWanted = (!isPlayingState && pausedBy !== 'hover') || (isFullscreen && usesFinger && barsShowing());
    const isShown = hasPlayed && videoCovered && posterEl.hidden && !youtubeShowsIcon && isWanted;
    centerStateEl.toggleAttribute('hidden', !isShown);
    centerStateEl.classList.toggle('is-playing', isPlayingState);
  }

  /** A finger on the icon in the middle, ours or YouTube's. */
  function isOnCenterIcon(e) {
    if (isPlayingState && !youtubeShowsIcon && !barsShowing()) return false;
    const box = centerStateEl.parentElement.getBoundingClientRect();
    const dx = e.clientX - (box.left + box.width / 2);
    const dy = e.clientY - (box.top + box.height / 2);
    return Math.hypot(dx, dy) <= CENTER_REACH_PX;
  }

  // --- When the video will not come ---

  let loadingSince = null;
  let hasFailed = false;
  let bufferingTimer = null;

  /** A player that is not there yet, or broke down, says 0:00. The learner is still where they were. */
  function timeNow() {
    const state = ytController?.getPlayerState() ?? YT_STATE.UNSTARTED;
    const isLost = hasFailed || state === YT_STATE.UNSTARTED || state === YT_STATE.CUED;
    return isLost ? currentTimeDisplay : ytController.getCurrentTime();
  }

  const isBroken = () => hasFailed || !playbackHelpEl.hidden;

  const renderPlaybackActions = () => `
    <div class="playback-actions">
      <button type="button" class="btn btn-primary btn-sm" data-retry-video>${icon('refresh-cw', 15)}<span>Try again</span></button>
      <a class="btn btn-secondary btn-sm" data-open-youtube target="_blank" rel="noopener noreferrer"
        href="https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}&t=${Math.floor(currentTimeDisplay)}s">
        ${icon('external-link', 15)}<span>Open on YouTube</span>
      </a>
    </div>`;

  /** Our own small sign, once the picture has been gone for a moment. Before the first start the poster says it. */
  function watchBuffering(isBuffering) {
    window.clearTimeout(bufferingTimer);
    bufferingEl.hidden = true;
    if (!isBuffering) return;
    bufferingTimer = window.setTimeout(() => {
      bufferingEl.hidden = !posterEl.hidden || !videoCovered || isBroken();
    }, BUFFERING_SIGN_MS);
  }

  /** An ad counts as playing, so this only speaks up when nothing at all is happening. */
  function watchForStall() {
    const isReady = Boolean(ytController?.isReady());
    const state = isReady ? ytController.getPlayerState() : YT_STATE.UNSTARTED;
    const isLoading =
      !isReady ||
      // On iPad it may simply be waiting for a tap
      state === YT_STATE.BUFFERING || (playWanted && !isAppleTouch && !hasPlayed && state !== YT_STATE.PLAYING && state !== YT_STATE.PAUSED);
    if (!isLoading || activeModal) loadingSince = null;
    else loadingSince ??= Date.now();
    const needsHelp = loadingSince !== null && Date.now() - loadingSince > HELP_WAIT_MS && ytFallbackEl.hidden;
    if (needsHelp !== playbackHelpEl.hidden) return;
    playbackHelpEl.hidden = !needsHelp;
    if (needsHelp) {
      watchBuffering(false);
      playbackHelpEl.innerHTML = `<p>The video is taking a while. It could be your connection, or YouTube itself.</p>${renderPlaybackActions()}`;
    }
  }

  // On its own clock: the player may never get as far as being ready
  const stallTimer = window.setInterval(watchForStall, 1000);

  shellEl.addEventListener('click', (e) => {
    if (e.target.closest('[data-retry-video]')) retryVideo();
  });

  function retryVideo() {
    if (!isSetUp) {
      window.location.reload(); // not even the episode itself has come in
      return;
    }
    if (activeReplay) endReplay();
    playWanted = true;
    loadPlayer(currentTimeDisplay);
  }

  function clearStartTimer() {
    window.clearTimeout(startTimer);
    startTimer = null;
  }

  // Still nothing after a while: YouTube is showing an ad or a message, so let it be seen
  function waitForStart() {
    clearStartTimer();
    startTimer = window.setTimeout(() => {
      if (destroyed || ytController?.isPlaying?.()) return;
      const wasTapped = document.activeElement?.tagName === 'IFRAME';
      if (isAppleTouch && !wasTapped) posterLabel.textContent = 'Tap to play';
      else stepAside();
    }, START_WAIT_MS);
  }

  function startPlayback() {
    playWanted = true;
    posterLabel.textContent = 'Loading…';
    if (!ytController?.isReady?.()) return; // picked up as soon as the player is there
    ytController.play();
    waitForStart();
  }

  function onVideoRunning() {
    clearStartTimer();
    hasPlayed = true;
    hasFailed = false;
    ytFallbackEl.hidden = true;
    posterEl.classList.remove('is-tap-through');
    posterEl.hidden = true;
    setCovered(true);
  }

  // Safari on iPad and iPhone only starts a video from a tap inside YouTube itself, so there the first tap passes through
  posterEl.addEventListener('click', startPlayback);
  // A missing large picture comes back as a tiny grey one instead of an error
  posterImg.addEventListener('load', () => {
    if (posterImg.naturalWidth < 200) posterImg.src = `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`;
  });
  posterImg.src = `https://img.youtube.com/vi/${videoId}/hq720.jpg`;
  function coverForStart() {
    setCovered(true);
    posterEl.classList.toggle('is-tap-through', isAppleTouch);
    videoCoverEl.hidden = isAppleTouch;
    ytHolderEl.inert = !isAppleTouch;
    if (playWanted) showPoster('Loading…');
  }
  coverForStart();

  // A quiz stays open behind a replay, but then the player is free to use
  const isCardOpen = () => Boolean(activeModal) && !activeReplay;


  function handleVideoTap(e) {
    if (isCardOpen()) return;
    if (ccMenuOpen) {
      setCCMenuOpen(false);
      return;
    }
    // A finger has nothing to hover with, so in full screen a tap brings the bars in and another sends them away
    usesFinger = Boolean(e.pointerType) && e.pointerType !== 'mouse';
    if (hasPlayed && isFullscreen && usesFinger && !isOnCenterIcon(e)) {
      if (barsShowing()) hideBars();
      else showBars({ top: true, bottom: true });
      return;
    }
    togglePlayPause();
  }
  videoCoverEl.addEventListener('click', handleVideoTap);

  function updatePlayPauseUI(playing) {
    isPlayingState = Boolean(playing);
    playPauseBtn.innerHTML = icon(isPlayingState ? 'pause' : 'play', 15);
    playPauseBtn.setAttribute('aria-label', isPlayingState ? 'Pause video' : 'Play video');
  }

  function setCCMenuOpen(open) {
    ccMenuOpen = open;
    ccPopover.hidden = !open;
    ccMenuBtn.setAttribute('aria-expanded', String(open));
  }

  // --- Looking up words ---

  /** Pauses, opens the words of a line, and goes on from the same place afterwards. */
  function openWords(line, { syllable = null } = {}) {
    if (activeModal) return;
    const wasPlaying = isPlayingState || pausedBy === 'hover';
    setCCMenuOpen(false);
    ytController?.pause();
    activeModal = openLineCard({
      videoId,
      line,
      syllable,
      phrases: episodePhrases,
      closeLabel: drawerOpen ? 'Back to transcript' : 'Keep watching',
      onReplay: isBroken()
        ? null
        : () => {
            setDrawerOpen(false);
            playLine(line);
          },
      onClose: ({ isReplay }) => {
        activeModal = null;
        if (destroyed) return;
        lastSubtitleText = '';
        updateSubtitleDisplay(currentTimeDisplay);
        updateSkipIntroButton(currentTimeDisplay);
        document.body.classList.toggle('modal-open', drawerOpen);
        if (!isReplay && wasPlaying) ytController?.play();
      },
    });
    updateSubtitleDisplay(currentTimeDisplay);
    updateSkipIntroButton(currentTimeDisplay);
  }

  /** Hearing a line once more does not ask its quiz once more. */
  function playLine(line, { keepsAsked = true } = {}) {
    seekToTime(Math.max(0, line.start - 0.15), { keepsAsked });
    if (hasPlayed) ytController?.play();
    else startPlayback();
  }

  /** The line being said, or the one before it when this one has only just begun. */
  function replaySentence() {
    if (activeReplay || isCardOpen()) return;
    const now = getSeekBase() - subtitleSyncOffset;
    const line = transcriptLines.filter(({ start }) => start < now - 1).at(-1);
    if (line) playLine({ start: line.start + subtitleSyncOffset });
  }

  function goToLine(step) {
    if (activeReplay || isCardOpen()) return;
    const line = stepLine(transcriptLines, getSeekBase() - subtitleSyncOffset, step);
    if (line) playLine({ start: line.start + subtitleSyncOffset });
  }

  // Resting the mouse on a subtitle holds it there. A finger has no such thing
  let hoverTimer = null;
  subtitleLineBtn.addEventListener('pointerenter', (e) => {
    if (!hoverPause || e.pointerType !== 'mouse') return;
    window.clearTimeout(hoverTimer);
    hoverTimer = window.setTimeout(() => {
      if (!isPlayingState || activeReplay || activeModal) return;
      pausedBy = 'hover';
      ytController?.pause();
    }, HOVER_REST_MS);
  });
  subtitleLineBtn.addEventListener('pointerleave', () => {
    window.clearTimeout(hoverTimer);
    if (pausedBy === 'hover' && !activeModal) ytController?.play();
  });

  subtitleLineBtn.addEventListener('click', (e) => {
    if (activeReplay || isCardOpen()) return;
    const now = getSeekBase();
    const seg = findActiveSubtitleSegment(now);
    if (!seg) return;
    const syllable = e.target.closest('[data-syllable]')?.dataset.syllable;
    openWords(
      { text: seg.text, start: seg.start, end: seg.end, english: textBetween(englishLines, seg.start, seg.end) },
      { syllable: syllable === undefined ? null : Number(syllable) }
    );
  });

  const transcriptRoot = container.querySelector('#transcript-panel');
  const sideEl = container.querySelector('#side-transcript');
  const drawerTabsEl = container.querySelector('.drawer-tabs');
  const transcriptPanel = createTranscriptPanel(transcriptRoot, {
    onPlay: (line) => {
      if (isBroken()) {
        openWords(line);
        return;
      }
      setDrawerOpen(false);
      playLine(line, { keepsAsked: false });
    },
    onWords: (line) => openWords(line),
  });
  let panelLines = null;

  function showDrawerTab(tab) {
    drawerTab = tab;
    container.querySelectorAll('[data-drawer-tab]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.drawerTab === tab);
      btn.setAttribute('aria-selected', String(btn.dataset.drawerTab === tab));
    });
    container.querySelectorAll('[data-drawer-page]').forEach((el) => {
      el.hidden = el.dataset.drawerPage !== tab;
    });
    followTranscript({ isOpening: true });
  }
  let drawerTab = 'phrases';

  /** Marks the line being said, when the transcript is somewhere to be seen. */
  function followTranscript({ isOpening = false } = {}) {
    if (sideEl.hidden && !(drawerOpen && drawerTab === 'transcript')) return;
    // A thousand lines: only put together once somebody looks at them
    if (panelLines !== transcriptLines) transcriptPanel.setLines(transcriptLines, englishLines);
    panelLines = transcriptLines;
    transcriptPanel.follow(currentTimeDisplay - subtitleSyncOffset, isOpening);
  }

  /** In the drawer, or beside the video when that is wanted and there is room. */
  const wideScreen = window.matchMedia('(min-width: 1100px)');
  let wantsSideTranscript = false;
  function placeTranscript() {
    const isBeside = wantsSideTranscript && wideScreen.matches;
    if (isBeside === !sideEl.hidden) return;
    sideEl.hidden = !isBeside;
    shellEl.classList.toggle('has-side', isBeside);
    drawerTabsEl.hidden = isBeside;
    (isBeside ? sideEl : container.querySelector('#drawer-transcript')).append(transcriptRoot);
    if (isBeside) showDrawerTab('phrases');
    followTranscript({ isOpening: true });
  }
  wideScreen.addEventListener('change', placeTranscript);

  function setSideTranscript(isWanted) {
    wantsSideTranscript = isWanted;
    setSetting('sideTranscript', isWanted);
    setDrawerOpen(false);
    placeTranscript();
  }
  container.querySelector('#side-transcript-btn').addEventListener('click', () => setSideTranscript(true));
  container.querySelector('#side-transcript-close').addEventListener('click', () => setSideTranscript(false));

  container.querySelectorAll('[data-drawer-tab]').forEach((btn) => {
    btn.addEventListener('click', () => showDrawerTab(btn.dataset.drawerTab));
  });

  // --- Drawer ---

  let releaseDrawerFocus = null;
  function setDrawerOpen(open) {
    if (open) {
      setCCMenuOpen(false);
      stopPromptCount();
    }
    const changed = open !== drawerOpen;
    if (changed && open) drawerOpenedAt = timeNow();
    drawerOpen = open;
    drawerBackdropEl.hidden = !open;
    if (changed && open) showDrawerTab(drawerTab);
    if (changed && open) releaseDrawerFocus = holdFocus(drawerBackdropEl);
    else if (changed) releaseDrawerFocus?.();
    document.body.classList.toggle('modal-open', open || isCardOpen());
    updateSkipIntroButton(currentTimeDisplay);
  }

  openDrawerBtn.addEventListener('click', () => setDrawerOpen(true));
  closeDrawerBtn.addEventListener('click', () => setDrawerOpen(false));
  drawerBackdropEl.addEventListener('click', (e) => {
    if (e.target === drawerBackdropEl) setDrawerOpen(false);
  });

  // --- Toggles ---

  function updateCaptionsUI() {
    const hasZhLines = transcriptLines.length > 0;
    const pyActive = hasZhLines && pinyinSubsEnabled;
    const zhActive = hasZhLines && chineseSubsEnabled;
    const isBurnedIn = transcriptSource === 'gemini-ocr';

    // Top bar concise live indicator
    const parts = [];
    if (englishCCEnabled) parts.push('EN');
    if (pyActive) parts.push('PY');
    if (zhActive) parts.push('ZH');
    const shortLabel =
      parts.length > 0
        ? `CC: ${parts.join('+')}`
        : studyMode === 'listening'
          ? 'Listen · CC off'
          : 'CC: OFF';
    ccBtnLabel.textContent = shortLabel;
    ccMenuBtn.classList.toggle('is-on', studyMode === 'listening' || parts.length > 0);

    container.querySelectorAll('[data-watch-mode-btn]').forEach((btn) => {
      const active = btn.dataset.watchModeBtn === (quizMode ? studyMode : 'watching');
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    });

    const listenGapRow = container.querySelector('#cc-listen-gap-row');
    if (listenGapRow) {
      listenGapRow.hidden = studyMode !== 'listening';
    }
    container.querySelectorAll('[data-listen-gap-btn]').forEach((btn) => {
      const active = Number(btn.dataset.listenGapBtn) === listeningGapSeconds;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    });

    const syncValueBtn = container.querySelector('#sync-value-btn');
    if (syncValueBtn) {
      const sign = subtitleSyncOffset > 0 ? '+' : '';
      syncValueBtn.textContent = `${sign}${subtitleSyncOffset.toFixed(1)}s`;
    }

    // Popover English CC row
    toggleEnCCBtn.setAttribute('aria-checked', String(englishCCEnabled));
    enCCStateEl.textContent = englishCCEnabled ? 'ON' : 'OFF';
    enCCStateEl.classList.toggle('is-on', englishCCEnabled);

    // Popover Pinyin overlay row
    if (togglePySubsBtn && pySubsStateEl && pySubsDescEl) {
      togglePySubsBtn.disabled = !hasZhLines;
      togglePySubsBtn.setAttribute('aria-checked', String(pyActive));
      pySubsStateEl.textContent = hasZhLines ? (pyActive ? 'ON' : 'OFF') : 'OFF';
      pySubsStateEl.classList.toggle('is-on', pyActive);
      pySubsDescEl.textContent = !hasZhLines
        ? 'Add or read subtitles first'
        : isBurnedIn
          ? 'Comes and goes with the Chinese on screen'
          : 'Synced pinyin chunk matching what is spoken';
    }

    // Popover Chinese overlay row
    toggleZhSubsBtn.disabled = !hasZhLines;
    toggleZhSubsBtn.setAttribute('aria-checked', String(zhActive));
    zhSubsStateEl.textContent = hasZhLines ? (zhActive ? 'ON' : 'OFF') : 'OFF';
    zhSubsStateEl.classList.toggle('is-on', zhActive);
    ccNoSubsCta.hidden = hasZhLines;

    if (!hasZhLines) {
      zhSubsDescEl.textContent = 'Add or read subtitles first';
    } else if (isBurnedIn) {
      zhSubsDescEl.textContent = 'The picture has its own Chinese already';
    } else {
      zhSubsDescEl.textContent = 'Synced Chinese line underneath';
    }

    updateSubtitleDisplay(currentTimeDisplay);
  }

  function updateQuizToggleUI() {
    quizToggleBtn.classList.toggle('is-on', quizMode);
    quizToggleBtn.setAttribute('aria-checked', String(quizMode));
    quizToggleBtn.querySelector('.quiz-toggle-label').innerHTML =
      `Quiz: <span class="quiz-toggle-state">${quizMode ? 'ON' : 'OFF'}</span>`;
    updateNextQuizButton(currentTimeDisplay);
  }

  function findActiveSubtitleSegment(timeSec) {
    if (!displaySubtitleSegments || displaySubtitleSegments.length === 0) return null;
    const effectiveTime = timeSec - subtitleSyncOffset;
    for (let i = 0; i < displaySubtitleSegments.length; i++) {
      const seg = displaySubtitleSegments[i];
      if (effectiveTime >= seg.start && effectiveTime < seg.end) {
        return seg;
      }
      if (seg.start > effectiveTime) break;
    }
    return null;
  }

  // So a tap says which word it was for
  const markSyllables = (pinyin) =>
    String(pinyin)
      .split(' ')
      .map((syllable, i) => `<span data-syllable="${i}">${escapeHtml(syllable)}</span>`)
      .join(' ');

  function markHanzi(text) {
    let count = -1;
    return [...text]
      .map((ch) => (/[\u4e00-\u9fff]/.test(ch) ? `<span data-syllable="${(count += 1)}">${ch}</span>` : escapeHtml(ch)))
      .join('');
  }

  function updateSubtitleDisplay(timeSec) {
    const allowDuringReplay = Boolean(activeReplay?.forceCC);
    const anyOverlayOn = pinyinSubsEnabled || chineseSubsEnabled;
    // On the YouTube poster there is no burned-in line for the pinyin to belong to yet
    const state = ytController?.getPlayerState() ?? YT_STATE.UNSTARTED;
    const hasPicture = state !== YT_STATE.UNSTARTED && state !== YT_STATE.CUED;
    if (!anyOverlayOn || !hasPicture || displaySubtitleSegments.length === 0 || (activeModal && !allowDuringReplay)) {
      subtitleOverlayEl.hidden = true;
      lastSubtitleText = '';
      return;
    }
    // Follow the player, not the request: until a seek lands, the old picture is still up
    if (pausedBy === 'line') timeSec = heldLine.start + 0.05 + subtitleSyncOffset;
    else if (pendingSeek) {
      if (state === YT_STATE.BUFFERING) return;
      timeSec = ytController.getCurrentTime();
    }
    const seg = findActiveSubtitleSegment(timeSec);
    if (!seg || (!seg.text && !seg.pinyin)) {
      subtitleOverlayEl.hidden = true;
      lastSubtitleText = '';
      return;
    }
    subtitleOverlayEl.hidden = false;
    const renderKey = `${pinyinSubsEnabled ? 1 : 0}:${chineseSubsEnabled ? 1 : 0}:${seg.start}:${seg.text}`;
    if (renderKey !== lastSubtitleText) {
      lastSubtitleText = renderKey;
      subtitleLineBtn.classList.toggle('is-pinyin-only', pinyinSubsEnabled && !chineseSubsEnabled);
      if (pinyinSubsEnabled && chineseSubsEnabled) {
        subtitleLineBtn.innerHTML = `<span class="overlay-pinyin-line">${markSyllables(seg.pinyin)}</span><span class="overlay-zh-line">${markHanzi(seg.text)}</span>`;
      } else if (pinyinSubsEnabled) {
        subtitleLineBtn.innerHTML = markSyllables(seg.pinyin || seg.text);
      } else {
        subtitleLineBtn.innerHTML = markHanzi(seg.text);
      }
    }
  }

  function getSkipIntroTarget(timeSec) {
    if (activeModal || drawerOpen) return null;
    // Hard cap: never show Skip Intro past 5:30 under any circumstance
    if (!Number.isFinite(timeSec) || timeSec < 0 || timeSec >= 330) return null;

    // 1. Check detected intro window from transcript (at most one opening credits window)
    for (const win of introWindows) {
      if (timeSec >= win.start - 1 && timeSec < win.end - 3) {
        return {
          targetTime: win.end,
          meta: formatTime(win.end),
          isDetected: true,
        };
      }
    }

    // 2. Fallback ONLY during the first 1:45 if no intro window matched and user hasn't dismissed it
    if (!manualSkipDismissed && introWindows.length === 0 && timeSec < 105) {
      const target = Math.floor(timeSec + DEFAULT_INTRO_SKIP_SECONDS);
      return {
        targetTime: target,
        meta: '+1:30',
        isDetected: false,
      };
    }

    return null;
  }

  function updateSkipIntroButton(timeSec) {
    const info = getSkipIntroTarget(timeSec);
    if (!info) {
      skipIntroBtn.hidden = true;
      return;
    }
    skipIntroBtn.hidden = false;
    skipIntroBtn.dataset.targetTime = String(info.targetTime);
    skipIntroBtn.dataset.isDetected = info.isDetected ? '1' : '0';
    skipIntroMeta.textContent = info.meta;
  }

  function getActiveStops() {
    if (studyMode === 'listening' && listeningStops.length > 0) {
      return listeningStops;
    }
    return clips;
  }

  function rebuildListeningStops() {
    listeningStops = buildListeningStops(transcriptLines, clips, introWindows, listeningGapSeconds);
  }

  const getDuration = () => ytController?.getDuration?.() || Number(video?.duration) || 0;

  function showTime(timeSec) {
    if (isScrubbing) return;
    const duration = getDuration();
    const percent = duration > 0 ? Math.min(100, (timeSec / duration) * 100) : 0;
    timeReadoutEl.textContent = formatTime(timeSec);
    totalTimeEl.textContent = duration > 0 ? ` / ${formatTime(duration)}` : '';
    progressFill.style.width = `${percent}%`;
    progressThumb.style.left = `${percent}%`;
    progressInput.max = String(Math.floor(duration));
    progressInput.value = String(Math.floor(timeSec));
    progressInput.setAttribute('aria-valuetext', `${formatTime(timeSec)} of ${formatTime(duration)}`);
  }

  function renderQuizMarks() {
    const duration = getDuration();
    const stops = quizMode && duration > 0 ? getActiveStops().filter((c) => c.timestamp <= duration) : [];
    const html = stops
      .map((c) => `<i class="quiz-mark" style="left:${((c.timestamp / duration) * 100).toFixed(3)}%"></i>`)
      .join('');
    if (html === quizMarksHtml) return;
    quizMarksHtml = html;
    quizMarksEl.innerHTML = html;
  }

  function updateNextQuizButton(timeSec) {
    renderQuizMarks();
    const next = quizMode
      ? getActiveStops().find((c) => !triggeredClipIds.has(c.id) && c.timestamp >= timeSec - 0.5)
      : null;
    jumpNextQuizBtn.hidden = !next;
    if (!next) return;
    jumpNextQuizBtn.dataset.nextClipId = next.id;
    jumpNextQuizTime.textContent = formatTime(next.timestamp);
  }

  /** Start a moment before a quiz, so its line plays first. */
  function jumpToQuiz(clip) {
    seekToTime(Math.max(0, clip.lineStart != null ? clip.lineStart - 1 : clip.timestamp - 3));
    triggeredClipIds.delete(clip.id);
    quietClipIds.delete(clip.id);
    updateNextQuizButton(currentTimeDisplay);
    if (hasPlayed) ytController?.play();
    else startPlayback();
  }

  jumpNextQuizBtn.addEventListener('click', () => {
    const clip = getActiveStops().find((c) => c.id === jumpNextQuizBtn.dataset.nextClipId);
    if (clip) jumpToQuiz(clip);
  });

  function renderClipsList() {
    const label =
      clips.length === 0 ? 'No phrases yet' : describeCount(clips.length, clips.filter((c) => !c.autoGenerated).length);
    drawerBtnLabel.textContent = `Phrases (${clips.length})`;
    drawerSubtitleEl.textContent = label;
    updateNextQuizButton(currentTimeDisplay);

    if (clips.length === 0) {
      clipsListHtml = '';
      clipsListEl.innerHTML = `
        <div class="clips-empty">
          <p>No phrases yet. Tap Words &amp; Subtitles to pick some, or Add manual clip to save your own.</p>
        </div>
      `;
      return;
    }

    const html = clips
      .map((clip) => {
        const metaTags = [];
        if (clip.phraseLabel) {
          metaTags.push(`<span class="tag tag-accent">${escapeHtml(clip.phraseLabel)}</span>`);
        } else if (clip.isConversational || clip.isCurated) {
          metaTags.push('<span class="tag tag-accent">Spoken</span>');
        } else if (clip.isChengyu) {
          metaTags.push('<span class="tag tag-accent">Chengyu</span>');
        }
        if (clip.hskLevel) {
          metaTags.push(`<span class="tag">HSK ${escapeHtml(clip.hskLevel)}</span>`);
        } else if (!clip.autoGenerated && !(ipadMode && clip.type === 'character')) {
          metaTags.push(`<span class="tag">${clip.type === 'character' ? 'Char' : 'Manual'}</span>`);
        }
        if (ipadMode && clip.type === 'character') {
          metaTags.push('<span class="tag">Write</span>');
        }
        if (clip.lastGrade) {
          metaTags.push(
            `<span class="tag ${clip.lastGrade === 'missed' ? 'tag-accent' : 'tag-ink'}">${escapeHtml(
              gradeLabel(clip.lastGrade)
            )}</span>`
          );
        }

        return `
          <article class="clip-row drawer-clip-row" data-clip-id="${escapeHtml(clip.id)}">
            <button type="button" class="clip-row-main" data-action="seek" data-clip-id="${escapeHtml(clip.id)}">
              <div class="clip-row-left">
                <span class="clip-timestamp">${escapeHtml(formatTime(clip.timestamp))}</span>
                ${metaTags.join('')}
              </div>
              <div class="clip-row-body">
                <div class="hanzi-stack">
                  ${
                    clip.pinyin
                      ? `<span class="stack-pinyin">${escapeHtml(clip.pinyin)}</span>`
                      : ''
                  }
                  <span class="stack-hanzi" lang="zh-CN">${escapeHtml(clip.hanzi)}</span>
                </div>
                <div class="clip-meaning-block">
                  ${
                    clip.meaning
                      ? `<span class="clip-meaning">${escapeHtml(clip.meaning)}</span>`
                      : ''
                  }
                  ${
                    clip.sentence
                      ? `<span class="clip-note" lang="zh-CN">${escapeHtml(clip.sentence)}</span>`
                      : ''
                  }
                  ${
                    clip.note
                      ? `<div class="tip-callout"><span class="tip-callout-label">How natives use it</span>${escapeHtml(clip.note)}</div>`
                      : ''
                  }
                </div>
              </div>
            </button>

            <div class="clip-row-actions">
              <button
                type="button"
                class="btn btn-secondary btn-sm"
                data-action="quiz"
                data-clip-id="${escapeHtml(clip.id)}"
                title="Open quiz card"
              >
                Quiz
              </button>
              <button
                type="button"
                class="icon-btn"
                data-action="edit"
                data-clip-id="${escapeHtml(clip.id)}"
                aria-label="Edit ${escapeHtml(clip.hanzi)}"
                title="Edit"
              >
                ${icon('pencil', 15)}
              </button>
              <button
                type="button"
                class="icon-btn icon-btn-danger"
                data-action="delete"
                data-clip-id="${escapeHtml(clip.id)}"
                aria-label="Delete ${escapeHtml(clip.hanzi)}"
                title="Delete"
              >
                ${icon('trash', 15)}
              </button>
            </div>
          </article>
        `;
      })
      .join('');
    // Better times arrive in the background, and must not pull a row away from under a finger
    if (html === clipsListHtml) return;
    clipsListHtml = html;
    clipsListEl.innerHTML = html;
  }

  function applyTranscript(record) {
    transcriptLines = record?.lines || [];
    englishLines = record?.english || [];
    transcriptSource = record?.source || null;
    const isBurnedIn = transcriptSource === 'gemini-ocr';
    // Lines Gemini had to time by eye can hold several cards or overlap
    const displayLines =
      isBurnedIn && !record.timingVersion ? mergeOcrLines(transcriptLines) : transcriptLines;
    displaySubtitleSegments = buildDisplaySubtitleSegments(displayLines, {
      lockToCards: isBurnedIn,
      maxChars: 14,
    });
    introWindows = detectIntroWindows(transcriptLines);
    lastSubtitleText = '';
  }

  /** Better times arrive while the episode plays, see timing.js. */
  async function showImprovedTiming() {
    const [record, offset] = await Promise.all([getTranscript(videoId), getSetting('subtitleSyncOffset', 0)]);
    if (destroyed) return;
    applyTranscript(record);
    subtitleSyncOffset = Number(offset) || 0;
    const now = currentTimeDisplay;
    const passed = new Set(clips.filter((c) => triggeredClipIds.has(c.id) && c.timestamp <= now).map((c) => c.id));
    await refreshClips();
    if (destroyed) return;
    // A stop that just moved a little later must not come up a second time
    const again = clips.find((c) => passed.has(c.id) && c.timestamp > now);
    if (again) quietClipIds.add(again.id);
    updateCaptionsUI();
  }

  async function refreshClips() {
    const [saved, known] = await Promise.all([listClipsForVideo(videoId), getKnownWordsSet()]);
    // "I know this" skips the word in every episode, including ones whose stops are already picked
    episodePhrases = new Map(saved.filter((c) => !c.isListeningCheckpoint).map((c) => [c.hanzi, c.meaning]));
    clips = saved.filter((c) => !c.autoGenerated || !known.has(c.hanzi));
    rebuildListeningStops();
    renderClipsList();
  }

  // --- Replay Line Support ---

  function restoreReplayState() {
    const replay = activeReplay;
    if (!replay) return;
    hideReplayControls();
    const prev = replay.restoreState;
    replay.restoreState = null;
    replay.forceCC = false;
    if (prev) {
      if (prev.restoreCC) {
        englishCCEnabled = prev.englishCCEnabled;
        pinyinSubsEnabled = prev.pinyinSubsEnabled;
        chineseSubsEnabled = prev.chineseSubsEnabled;
        ytController?.setCaptionsEnabled(englishCCEnabled, 'en');
        updateCaptionsUI();
      }
      if (prev.restoreRate) {
        const targetRate = Number.isFinite(prev.playbackRate) ? prev.playbackRate : playbackRatePref;
        ytController?.setPlaybackRate?.(targetRate);
      }
    }
    if ((!pinyinSubsEnabled && !chineseSubsEnabled) || activeModal) {
      subtitleOverlayEl.hidden = true;
      lastSubtitleText = '';
    }
  }

  function handleReplayLine({ start, end, onDone, forceCC = false, playbackRate = null }) {
    if (activeReplay) {
      restoreReplayState();
      activeReplay = null;
    }

    const safeStart = Math.max(0, Number(start) || 0);
    const safeEnd = Math.max(safeStart + 1.2, (Number(end) || safeStart + 2.5) + 0.25);
    const hasRateOverride =
      playbackRate != null &&
      playbackRate !== '' &&
      typeof playbackRate !== 'boolean' &&
      Number.isFinite(Number(playbackRate)) &&
      Number(playbackRate) > 0;
    const clampedOverride = hasRateOverride
      ? Math.max(0.5, Math.min(2.0, Number(playbackRate)))
      : null;

    const currentRate = ytController?.getPlaybackRate?.() ?? playbackRatePref;
    const restoreState = {
      englishCCEnabled,
      pinyinSubsEnabled,
      chineseSubsEnabled,
      playbackRate: Number.isFinite(currentRate) ? currentRate : playbackRatePref,
      restoreCC: Boolean(forceCC),
      restoreRate: hasRateOverride,
    };

    const replay = {
      start: safeStart,
      end: safeEnd,
      onDone,
      forceCC: Boolean(forceCC),
      restoreState,
      seekIssuedAt: Date.now(),
      seenBeforeEnd: false,
    };
    activeReplay = replay;

    if (forceCC) {
      const isBurnedIn = transcriptSource === 'gemini-ocr';
      englishCCEnabled = true;
      pinyinSubsEnabled = transcriptLines.length > 0;
      chineseSubsEnabled = !isBurnedIn && transcriptLines.length > 0;
      ytController?.setCaptionsEnabled(true, 'en');
      updateCaptionsUI();
      startSubtitleSyncLoop();
    }

    if (hasRateOverride) {
      ytController?.setPlaybackRate?.(clampedOverride);
      replay.rate = clampedOverride;
    }
    showReplayControls();

    lastPolledTime = safeStart;
    pendingSeek = { target: safeStart, expiresAt: Date.now() + 1200 };
    ytController?.seekTo(safeStart, true);
    ytController?.play();

    return () => {
      if (activeReplay === replay) endReplay();
    };
  }

  function endReplay() {
    const done = activeReplay.onDone;
    restoreReplayState();
    activeReplay = null;
    pendingSeek = null;
    ytController?.pause();
    currentTimeDisplay = timeNow();
    lastPolledTime = currentTimeDisplay;
    showTime(currentTimeDisplay);
    syncSpeedUI();
    done?.();
  }

  // While a line replays, "Back to card" takes the place of the buttons that would open something else
  function showReplayControls() {
    shellEl.classList.add('is-replaying');
    replayControlsEl.hidden = false;
    replayLabelEl.textContent = `Replaying ${formatTime(activeReplay.start)} to ${formatTime(activeReplay.end)}`;
    openDrawerBtn.disabled = true;
    sideEl.inert = true;
    quizToggleBtn.disabled = true;
    syncSpeedUI();
    showBars({ bottom: true });
  }

  function hideReplayControls() {
    shellEl.classList.remove('is-replaying');
    replayControlsEl.hidden = true;
    openDrawerBtn.disabled = false;
    sideEl.inert = false;
    quizToggleBtn.disabled = false;
    setCCMenuOpen(false);
  }

  replayReturnBtn.addEventListener('click', () => {
    if (activeReplay) endReplay();
  });

  // --- The end of the episode ---

  const promptEl = container.querySelector('#recap-prompt');
  const promptTextEl = container.querySelector('#recap-prompt-text');
  const knownHere = new Set();
  let recapState = 'waiting'; // then 'offered', and 'done' for the rest of this visit
  let autoplayNext = false;
  let nextEpisode = null; // { series, episode }
  let stopCounting = () => {};

  const getCreditsStart = () => creditsStart(transcriptLines, clips, getDuration());

  /** An episode counts as watched to the end once its credits run. */
  function saveProgress() {
    const duration = getDuration();
    const isOver = currentTimeDisplay >= getCreditsStart();
    saveVideoProgress(videoId, isOver ? duration : currentTimeDisplay, duration).catch(() => {});
  }

  function checkForEnd(time) {
    if (recapState === 'done') return;
    const hasEnded = ytController.getPlayerState() === YT_STATE.ENDED;
    const isOver = hasEnded || time >= getCreditsStart();
    if (recapState === 'offered' && !isOver) {
      hidePrompt();
      recapState = 'waiting';
    }
    if (!isOver || !hasWatched() || activeModal || drawerOpen || pendingSeek) return;
    if (hasEnded) openRecap({ isCounting: autoplayNext });
    else if (recapState === 'waiting' && isPlayingState) showPrompt();
  }

  function showPrompt() {
    recapState = 'offered';
    promptTextEl.textContent = EPISODE_OVER;
    promptEl.querySelector('[data-recap="next"]').hidden = !nextEpisode;
    promptEl.querySelector('[data-recap="dismiss"]').textContent = autoplayNext && nextEpisode ? 'Stay here' : 'Not now';
    promptEl.hidden = false;
    if (!autoplayNext || !nextEpisode) return;
    stopCounting = countDown(NEXT_EPISODE_SECONDS, {
      onTick: (left) => {
        promptTextEl.textContent = `${episodeTag(nextEpisode.episode)} starts in ${left}`;
      },
      onDone: goFromPrompt,
    });
  }

  /** Somebody who pauses or opens something is not ready to be taken along. */
  function stopPromptCount() {
    if (recapState !== 'offered') return;
    stopCounting();
    promptTextEl.textContent = EPISODE_OVER;
  }

  function hidePrompt() {
    stopCounting();
    promptEl.hidden = true;
  }

  async function goFromPrompt() {
    stopCounting();
    recapState = 'done';
    promptTextEl.textContent = 'Getting the episode…';
    await goToNext().catch(() => {
      promptTextEl.textContent = "Couldn't get the next episode. Check your connection.";
    });
  }

  promptEl.addEventListener('click', (e) => {
    const action = e.target.closest('[data-recap]')?.dataset.recap;
    if (action === 'next') goFromPrompt();
    else if (action === 'open') openRecap();
    else if (action === 'dismiss') {
      hidePrompt();
      recapState = 'done';
    }
  });

  async function goToNext() {
    await openEpisode(nextEpisode);
    if (destroyed) return;
    staysFullscreen = isFullscreen;
    onOpenVideo(nextEpisode.episode.videoId);
  }

  async function openRecap({ isCounting = false, wasPlaying = isPlayingState } = {}) {
    hidePrompt();
    recapState = 'done';
    ytController?.pause();
    const deck = await listReviewDeck().catch(() => []);
    if (destroyed || activeModal) return;
    const recap = sumUp({ videoId, clips, deck, known: [...knownHere] });
    activeModal = openRecapCard({
      title: titleEl.textContent,
      recap,
      next: nextEpisode && [episodeTag(nextEpisode.episode), nextEpisode.episode.titleEn].filter(Boolean).join(' · '),
      seconds: isCounting && nextEpisode ? NEXT_EPISODE_SECONDS : 0,
      onReview: () => reviewMissed(recap.missed, wasPlaying),
      onNext: goToNext,
      onLibrary: onBack,
      onClose: () => {
        activeModal = null;
        if (wasPlaying) ytController?.play();
      },
    });
  }

  /** The missed phrases once more, one after the other, and back to the recap. */
  function reviewMissed(queue, wasPlaying) {
    let at = 0;
    const askNext = () => {
      const clip = queue[at];
      const isLast = at === queue.length - 1;
      activeModal = openPauseQuizModal({
        clip,
        progressLabel: `Phrase ${at + 1} of ${queue.length}`,
        continueLabel: isLast ? 'Back to the recap' : 'Next phrase',
        onGraded: keepGrade,
        onMarkedKnown: () => markKnown(clip),
        onKnownUndone: () => undoKnown(clip),
        onContinue: (isGoingOn, { dismissed = false } = {}) => {
          activeModal = null;
          if (destroyed) return;
          at += 1;
          if (!isGoingOn || dismissed || isLast) openRecap({ wasPlaying });
          else askNext();
        },
      });
    };
    askNext();
  }

  // --- Quiz Trigger ---

  function keepGrade(updatedClip) {
    const idx = clips.findIndex((c) => c.id === updatedClip.id);
    if (idx < 0) return;
    clips[idx] = updatedClip;
    renderClipsList();
  }

  async function markKnown(clip) {
    if (clip.isListeningCheckpoint) return;
    knownHere.add(clip.hanzi);
    // Picked phrases step aside by themselves while the word is known
    if (!clip.autoGenerated) await deleteClip(clip.id);
    await refreshClips();
  }

  async function undoKnown(clip) {
    knownHere.delete(clip.hanzi);
    if (destroyed) return;
    if (!clip.autoGenerated) await saveClip(clip);
    await refreshClips();
  }

  function triggerQuizForClip(clip, { resumeAfter = true } = {}) {
    if (activeModal) return;
    setCCMenuOpen(false);
    setDrawerOpen(false);
    ytController?.pause();
    triggeredClipIds.add(clip.id);
    quietClipIds.add(clip.id);
    subtitleOverlayEl.hidden = true;

    // Character clips open Apple Pencil handwriting directly (manual always, or auto stops marked Write in iPad Mode)
    if (clip.type === 'character' && (!clip.autoGenerated || ipadMode)) {
      activeModal = openQuizModal({
        clip,
        onGraded: keepGrade,
        onContinue(shouldResume) {
          activeModal = null;
          updateSubtitleDisplay(currentTimeDisplay);
          updateSkipIntroButton(currentTimeDisplay);
          updateNextQuizButton(currentTimeDisplay);
          if (shouldResume && resumeAfter) {
            ytController?.play();
          }
        },
      });
      updateSkipIntroButton(currentTimeDisplay);
      return;
    }

    // Attach mini-scene context (up to 5 lines within ~22s) so Listening quizzes test the whole exchange
    let contextPrevLine = '';
    let contextPrevLineStart = null;
    let sceneLines = [];
    let sceneStart = null;
    let sceneEnglish = '';
    if (transcriptLines.length > 0 && (clip.lineStart != null || clip.timestamp > 0)) {
      const targetStart = clip.lineStart != null ? clip.lineStart : clip.timestamp - 3;
      const targetEnd = clip.lineEnd != null ? clip.lineEnd : clip.timestamp;
      // Closest card wins: cards can be under a second apart, so "first one nearby" would be a line early
      let closestIdx = -1;
      let lastBeforeIdx = -1;
      let closestGap = Infinity;
      for (let i = 0; i < transcriptLines.length; i++) {
        const lineStart = transcriptLines[i].start || 0;
        const gap = Math.abs(lineStart - targetStart);
        if (gap < closestGap) {
          closestGap = gap;
          closestIdx = i;
        }
        if (lineStart < targetStart - 0.5) lastBeforeIdx = i;
        if (lineStart > targetStart + 2.5) break;
      }
      const isExactLine = closestGap <= 2.5;
      const endIdx = isExactLine ? closestIdx : lastBeforeIdx;
      const prevIdx = isExactLine ? closestIdx - 1 : lastBeforeIdx;
      const prev = prevIdx >= 0 ? transcriptLines[prevIdx] : null;
      if (prev?.text && prev.text.trim() !== clip.sentence && targetStart - (prev.start || 0) <= 25) {
        contextPrevLine = prev.text.trim();
        contextPrevLineStart = Number(prev.start) || 0;
      }

      if (endIdx >= 0) {
        const collected = [];
        for (let i = endIdx; i >= 0 && collected.length < 5; i--) {
          const l = transcriptLines[i];
          const text = String(l?.text || '').trim();
          const st = Number(l?.start) || 0;
          if (!text) continue;
          if (targetEnd - st > 24 && collected.length >= 2) break;
          collected.unshift({ start: st, text });
        }
        if (collected.length > 0) {
          sceneLines = collected.map((c) => c.text);
          sceneStart = collected[0].start;
          sceneEnglish = textBetween(englishLines, sceneStart, targetEnd);
        }
      }
    }

    const enrichedClip = {
      ...clip,
      ...(contextPrevLine ? { contextPrevLine, contextPrevLineStart } : {}),
      ...(sceneLines.length >= 2 ? { sceneLines, sceneStart, sceneEnglish } : {}),
    };

    const interruptedAt = timeNow();
    let hasReplayed = false;
    const replay = (opts, forceCC) => {
      hasReplayed = true;
      return handleReplayLine({ ...opts, forceCC });
    };

    activeModal = openPauseQuizModal({
      clip: enrichedClip,
      studyMode,
      countLabel: `${getActiveStops().findIndex((c) => c.id === clip.id) + 1} of ${getActiveStops().length}`,
      onReplayLine: isBroken() ? undefined : (opts) => replay(opts, false),
      onReplayWithCC: isBroken() ? undefined : (opts) => replay(opts, true),
      onGraded: keepGrade,
      onMarkedKnown: () => markKnown(clip),
      onKnownUndone: () => undoKnown(clip),
      onContinue(shouldResume) {
        restoreReplayState();
        activeModal = null;
        activeReplay = null;
        pendingSeek = null;
        if (ytController?.isReady?.()) {
          let cur = timeNow();
          if (hasReplayed) {
            // A replay leaves the video somewhere else: pick up exactly where the quiz interrupted
            cur = interruptedAt;
            pendingSeek = { target: cur, expiresAt: Date.now() + 1200 };
            ytController.seekTo(cur, true);
          }
          currentTimeDisplay = cur;
          lastPolledTime = cur;
          showTime(cur);
        }
        triggeredClipIds.add(clip.id);
        quietClipIds.add(clip.id);
        updateSubtitleDisplay(currentTimeDisplay);
        updateSkipIntroButton(currentTimeDisplay);
        updateNextQuizButton(currentTimeDisplay);
        if (shouldResume && resumeAfter) {
          ytController?.play();
        }
      },
    });
    updateSkipIntroButton(currentTimeDisplay);
  }

  function openManualClipDialog() {
    if (activeModal) return;
    setCCMenuOpen(false);
    setDrawerOpen(false);
    ytController?.pause();
    // The moment that was on screen when Stops was opened, not where the video ran on to since
    const capturedTime = drawerOpenedAt;

    activeModal = openClipModal({
      videoId,
      timestamp: capturedTime,
      onSaved: async (savedClip) => {
        activeModal = null;
        triggeredClipIds.add(savedClip.id);
        await refreshClips();
        updateSubtitleDisplay(currentTimeDisplay);
        updateSkipIntroButton(currentTimeDisplay);
      },
      onClose: () => {
        activeModal = null;
        updateSubtitleDisplay(currentTimeDisplay);
        updateSkipIntroButton(currentTimeDisplay);
        updateNextQuizButton(currentTimeDisplay);
      },
    });
  }

  // --- 250ms Playback Polling ---

  // A seek is over once the player has arrived and has a picture to show again
  function settlePendingSeek(rawTime) {
    if (!pendingSeek) return;
    const state = ytController.getPlayerState();
    if (state === YT_STATE.UNSTARTED || state === YT_STATE.CUED || state === YT_STATE.BUFFERING) return;
    if (Math.abs(rawTime - pendingSeek.target) <= 1.5 || Date.now() >= pendingSeek.expiresAt) {
      pendingSeek = null;
    }
  }

  // Looking around in an episode does not start it
  function logWatching() {
    if (unloggedSeconds > 0) addToLog({ seconds: Math.round(unloggedSeconds) });
    unloggedSeconds = 0;
  }

  const hasWatched = () => watchedSeconds >= STARTED_AFTER_SECONDS;

  function pollPlayback() {
    if (destroyed || !ytController || !ytController.isReady()) return;
    // A player that broke down is back at 0:00, and the learner is not
    if (hasFailed || (!pendingSeek && ytController.getPlayerState() === YT_STATE.UNSTARTED)) return;

    const rawTime = ytController.getCurrentTime();
    const nowMs = Date.now();

    // "Playing" with a clock that stands still is an ad: step aside until the episode moves again
    if (rawTime !== lastRawTime) {
      const moved = rawTime - lastRawTime;
      if (moved > 0 && moved < 2.5 && ytController.isPlaying()) {
        watchedSeconds += moved;
        unloggedSeconds += moved;
      }
      if (unloggedSeconds >= LOG_EVERY_SECONDS) logWatching();
      lastRawTime = rawTime;
      lastAdvanceAt = nowMs;
      if (!videoCovered && ytController.isPlaying()) onVideoRunning();
    } else if (videoCovered && ytController.isPlaying() && nowMs - lastAdvanceAt > STALL_MS) {
      stepAside();
    }

    const state = ytController.getPlayerState();
    const isOn = state === YT_STATE.PLAYING;
    if ((isOn || state === YT_STATE.PAUSED) && isOn !== isPlayingState && nowMs - toggledAt > 1000) updatePlayPauseUI(isOn);

    // Respect short pendingSeek window so rapid taps don't snap back to YouTube's stale time
    settlePendingSeek(rawTime);
    const nowTime = pendingSeek ? pendingSeek.target : rawTime;
    currentTimeDisplay = nowTime;
    showTime(nowTime);

    // Handle active Replay Line auto-pause (wait until YouTube actually seeks back before checking end!)
    if (activeReplay) {
      if (activeReplay.forceCC) {
        updateSubtitleDisplay(nowTime);
      }
      if (rawTime < activeReplay.end - 0.5) {
        activeReplay.seenBeforeEnd = true;
      }
      const graceExpired = nowMs - activeReplay.seekIssuedAt >= 1200;
      if ((activeReplay.seenBeforeEnd || graceExpired) && rawTime >= activeReplay.end && !pendingSeek) {
        endReplay();
        return;
      }
      lastPolledTime = nowTime;
      return;
    }

    // Periodically save playback progress (every 5s) so reopening an episode resumes where you left off
    if (!pendingSeek && hasWatched() && nowTime >= 5 && nowMs - lastSavedProgressAt >= 5000) {
      lastSavedProgressAt = nowMs;
      saveProgress();
    }

    updateSubtitleDisplay(nowTime);
    updateSkipIntroButton(nowTime);
    updateNextQuizButton(nowTime);
    followTranscript();

    // Reset triggered stops if user sought back past them (keep the ones asked just now suppressed
    // until playback actually passes it or the user explicitly rewinds via seek controls)
    const activeStops = getActiveStops();
    for (const clip of activeStops) {
      if (quietClipIds.has(clip.id)) {
        if (nowTime >= clip.timestamp + 0.5) quietClipIds.delete(clip.id);
        continue;
      }
      if (triggeredClipIds.has(clip.id) && nowTime < clip.timestamp - 0.5) {
        triggeredClipIds.delete(clip.id);
      }
    }

    pauseAtCrossedStop(nowTime);
    checkForEnd(nowTime);
  }

  function pauseAtCrossedStop(nowTime) {
    const isPlaying = ytController.getPlayerState() === YT_STATE.PLAYING;
    const from = lastPolledTime;
    const delta = nowTime - from;
    lastPolledTime = nowTime;
    if (!isPlaying || activeModal || drawerOpen || pendingSeek) return;
    if (delta < 0 || delta > 2.5) return;
    const crossed = quizMode && getActiveStops().find(
      (clip) =>
        !triggeredClipIds.has(clip.id) &&
        ((from < clip.timestamp && nowTime >= clip.timestamp) ||
          (clip.timestamp === 0 && from === 0 && nowTime >= 0.1))
    );
    if (crossed) {
      triggerQuizForClip(crossed, { resumeAfter: true });
      return;
    }
    const pause = linePauseBetween(from, nowTime);
    if (!pause) return;
    pausedBy = 'line';
    heldLine = pause.line;
    skipPausesUntil = pause.time + subtitleSyncOffset;
    ytController.pause();
  }

  /** With "pause after each line" on: the end of a line, unless its quiz is about to pause there anyway. */
  function linePauseBetween(from, to) {
    if (!autoPauseLines) return null;
    const pause = pauseBetween(transcriptLines, Math.max(from, skipPausesUntil) - subtitleSyncOffset, to - subtitleSyncOffset);
    if (!pause) return null;
    const time = pause.time + subtitleSyncOffset;
    const hasQuiz =
      quizMode && getActiveStops().some((c) => !triggeredClipIds.has(c.id) && c.timestamp >= time && c.timestamp < time + 0.6);
    return hasQuiz ? null : pause;
  }

  let pollRafId = null;

  function subtitleSyncTick() {
    pollRafId = null;
    if (destroyed || !ytController || !ytController.isReady()) return;
    const state = ytController.getPlayerState();
    const isLive =
      state === YT_STATE.PLAYING ||
      Boolean(activeReplay?.forceCC) ||
      (Boolean(pendingSeek) && state === YT_STATE.PAUSED);
    if (!isLive) return;
    const t = ytController.getCurrentTime();
    settlePendingSeek(t);
    if (pinyinSubsEnabled || chineseSubsEnabled) updateSubtitleDisplay(t);
    // Pause on the right frame: waiting for the 250ms poll lets the next card flash up first
    const isDue = activeReplay
      ? t >= activeReplay.end
      : getActiveStops().some((c) => c.timestamp > lastPolledTime && c.timestamp <= t) ||
        Boolean(linePauseBetween(lastPolledTime, t));
    if (isDue && !pendingSeek) pollPlayback();
    pollRafId = window.requestAnimationFrame(subtitleSyncTick);
  }

  function startSubtitleSyncLoop() {
    if (pollRafId !== null || destroyed) return;
    pollRafId = window.requestAnimationFrame(subtitleSyncTick);
  }

  function stopSubtitleSyncLoop() {
    if (pollRafId !== null) {
      window.cancelAnimationFrame(pollRafId);
      pollRafId = null;
    }
  }

  function startPolling() {
    stopPolling();
    pollTimer = window.setInterval(pollPlayback, POLL_INTERVAL_MS);
    startSubtitleSyncLoop();
  }

  function stopPolling() {
    if (pollTimer !== null) {
      window.clearInterval(pollTimer);
      pollTimer = null;
    }
    stopSubtitleSyncLoop();
  }

  // --- Event Listeners ---

  backBtn.addEventListener('click', () => onBack?.());
  drawerAnalyzeBtn.addEventListener('click', () => {
    setDrawerOpen(false);
    onAnalyze?.();
  });

  ccMenuBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    setCCMenuOpen(!ccMenuOpen);
  });
  ccPopoverClose.addEventListener('click', () => setCCMenuOpen(false));
  ccAnalyzeBtn.addEventListener('click', () => {
    setCCMenuOpen(false);
    onAnalyze?.();
  });

  toggleEnCCBtn.addEventListener('click', async () => {
    englishCCEnabled = !englishCCEnabled;
    ytController?.setCaptionsEnabled(englishCCEnabled, 'en');
    updateCaptionsUI();
    if (studyMode === 'reading') {
      savedReadingEnCC = englishCCEnabled;
      await setSetting(englishCCKey, englishCCEnabled);
    }
  });

  togglePySubsBtn?.addEventListener('click', async () => {
    if (transcriptLines.length === 0) return;
    if (activeReplay) activeReplay.forceCC = true; // asked for, so show it
    pinyinSubsEnabled = !pinyinSubsEnabled;
    lastSubtitleText = '';
    updateCaptionsUI();
    if (studyMode === 'reading') {
      if (transcriptSource === 'gemini-ocr') {
        savedReadingBurnedPy = pinyinSubsEnabled;
        await setSetting('pinyinOverlayBurnedIn', pinyinSubsEnabled);
      } else {
        savedReadingSoftPy = pinyinSubsEnabled;
        await setSetting('pinyinOverlaySoft', pinyinSubsEnabled);
      }
    }
  });

  toggleZhSubsBtn.addEventListener('click', async () => {
    if (transcriptLines.length === 0) return;
    if (activeReplay) activeReplay.forceCC = true; // asked for, so show it
    chineseSubsEnabled = !chineseSubsEnabled;
    lastSubtitleText = '';
    updateCaptionsUI();
    if (studyMode === 'reading') {
      if (transcriptSource === 'gemini-ocr') {
        savedReadingBurnedZh = chineseSubsEnabled;
        await setSetting('zhOverlayBurnedIn', chineseSubsEnabled);
      } else {
        savedReadingSoftZh = chineseSubsEnabled;
        await setSetting('zhOverlaySoft', chineseSubsEnabled);
      }
    }
  });

  container.querySelectorAll('[data-watch-mode-btn]').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const picked = btn.dataset.watchModeBtn;
      const nextMode = picked === 'listening' ? 'listening' : 'reading';
      if (quizMode !== (picked !== 'watching')) {
        quizMode = !quizMode;
        updateQuizToggleUI();
        setSetting('quizModeEnabled', quizMode);
      }
      if (nextMode === studyMode) {
        updateCaptionsUI();
        return;
      }
      studyMode = nextMode;
      const isBurnedIn = transcriptSource === 'gemini-ocr';
      if (studyMode === 'listening') {
        englishCCEnabled = false;
        pinyinSubsEnabled = false;
        chineseSubsEnabled = false;
      } else {
        englishCCEnabled = savedReadingEnCC;
        pinyinSubsEnabled = isBurnedIn ? savedReadingBurnedPy : savedReadingSoftPy;
        chineseSubsEnabled = isBurnedIn ? savedReadingBurnedZh : savedReadingSoftZh;
      }
      lastSubtitleText = '';
      ytController?.setCaptionsEnabled(englishCCEnabled, 'en');
      rebuildListeningStops();
      updateCaptionsUI();
      updateNextQuizButton(currentTimeDisplay);
      await setSetting('studyMode', studyMode);
    });
  });

  const adjustSyncOffset = async (nextVal) => {
    const clamped = Math.max(-2.0, Math.min(2.0, Math.round(nextVal * 10) / 10));
    subtitleSyncOffset = clamped;
    lastSubtitleText = '';
    updateCaptionsUI();
    await setSetting('subtitleSyncOffset', subtitleSyncOffset);
  };

  container.querySelector('#sync-minus-btn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    adjustSyncOffset(subtitleSyncOffset - 0.1);
  });
  container.querySelector('#sync-value-btn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    adjustSyncOffset(0);
  });
  container.querySelector('#sync-plus-btn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    adjustSyncOffset(subtitleSyncOffset + 0.1);
  });

  container.querySelectorAll('[data-listen-gap-btn]').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const nextGap = Number(btn.dataset.listenGapBtn) || 45;
      if (nextGap === listeningGapSeconds) return;
      listeningGapSeconds = nextGap;
      rebuildListeningStops();
      updateCaptionsUI();
      updateNextQuizButton(currentTimeDisplay);
      await setSetting('listeningGapSeconds', listeningGapSeconds);
    });
  });

  const handleDocumentClick = (e) => {
    if (ccMenuOpen && !e.target.closest('.cc-menu-wrap')) {
      setCCMenuOpen(false);
    }
    if (!speedMenu.hidden && !e.target.closest('.speed-menu-wrap')) setSpeedMenuOpen(false);
  };
  document.addEventListener('click', handleDocumentClick);

  function togglePlayPause() {
    if (hasFailed) {
      retryVideo();
      return;
    }
    if (!hasPlayed) {
      startPlayback();
      return;
    }
    if (!ytController?.isReady()) return;
    // YouTube answers a moment later. Going by what was asked for last, quick presses never get lost
    const wantsPlay = !isPlayingState;
    toggledAt = Date.now();
    pausedBy = null;
    updatePlayPauseUI(wantsPlay);
    if (wantsPlay) ytController.play();
    else ytController.pause();
  }

  playPauseBtn.addEventListener('click', togglePlayPause);

  const handleKeydown = (e) => {
    if (e.key === 'Escape') {
      if (ccMenuOpen) setCCMenuOpen(false);
      else if (!speedMenu.hidden) setSpeedMenuOpen(false);
      else if (drawerOpen) setDrawerOpen(false);
      else if (activeReplay) endReplay();
      else if (isFullscreen && !activeModal) setFullscreen(false);
      return;
    }
    if (e.key === 'Tab') {
      if (!isCardOpen()) showBars({ top: true, bottom: true }); // never tab through controls that are hidden
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey || isCardOpen()) return; // Alt and an arrow is the browser's own Back
    const active = document.activeElement;
    const isSlider = active?.type === 'range';
    if (!isSlider && (/^(INPUT|TEXTAREA|SELECT)$/.test(active?.tagName) || active?.isContentEditable)) return;
    if (isSlider && active !== progressInput && e.key.startsWith('Arrow')) return;
    const isSwitch = e.code === 'Space' || /^[mf]$/i.test(e.key);
    if (e.repeat && isSwitch) return; // held down, it would flicker
    if (e.code === 'Space') {
      // Somebody going through a panel by keyboard means the button they are on
      if (active?.matches(':is(.stops-drawer, .side-transcript, .cc-popover, .speed-menu) :is(button, a):focus-visible')) return;
      e.preventDefault();
      togglePlayPause();
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      seekByDelta(-10);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      seekByDelta(10);
    } else if (e.key === 'r' || e.key === 'R') {
      e.preventDefault();
      replaySentence();
    } else if (e.key === '[' || e.key === ']') {
      e.preventDefault();
      goToLine(e.key === '[' ? -1 : 1);
    } else if (e.key === 'm' || e.key === 'M') {
      e.preventDefault();
      toggleMute();
    } else if (e.key === 'f' || e.key === 'F') {
      e.preventDefault();
      toggleFullscreen();
    }
  };
  window.addEventListener('keydown', handleKeydown);

  quizToggleBtn.addEventListener('click', async () => {
    quizMode = !quizMode;
    updateQuizToggleUI();
    updateCaptionsUI();
    await setSetting('quizModeEnabled', quizMode);
  });

  drawerManualClipBtn.addEventListener('click', openManualClipDialog);

  /** Quizzes behind the new position count as passed, and going back brings the later ones back, unless `keepsAsked`. */
  function seekToTime(seconds, { keepsAsked = false } = {}) {
    const base = getSeekBase();
    const duration = getDuration();
    const target = Math.max(0, duration > 0 ? Math.min(duration, seconds) : seconds);

    if (activeReplay) {
      // Looking around during a replay says nothing about which quizzes have been passed
    } else if (target < base && keepsAsked) {
      for (const c of getActiveStops()) {
        if (c.timestamp > target && triggeredClipIds.has(c.id)) quietClipIds.add(c.id);
      }
    } else if (target < base) {
      quietClipIds.clear();
      for (const c of getActiveStops()) {
        if (c.timestamp > target - 0.5) {
          triggeredClipIds.delete(c.id);
        }
      }
    } else {
      for (const c of getActiveStops()) {
        if (c.timestamp <= target) {
          triggeredClipIds.add(c.id);
          quietClipIds.delete(c.id);
        }
      }
    }

    pausedBy = null;
    skipPausesUntil = target + 0.2;
    pendingSeek = { target, expiresAt: Date.now() + 1200 };
    lastPolledTime = target;
    currentTimeDisplay = target;
    showTime(target);
    updateSubtitleDisplay(target);
    updateSkipIntroButton(target);
    updateNextQuizButton(target);
    ytController?.seekTo(target, true);
    startSubtitleSyncLoop();
  }

  function getSeekBase() {
    if (pendingSeek) return pendingSeek.target;
    return timeNow();
  }

  const seekByDelta = (deltaSeconds) => seekToTime(getSeekBase() + deltaSeconds);

  // --- Progress bar ---

  const MARK_REACH_PX = 12;
  const MARK_REACH_TOUCH_PX = 22;
  const TAP_SLOP_PX = 8;

  /** What is under the pointer: a moment, and the quiz block there if there is one. */
  function readProgress({ clientX, pointerType }) {
    const rect = progressEl.getBoundingClientRect();
    const duration = getDuration();
    const x = Math.max(0, Math.min(rect.width, clientX - rect.left));
    const toX = (time) => (time / duration) * rect.width;
    const stops = quizMode ? getActiveStops() : [];
    // Closely packed blocks must leave room to click between them
    const [wanted, share] = pointerType === 'mouse' ? [MARK_REACH_PX, 3] : [MARK_REACH_TOUCH_PX, 2.2];
    const reach = Math.min(wanted, rect.width / stops.length / share);
    const clip = stops
      .filter((c) => Math.abs(toX(c.timestamp) - x) <= reach)
      .sort((a, b) => Math.abs(toX(a.timestamp) - x) - Math.abs(toX(b.timestamp) - x))[0];
    return { x, width: rect.width, time: (x / rect.width) * duration, clip };
  }

  function showProgressTip({ x, width, time, clip }) {
    progressTip.textContent = clip ? `Quiz ${formatTime(clip.timestamp)}` : formatTime(time);
    progressTip.hidden = false;
    const half = progressTip.offsetWidth / 2;
    progressTip.style.left = `${Math.max(half, Math.min(width - half, x))}px`;
  }

  progressEl.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || isCardOpen() || getDuration() <= 0) return;
    e.preventDefault();
    progressEl.setPointerCapture(e.pointerId);
    isScrubbing = true;
    pressedAt = e.clientX;
    progressEl.classList.add('is-scrubbing');
    previewScrub(readProgress(e));
  });

  /** A tap near a quiz goes to the quiz. Dragging goes exactly where it is let go. */
  let pressedAt = -Infinity;
  const isTap = () => pressedAt !== -Infinity;

  function previewScrub(at) {
    showProgressTip(isTap() ? at : { ...at, clip: null });
    const percent = (at.x / at.width) * 100;
    progressFill.style.width = `${percent}%`;
    progressThumb.style.left = `${percent}%`;
    timeReadoutEl.textContent = formatTime(at.time);
  }

  progressEl.addEventListener('pointermove', (e) => {
    if (getDuration() <= 0) return;
    const at = readProgress(e);
    if (Math.abs(e.clientX - pressedAt) > TAP_SLOP_PX) pressedAt = -Infinity;
    if (isScrubbing) previewScrub(at);
    else showProgressTip(at);
  });

  progressEl.addEventListener('pointerup', (e) => {
    if (!isScrubbing) return;
    isScrubbing = false;
    progressEl.classList.remove('is-scrubbing');
    if (e.pointerType === 'touch') progressTip.hidden = true;
    const { time, clip } = readProgress(e);
    if (clip && isTap() && !activeReplay) {
      jumpToQuiz(clip);
      return;
    }
    seekToTime(time);
    if (!hasPlayed) startPlayback();
  });

  progressEl.addEventListener('pointercancel', () => {
    isScrubbing = false;
    progressEl.classList.remove('is-scrubbing');
    progressTip.hidden = true;
    showTime(currentTimeDisplay);
  });
  progressEl.addEventListener('pointerleave', () => {
    if (!isScrubbing) progressTip.hidden = true;
  });
  progressInput.addEventListener('change', () => seekToTime(Number(progressInput.value)));

  container.querySelector('#replay-sentence-btn').addEventListener('click', replaySentence);
  container.querySelector('#prev-line-btn').addEventListener('click', () => goToLine(-1));
  container.querySelector('#next-line-btn').addEventListener('click', () => goToLine(1));
  seekBack10Btn.addEventListener('click', () => seekByDelta(-10));
  seekFwd10Btn.addEventListener('click', () => seekByDelta(10));

  skipIntroBtn.addEventListener('click', () => {
    const rawTargetTime = Number(skipIntroBtn.dataset.targetTime);
    if (!Number.isFinite(rawTargetTime)) return;
    if (skipIntroBtn.dataset.isDetected !== '1') {
      manualSkipDismissed = true;
    }

    const duration = ytController?.isReady() ? ytController.getDuration() : 0;
    const targetTime =
      duration > 0 ? Math.min(Math.max(0, duration - 1), rawTargetTime) : Math.max(0, rawTargetTime);

    seekToTime(targetTime);
    ytController?.play();
  });

  clipsListEl.addEventListener('click', async (e) => {
    const actionEl = e.target.closest('[data-action]');
    if (!actionEl) return;
    const action = actionEl.dataset.action;
    const clipId = actionEl.dataset.clipId;
    const clip = clips.find((c) => c.id === clipId);
    if (!clip) return;

    if (action === 'quiz' || (action === 'seek' && isBroken())) {
      triggerQuizForClip(clip, { resumeAfter: isPlayingState });
      return;
    }

    if (action === 'seek') {
      setDrawerOpen(false);
      seekToTime(clip.lineStart ?? clip.timestamp);
      if (clip.lineStart != null) triggeredClipIds.delete(clip.id);
      if (hasPlayed) ytController?.play();
      else startPlayback();
      return;
    }

    if (action === 'edit') {
      if (activeModal) return;
      setCCMenuOpen(false);
      setDrawerOpen(false);
      ytController?.pause();
      activeModal = openClipModal({
        videoId,
        clip,
        onSaved: async () => {
          activeModal = null;
          await refreshClips();
          updateSubtitleDisplay(currentTimeDisplay);
          updateSkipIntroButton(currentTimeDisplay);
        },
        onDeleted: async () => {
          activeModal = null;
          await refreshClips();
          updateSubtitleDisplay(currentTimeDisplay);
          updateSkipIntroButton(currentTimeDisplay);
        },
        onClose: () => {
          activeModal = null;
          updateSubtitleDisplay(currentTimeDisplay);
          updateSkipIntroButton(currentTimeDisplay);
          updateNextQuizButton(currentTimeDisplay);
        },
      });
      return;
    }

    if (action === 'delete') {
      const confirmed = window.confirm(`Remove "${clip.hanzi || clip.meaning}" from this episode?`);
      if (!confirmed) return;
      await deleteClip(clip.id);
      triggeredClipIds.delete(clip.id);
      await refreshClips();
    }
  });

  // --- Initialize ---

  const muteToggleBtn = container.querySelector('#mute-toggle-btn');
  const volumeSlider = container.querySelector('#volume-slider');
  const volumeSliderFill = container.querySelector('#volume-slider-fill');

  function syncSpeedUI() {
    const rate = activeReplay?.rate ?? playbackRatePref;
    container.querySelector('#speed-label').textContent = `${rate}×`;
    speedBtn.classList.toggle('is-active', rate !== 1);
    speedBtn.setAttribute('aria-label', `Playback speed ${rate}×`);
    speedMenu.querySelectorAll('[data-speed]').forEach((btn) => {
      const isActive = Number(btn.dataset.speed) === rate;
      btn.classList.toggle('is-active', isActive);
      btn.setAttribute('aria-pressed', String(isActive));
    });
  }

  function setSpeedMenuOpen(open) {
    speedMenu.hidden = !open;
    speedBtn.setAttribute('aria-expanded', String(open));
  }

  async function setSpeed(rate) {
    playbackRatePref = rate;
    if (activeReplay) {
      // Picked by hand, so it stays after the replay
      activeReplay.rate = null;
      if (activeReplay.restoreState) activeReplay.restoreState.restoreRate = false;
    }
    syncSpeedUI();
    ytController?.setPlaybackRate?.(playbackRatePref);
    await setSetting('playerPlaybackRate', playbackRatePref);
  }

  speedBtn.addEventListener('click', () => setSpeedMenuOpen(speedMenu.hidden));
  speedMenu.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-speed]');
    if (!btn) return;
    setSpeedMenuOpen(false);
    setSpeed(Number(btn.dataset.speed));
  });

  function syncVolumeUI() {
    const effective = playerMuted ? 0 : playerVolume;
    if (muteToggleBtn) {
      muteToggleBtn.innerHTML = icon(effective === 0 ? 'volume-x' : 'volume', 16);
      muteToggleBtn.setAttribute('aria-pressed', String(effective === 0));
      muteToggleBtn.setAttribute('aria-label', effective === 0 ? 'Unmute video' : 'Mute video');
      muteToggleBtn.title = effective === 0 ? 'Unmute (M)' : 'Mute (M)';
    }
    if (volumeSlider) volumeSlider.value = String(effective);
    if (volumeSliderFill) volumeSliderFill.style.width = `${effective}%`;
  }

  async function toggleMute() {
    if (playerMuted || playerVolume === 0) {
      playerMuted = false;
      playerVolume = lastNonZeroVolume > 0 ? lastNonZeroVolume : 100;
      ytController?.setVolume?.(playerVolume);
      ytController?.setMuted?.(false);
    } else {
      lastNonZeroVolume = playerVolume > 0 ? playerVolume : 100;
      playerMuted = true;
      ytController?.setMuted?.(true);
    }
    syncVolumeUI();
    await Promise.all([
      setSetting('playerMuted', playerMuted),
      setSetting('playerVolume', playerVolume),
    ]);
  }

  muteToggleBtn?.addEventListener('click', toggleMute);
  volumeSlider?.addEventListener('input', () => {
    const val = Math.max(0, Math.min(100, Number(volumeSlider.value) || 0));
    playerVolume = val;
    if (val > 0) {
      lastNonZeroVolume = val;
      playerMuted = false;
      ytController?.setMuted?.(false);
    } else {
      playerMuted = true;
      ytController?.setMuted?.(true);
    }
    ytController?.setVolume?.(val);
    syncVolumeUI();
  });
  volumeSlider?.addEventListener('change', async () => {
    await Promise.all([
      setSetting('playerMuted', playerMuted),
      setSetting('playerVolume', playerVolume),
    ]);
  });

  const ccPosBtns = [...container.querySelectorAll('[data-sub-pos-btn]')];

  function applySubtitlePositionUI() {
    shellEl.setAttribute('data-sub-pos', subtitlePosition);
    ccPosBtns.forEach((btn) => {
      const active = btn.dataset.subPosBtn === subtitlePosition;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
  }

  let subtitleSize = 'medium';
  let subtitleBack = 'solid';

  function applySubtitleLook() {
    shellEl.dataset.subSize = subtitleSize;
    shellEl.dataset.subBack = subtitleBack;
    container.querySelectorAll('[data-sub-size].cc-pos-btn, [data-sub-back].cc-pos-btn').forEach((btn) => {
      const isActive = btn.dataset.subSize ? btn.dataset.subSize === subtitleSize : btn.dataset.subBack === subtitleBack;
      btn.classList.toggle('is-active', isActive);
      btn.setAttribute('aria-pressed', String(isActive));
    });
  }

  function syncPauseSettings() {
    const isOn = { autoPauseLines, hoverPause };
    container.querySelectorAll('[data-pause-setting]').forEach((btn) => {
      btn.classList.toggle('is-active', isOn[btn.dataset.pauseSetting]);
      btn.setAttribute('aria-pressed', String(isOn[btn.dataset.pauseSetting]));
    });
  }

  ccPopover.addEventListener('click', (e) => {
    const key = e.target.closest('[data-pause-setting]')?.dataset.pauseSetting;
    if (!key) return;
    if (key === 'autoPauseLines') autoPauseLines = !autoPauseLines;
    else hoverPause = !hoverPause;
    syncPauseSettings();
    setSetting(key, key === 'autoPauseLines' ? autoPauseLines : hoverPause);
  });

  ccPopover.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-sub-size], [data-sub-back]');
    if (!btn) return;
    if (btn.dataset.subSize) subtitleSize = btn.dataset.subSize;
    else subtitleBack = btn.dataset.subBack;
    applySubtitleLook();
    setSetting('subtitleSize', subtitleSize);
    setSetting('subtitleBack', subtitleBack);
  });

  ccPosBtns.forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const pos = btn.dataset.subPosBtn;
      if (pos !== 'top' && pos !== 'center' && pos !== 'low') return;
      subtitlePosition = pos;
      applySubtitlePositionUI();
      await setSetting('subtitlePosition', pos);
    });
  });

  /** Puts in a fresh player. After a failure everything around it stays: the place, the phrases asked, the open panel. */
  async function loadPlayer(resumeTime) {
    playerLoad?.abort();
    playerLoad = new AbortController();
    const { signal } = playerLoad;
    ytController = null;
    hasPlayed = false;
    hasFailed = false;
    loadingSince = null;
    ytFallbackEl.hidden = true;
    playbackHelpEl.hidden = true;
    ytHolderEl.innerHTML = '<div id="yt-player-mount" class="yt-player-mount"></div>';
    coverForStart();

    // Before the player is there, so that it has no moment to say that the episode is at 0:00
    for (const c of getActiveStops()) {
      if (c.timestamp <= resumeTime) triggeredClipIds.add(c.id);
    }
    const holdPlace = () => {
      pendingSeek = resumeTime > 0 ? { target: resumeTime, expiresAt: Date.now() + 1200 } : null;
      lastPolledTime = resumeTime;
      currentTimeDisplay = resumeTime;
      showTime(resumeTime);
    };
    holdPlace();

    try {
      ytController = await createYouTubeController(container.querySelector('#yt-player-mount'), videoId, {
        signal,
        initialEnglishCC: englishCCEnabled,
        initialMuted: playerMuted,
        initialVolume: playerVolume,
        initialPlaybackRate: playbackRatePref,
        onStateChange: handlePlayerState,
        onError: (code) =>
          showFailure(
            `YouTube couldn't play this video right now (error ${code}).`,
            "If trying again doesn't help, the owner may not allow it outside YouTube."
          ),
      });
      if (signal.aborted) return;

      ytController.setPlaybackRate(playbackRatePref);

      const ytTitle = ytController.getVideoTitle();
      const ytDuration = ytController.getDuration();
      const shouldUpdateTitle =
        ytTitle && (!video.title || /^YouTube Video \(/.test(video.title));
      if (shouldUpdateTitle || (ytDuration > 0 && ytDuration !== video.duration)) {
        video = await saveVideo({
          ...video,
          title: shouldUpdateTitle ? ytTitle : video.title,
          duration: ytDuration || video.duration || 0,
        });
        if (signal.aborted) return;
        titleEl.textContent = String(video.title || '').replace(/\s*—\s*/g, ' · ');
      }

      holdPlace();
      updateSubtitleDisplay(resumeTime);
      updateSkipIntroButton(resumeTime);
      updateNextQuizButton(resumeTime);
      if (resumeTime > 0) ytController.seekTo(resumeTime, true);

      // Coming from a Watch button, the choice is made: start. After a reload the browser wants a tap first.
      if (!hasFailed && !isCardOpen() && (playWanted || navigator.userActivation?.hasBeenActive)) startPlayback();
      startPolling();
    } catch {
      if (!signal.aborted) showFailure("Couldn't load the YouTube player.", 'Check your connection and try again.');
    }
  }

  function handlePlayerState(state) {
    const isReset = state === YT_STATE.UNSTARTED || state === YT_STATE.CUED;
    if (!pendingSeek && !isReset) {
      const t = ytController?.getCurrentTime() ?? currentTimeDisplay;
      currentTimeDisplay = t;
      showTime(t);
      updateSubtitleDisplay(t);
      updateSkipIntroButton(t);
    }
    if (state === YT_STATE.PLAYING) {
      pausedBy = null;
      lastAdvanceAt = Date.now();
      onVideoRunning();
    } else if (state === YT_STATE.ENDED) {
      showPoster('Watch again');
    } else if (state === YT_STATE.UNSTARTED && hasPlayed) {
      stepAside();
    } else if (state === YT_STATE.BUFFERING && !hasPlayed && isAppleTouch && !startTimer) {
      waitForStart();
    }
    watchBuffering(state === YT_STATE.BUFFERING);

    if (state === YT_STATE.PLAYING) {
      updatePlayPauseUI(true);
      onIconStart();
      if (barsShowing()) hideBarsAfter(BAR_IDLE_MS);
      startSubtitleSyncLoop();
    } else if (state === YT_STATE.PAUSED || state === YT_STATE.ENDED) {
      updatePlayPauseUI(false);
      if (state === YT_STATE.PAUSED) stopPromptCount();
      onIconPause();
      if (isPaused()) showBars({ top: true, bottom: true });
      if (!activeReplay?.forceCC) {
        stopSubtitleSyncLoop();
      }
      if (hasWatched()) saveProgress();
    }
  }

  function showFailure(message, hint) {
    hasFailed = true;
    clearStartTimer();
    watchBuffering(false);
    updatePlayPauseUI(false);
    stepAside();
    ytFallbackEl.hidden = false;
    ytFallbackEl.innerHTML = `
      <p>${escapeHtml(message)}</p>
      <p class="muted-small">${escapeHtml(hint)} Meanwhile <strong>Phrases</strong> above still works, and so does the transcript in it.</p>
      ${renderPlaybackActions()}`;
  }

  async function init() {
    // Somebody who opens a shared link has nothing to watch with yet, so there it is worth a longer wait
    const hasLines = (await getTranscript(videoId).catch(() => null))?.lines?.length > 0;
    await Promise.race([
      openIfReady(videoId).catch(() => {}),
      new Promise((resolve) => window.setTimeout(resolve, hasLines ? 2500 : 8000)),
    ]);
    if (destroyed) return;
    const [
      savedVideo,
      savedQuizMode,
      savedStudyMode,
      savedListeningGap,
      savedEnCC,
      savedSoftZh,
      savedBurnedZh,
      savedSoftPy,
      savedBurnedPy,
      savedSyncOffset,
      savedSubPos,
      savedIpadMode,
      savedMuted,
      savedVolume,
      savedPlaybackRate,
      savedSubSize,
      savedSubBack,
      savedSideTranscript,
      savedAutoPauseLines,
      savedHoverPause,
      savedAutoplayNext,
      cachedTr,
    ] = await Promise.all([
      getVideo(videoId),
      getSetting('quizModeEnabled', true),
      getSetting('studyMode', 'reading'),
      getSetting('listeningGapSeconds', 45),
      getSetting('ytEnglishCCEnabled', true),
      getSetting('zhOverlaySoft', true),
      getSetting('zhOverlayBurnedIn', false),
      getSetting('pinyinOverlaySoft', false),
      getSetting('pinyinOverlayBurnedIn', true),
      getSetting('subtitleSyncOffset', 0),
      getSetting('subtitlePosition', 'center'),
      getSetting('ipadMode', false),
      getSetting('playerMuted', false),
      getSetting('playerVolume', 100),
      getSetting('playerPlaybackRate', 1),
      getSetting('subtitleSize', 'medium'),
      getSetting('subtitleBack', 'solid'),
      getSetting('sideTranscript', false),
      getSetting('autoPauseLines', false),
      getSetting('hoverPause', false),
      getSetting('autoplayNext', false),
      getTranscript(videoId),
    ]);
    if (destroyed) return;
    syncThemeButton();

    video = savedVideo || {
      id: videoId,
      title: `YouTube Video (${videoId})`,
      thumbnailUrl: `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`,
    };
    titleEl.textContent = String(video.title || '').replace(/\s*—\s*/g, ' · ');

    quizMode = savedQuizMode !== false;
    if (quizMode) prepareAnswerCheck(); // ready by the time of the first quiz
    studyMode = savedStudyMode === 'listening' ? 'listening' : 'reading';
    listeningGapSeconds = LISTENING_GAP_OPTIONS.includes(Number(savedListeningGap))
      ? Number(savedListeningGap)
      : 45;
    if (cachedTr?.hasPrintedEnglish) {
      // English is in the picture already, so there YouTube's own is off until someone wants it
      englishCCKey = 'ytEnglishCCPrinted';
      savedReadingEnCC = (await getSetting(englishCCKey, false)) === true;
    } else {
      savedReadingEnCC = savedEnCC !== false;
    }
    savedReadingSoftZh = savedSoftZh !== false;
    savedReadingBurnedZh = savedBurnedZh === true;
    savedReadingSoftPy = savedSoftPy === true;
    savedReadingBurnedPy = savedBurnedPy !== false;
    const parsedOffset = Number(savedSyncOffset);
    subtitleSyncOffset = Number.isFinite(parsedOffset)
      ? Math.max(-2.0, Math.min(2.0, Math.round(parsedOffset * 10) / 10))
      : 0;
    englishCCEnabled = studyMode === 'listening' ? false : savedReadingEnCC;
    subtitlePosition =
      savedSubPos === 'top' || savedSubPos === 'low' || savedSubPos === 'center'
        ? savedSubPos
        : 'center';
    ipadMode = savedIpadMode === true;
    playerMuted = savedMuted === true;
    playerVolume =
      savedVolume != null && Number.isFinite(Number(savedVolume))
        ? Math.max(0, Math.min(100, Number(savedVolume)))
        : 100;
    if (playerVolume > 0) lastNonZeroVolume = playerVolume;
    playbackRatePref = normalizePlaybackRate(savedPlaybackRate);
    applySubtitlePositionUI();
    subtitleSize = SUBTITLE_SIZES[savedSubSize] ? savedSubSize : 'medium';
    subtitleBack = SUBTITLE_BACKS[savedSubBack] ? savedSubBack : 'solid';
    applySubtitleLook();
    autoPauseLines = savedAutoPauseLines === true;
    hoverPause = savedHoverPause === true;
    autoplayNext = savedAutoplayNext === true;
    nameOfWayBack(videoId).then((name) => container.querySelector('#back-home-label')?.replaceChildren(name)).catch(() => {});
    listSeries().then((list) => {
      nextEpisode = episodeAfter(findEpisode(list, videoId));
    });
    syncPauseSettings();
    syncVolumeUI();
    syncSpeedUI();
    applyTranscript(cachedTr);
    const isBurnedIn = transcriptSource === 'gemini-ocr';

    // Separate preferences for soft-sub vs burned-in episodes so you never accidentally
    // get duplicate Chinese subtitles on a burned-in cdrama. Burned-in episodes default
    // Pinyin overlay ON, locked 1-to-1 to each visual burned-in card at 60fps.
    // Listening mode starts with all overlays off on first pass.
    pinyinSubsEnabled =
      studyMode === 'listening'
        ? false
        : isBurnedIn
          ? savedReadingBurnedPy
          : savedReadingSoftPy;
    chineseSubsEnabled =
      studyMode === 'listening'
        ? false
        : isBurnedIn
          ? savedReadingBurnedZh
          : savedReadingSoftZh;

    const previewResumeTime =
      initialTime != null && Number.isFinite(initialTime) && initialTime >= 0
        ? initialTime
        : video?.lastPosition >= 15
          ? video.lastPosition
          : 0;
    currentTimeDisplay = previewResumeTime;
    showTime(previewResumeTime);
    if (!playWanted) posterLabel.textContent = previewResumeTime > 0 ? `Continue · ${formatTime(previewResumeTime)}` : 'Play';

    await refreshClips();
    if (destroyed) return;

    updateQuizToggleUI();
    updateCaptionsUI();
    shellEl.classList.remove('is-loading');
    updateSkipIntroButton(previewResumeTime);
    updateSubtitleDisplay(previewResumeTime);
    wantsSideTranscript = savedSideTranscript === true;
    placeTranscript();
    stopImproving = keepImprovingTiming(videoId, {
      getPosition: () => currentTimeDisplay,
      onImproved: showImprovedTiming,
    });

    isSetUp = true;
    await loadPlayer(previewResumeTime);
  }

  if (staysFullscreen) setFullscreen(true);
  staysFullscreen = false;
  init();

  return {
    destroy() {
      destroyed = true;
      logWatching();
      stopImproving?.();
      document.removeEventListener('click', handleDocumentClick);
      window.removeEventListener('keydown', handleKeydown);
      stopCounting();
      if (hasWatched() && currentTimeDisplay >= 5 && !pendingSeek) saveProgress();
      unsubTheme();
      wideScreen.removeEventListener('change', placeTranscript);
      clearBarTimer();
      clearStartTimer();
      window.clearInterval(stallTimer);
      window.clearTimeout(iconTimer);
      window.clearTimeout(bufferingTimer);
      window.clearTimeout(hoverTimer);
      barObserver.disconnect();
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
      if (!staysFullscreen) setFullscreen(false);
      ['--bar-t', '--bar-b'].forEach((v) => document.documentElement.style.removeProperty(v));
      stopPolling();
      activeModal?.close?.();
      activeModal = null;
      restoreReplayState();
      activeReplay = null;
      document.body.classList.remove('modal-open');
      playerLoad?.abort();
      ytController = null;
    },
  };
}
