import {
  deleteClip,
  getSetting,
  getTranscript,
  getVideo,
  listClipsForVideo,
  saveVideo,
  saveVideoProgress,
  setSetting,
} from '../db.js';
import { openClipModal } from '../components/clipModal.js';
import { openPauseQuizModal } from '../components/pauseQuizModal.js';
import { openQuizModal } from '../components/quizModal.js';
import { icon } from '../icons.js';
import { getTheme, onThemeChange, toggleTheme } from '../theme.js';
import { escapeHtml, formatTime, gradeLabel } from '../utils.js';
import { createYouTubeController, YT_STATE } from '../youtube.js';

const POLL_INTERVAL_MS = 250;
const CONTROLS_FADE_MS = 3000;
const DEFAULT_INTRO_SKIP_SECONDS = 90;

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

export function renderPlayerView(container, { videoId, initialTime = null, onBack, onAnalyze }) {
  let video = null;
  let clips = [];
  let transcriptLines = [];
  let introWindows = [];
  let manualSkipDismissed = false;
  let ytController = null;
  let quizMode = true;
  let subtitlesEnabled = true;
  let controlsVisible = true;
  let drawerOpen = false;
  let pollTimer = null;
  let fadeTimer = null;
  let activeModal = null;
  let activeReplay = null; // { end, onDone }

  // Track quiz triggers: once per pass, reset when user seeks back past a clip
  const triggeredClipIds = new Set();
  let lastPolledTime = 0;
  let currentTimeDisplay = 0;
  let lastSavedProgressAt = 0;
  let lastSubtitleText = '';
  let destroyed = false;

  const themeIcon = () => (getTheme() === 'dark' ? icon('sun', 17) : icon('moon', 17));

  container.innerHTML = `
    <div class="immersive-shell" id="immersive-shell">
      <!-- Full-viewport edge-to-edge YouTube stage (no native YouTube fullscreen) -->
      <div class="immersive-video-stage">
        <div id="yt-player-mount" class="yt-player-mount"></div>
        <div id="yt-player-fallback" class="yt-player-fallback" hidden></div>
      </div>

      <!-- Invisible top tap strip active when controls are faded out -->
      <button
        type="button"
        id="tap-reveal-top"
        class="tap-reveal-top"
        aria-label="Show player controls"
      ></button>

      <!-- Top overlay bar (fades out after 3s of playback, returns on tap) -->
      <header class="immersive-topbar" id="immersive-topbar">
        <div class="player-header-left">
          <button type="button" id="back-home-btn" class="btn btn-ghost btn-sm btn-back" aria-label="Back to library">
            ${icon('arrow-left', 16)}
            <span>Library</span>
          </button>
          <h1 id="player-video-title" class="player-title">Loading…</h1>
        </div>

        <div class="player-header-controls">
          <button
            type="button"
            id="subtitles-toggle"
            class="quiz-toggle is-on"
            role="switch"
            aria-checked="true"
            title="Toggle Chinese subtitles"
          >
            ${icon('captions', 16)}
            <span class="toggle-text">Subs</span>
          </button>

          <button
            type="button"
            id="quiz-mode-toggle"
            class="quiz-toggle is-on"
            role="switch"
            aria-checked="true"
            title="Toggle automatic pause quizzes"
          >
            ${icon('book-open', 16)}
            <span class="quiz-toggle-label">Quiz: <span class="quiz-toggle-state">ON</span></span>
          </button>

          <button type="button" id="open-drawer-btn" class="btn btn-secondary btn-sm">
            ${icon('list', 16)}
            <span id="drawer-btn-label">Stops</span>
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

      <!-- Synced Chinese subtitle line at the bottom (toggleable) -->
      <div id="subtitle-overlay" class="subtitle-overlay" hidden>
        <button type="button" id="subtitle-line-btn" class="subtitle-line" lang="zh-CN"></button>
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

      <!-- Subtle tap-to-reveal corner button visible only while controls are faded -->
      <button
        type="button"
        id="tap-reveal-corner"
        class="tap-reveal-corner"
        aria-label="Show controls"
        title="Show controls"
      >
        ${icon('list', 16)}
      </button>

      <!-- Bottom playback & next-stop status bar (fades with top bar) -->
      <footer class="immersive-bottombar" id="immersive-bottombar">
        <div class="status-left">
          <div class="seek-controls" role="group" aria-label="Seek 10 seconds">
            <button type="button" id="seek-back-10-btn" class="btn btn-ghost btn-sm seek-step-btn" aria-label="Rewind 10 seconds" title="Back 10 seconds">
              ${icon('rotate-ccw', 15)}
              <span>10s</span>
            </button>
            <button type="button" id="seek-fwd-10-btn" class="btn btn-ghost btn-sm seek-step-btn" aria-label="Skip forward 10 seconds" title="Forward 10 seconds">
              <span>10s</span>
              ${icon('rotate-cw', 15)}
            </button>
          </div>
          <span class="time-readout" id="current-time-readout">0:00</span>
          <span class="status-hint" id="next-stop-readout">Loading episode…</span>
        </div>
        <div class="status-right">
          <button type="button" id="quick-manual-clip-btn" class="btn btn-ghost btn-sm">
            ${icon('plus', 15)}
            <span>Manual Clip</span>
          </button>
        </div>
      </footer>

      <!-- Slide-over Paper Stops Drawer -->
      <div id="stops-drawer-backdrop" class="drawer-backdrop" hidden>
        <aside class="stops-drawer paper-sheet" aria-label="Episode stops">
          <div class="drawer-header">
            <div>
              <h2 class="modal-title">Episode Stops</h2>
              <span id="drawer-subtitle" class="modal-subtitle">0 stops</span>
            </div>
            <button type="button" id="close-drawer-btn" class="icon-btn" aria-label="Close stops drawer">
              ${icon('x', 18)}
            </button>
          </div>

          <div class="drawer-toolbar">
            <button type="button" id="drawer-analyze-btn" class="btn btn-secondary btn-sm">
              ${icon('sliders', 15)}
              <span>Word List / Subtitles</span>
            </button>
            <button type="button" id="drawer-manual-clip-btn" class="btn btn-ghost btn-sm">
              ${icon('plus', 15)}
              <span>Manual Clip</span>
            </button>
          </div>

          <div id="clips-list" class="clips-list drawer-clips-list"></div>
        </aside>
      </div>
    </div>
  `;

  const shellEl = container.querySelector('#immersive-shell');
  const backBtn = container.querySelector('#back-home-btn');
  const titleEl = container.querySelector('#player-video-title');
  const subtitlesToggleBtn = container.querySelector('#subtitles-toggle');
  const quizToggleBtn = container.querySelector('#quiz-mode-toggle');
  const openDrawerBtn = container.querySelector('#open-drawer-btn');
  const drawerBtnLabel = container.querySelector('#drawer-btn-label');
  const themeBtn = container.querySelector('#theme-toggle-btn');

  const tapRevealTopBtn = container.querySelector('#tap-reveal-top');
  const tapRevealCornerBtn = container.querySelector('#tap-reveal-corner');
  const subtitleOverlayEl = container.querySelector('#subtitle-overlay');
  const subtitleLineBtn = container.querySelector('#subtitle-line-btn');
  const skipIntroBtn = container.querySelector('#skip-intro-btn');
  const skipIntroMeta = container.querySelector('#skip-intro-meta');
  const seekBack10Btn = container.querySelector('#seek-back-10-btn');
  const seekFwd10Btn = container.querySelector('#seek-fwd-10-btn');
  const timeReadoutEl = container.querySelector('#current-time-readout');
  const nextStopReadoutEl = container.querySelector('#next-stop-readout');
  const quickManualClipBtn = container.querySelector('#quick-manual-clip-btn');
  const ytFallbackEl = container.querySelector('#yt-player-fallback');

  const drawerBackdropEl = container.querySelector('#stops-drawer-backdrop');
  const drawerSubtitleEl = container.querySelector('#drawer-subtitle');
  const closeDrawerBtn = container.querySelector('#close-drawer-btn');
  const drawerAnalyzeBtn = container.querySelector('#drawer-analyze-btn');
  const drawerManualClipBtn = container.querySelector('#drawer-manual-clip-btn');
  const clipsListEl = container.querySelector('#clips-list');

  const unsubTheme = onThemeChange(() => {
    themeBtn.innerHTML = themeIcon();
  });

  themeBtn.addEventListener('click', () => {
    resetControlsTimer();
    toggleTheme();
  });

  // --- Controls Auto-Fade (3s while playing, returns on tap) ---

  function clearFadeTimer() {
    if (fadeTimer !== null) {
      window.clearTimeout(fadeTimer);
      fadeTimer = null;
    }
  }

  function setControlsVisible(visible) {
    controlsVisible = visible;
    shellEl.classList.toggle('controls-hidden', !visible);
  }

  function scheduleControlsFade() {
    clearFadeTimer();
    if (destroyed || drawerOpen || activeModal) return;
    const isPlaying = ytController?.isPlaying?.();
    if (!isPlaying) return;
    fadeTimer = window.setTimeout(() => {
      if (!destroyed && !drawerOpen && !activeModal && ytController?.isPlaying?.()) {
        setControlsVisible(false);
      }
    }, CONTROLS_FADE_MS);
  }

  function resetControlsTimer() {
    setControlsVisible(true);
    scheduleControlsFade();
  }

  tapRevealTopBtn.addEventListener('click', resetControlsTimer);
  tapRevealCornerBtn.addEventListener('click', resetControlsTimer);
  subtitleLineBtn.addEventListener('click', resetControlsTimer);

  // --- Drawer ---

  function setDrawerOpen(open) {
    drawerOpen = open;
    drawerBackdropEl.hidden = !open;
    document.body.classList.toggle('modal-open', open || Boolean(activeModal));
    if (open) {
      clearFadeTimer();
      setControlsVisible(true);
    } else {
      scheduleControlsFade();
    }
    updateSkipIntroButton(currentTimeDisplay);
  }

  openDrawerBtn.addEventListener('click', () => setDrawerOpen(true));
  closeDrawerBtn.addEventListener('click', () => setDrawerOpen(false));
  drawerBackdropEl.addEventListener('click', (e) => {
    if (e.target === drawerBackdropEl) setDrawerOpen(false);
  });

  // --- Toggles ---

  function updateSubtitlesToggleUI() {
    subtitlesToggleBtn.classList.toggle('is-on', subtitlesEnabled);
    subtitlesToggleBtn.setAttribute('aria-checked', String(subtitlesEnabled));
    const textEl = subtitlesToggleBtn.querySelector('.toggle-text');
    if (textEl) {
      textEl.textContent = subtitlesEnabled ? 'Subs: ON' : 'Subs: OFF';
    }
    updateSubtitleDisplay(currentTimeDisplay);
  }

  function updateQuizToggleUI() {
    quizToggleBtn.classList.toggle('is-on', quizMode);
    quizToggleBtn.setAttribute('aria-checked', String(quizMode));
    quizToggleBtn.querySelector('.quiz-toggle-label').innerHTML =
      `Quiz: <span class="quiz-toggle-state">${quizMode ? 'ON' : 'OFF'}</span>`;
    updateNextStopReadout(currentTimeDisplay);
  }

  function findActiveSubtitleLine(timeSec) {
    if (!transcriptLines || transcriptLines.length === 0) return null;
    for (let i = 0; i < transcriptLines.length; i++) {
      const line = transcriptLines[i];
      const end = line.start + Math.max(0.8, line.dur || 2.5);
      if (timeSec >= line.start && timeSec <= end + 0.1) {
        return line;
      }
      if (line.start > timeSec) break;
    }
    return null;
  }

  function updateSubtitleDisplay(timeSec) {
    if (!subtitlesEnabled || transcriptLines.length === 0 || activeModal) {
      subtitleOverlayEl.hidden = true;
      return;
    }
    const line = findActiveSubtitleLine(timeSec);
    if (!line || !line.text) {
      subtitleOverlayEl.hidden = true;
      lastSubtitleText = '';
      return;
    }
    subtitleOverlayEl.hidden = false;
    if (line.text !== lastSubtitleText) {
      lastSubtitleText = line.text;
      subtitleLineBtn.textContent = line.text;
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

  function updateNextStopReadout(timeSec) {
    if (clips.length === 0) {
      nextStopReadoutEl.textContent = 'No stops set — open Stops to analyze or add clips';
      return;
    }
    if (!quizMode) {
      nextStopReadoutEl.textContent = 'Quiz Mode off';
      return;
    }
    const next = clips.find(
      (c) => !triggeredClipIds.has(c.id) && c.timestamp >= timeSec - 0.5
    );
    if (next) {
      nextStopReadoutEl.textContent = `Next pause at ${formatTime(next.timestamp)}`;
    } else {
      nextStopReadoutEl.textContent = 'All episode stops completed';
    }
  }

  function renderClipsList() {
    const label = clips.length === 1 ? '1 stop' : `${clips.length} stops`;
    drawerBtnLabel.textContent = `Stops (${clips.length})`;
    drawerSubtitleEl.textContent = label;
    updateNextStopReadout(currentTimeDisplay);

    if (clips.length === 0) {
      clipsListEl.innerHTML = `
        <div class="clips-empty">
          <p>No stops saved for this episode yet.</p>
          <p class="muted-small">Open <strong>Word List / Subtitles</strong> to auto-pick words, or add a manual clip.</p>
        </div>
      `;
      return;
    }

    clipsListEl.innerHTML = clips
      .map((clip) => {
        const metaTags = [];
        if (clip.isChengyu) {
          metaTags.push('<span class="tag tag-accent">Chengyu</span>');
        } else if (clip.hskLevel) {
          metaTags.push(`<span class="tag">HSK ${clip.hskLevel}</span>`);
        } else if (!clip.autoGenerated) {
          metaTags.push(`<span class="tag">${clip.type === 'character' ? 'Char' : 'Manual'}</span>`);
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
                      : clip.note
                        ? `<span class="clip-note">${escapeHtml(clip.note)}</span>`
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
  }

  async function refreshClips() {
    clips = await listClipsForVideo(videoId);
    renderClipsList();
  }

  // --- Replay Line Support ---

  function handleReplayLine({ start, end, onDone }) {
    const safeStart = Math.max(0, Number(start) || 0);
    const safeEnd = Math.max(safeStart + 1.2, (Number(end) || safeStart + 2.5) + 0.2);

    activeReplay = {
      start: safeStart,
      end: safeEnd,
      onDone,
    };

    lastPolledTime = safeStart;
    ytController?.seekTo(safeStart, true);
    ytController?.play();

    // Return cancel function in case user clicks "Back to card" early
    return () => {
      activeReplay = null;
      ytController?.pause();
    };
  }

  // --- Quiz Trigger ---

  function triggerQuizForClip(clip, { resumeAfter = true } = {}) {
    if (activeModal) return;
    setDrawerOpen(false);
    clearFadeTimer();
    ytController?.pause();
    triggeredClipIds.add(clip.id);
    subtitleOverlayEl.hidden = true;

    // Manual character-only clips can open handwriting directly; auto stops & phrases open Pause Quiz → Teach Card
    if (!clip.autoGenerated && clip.type === 'character') {
      activeModal = openQuizModal({
        clip,
        onGraded(updatedClip) {
          const idx = clips.findIndex((c) => c.id === updatedClip.id);
          if (idx >= 0) {
            clips[idx] = updatedClip;
            renderClipsList();
          }
        },
        onContinue(shouldResume) {
          activeModal = null;
          updateSubtitleDisplay(currentTimeDisplay);
          if (shouldResume && resumeAfter) {
            ytController?.play();
            scheduleControlsFade();
          }
        },
      });
      return;
    }

    activeModal = openPauseQuizModal({
      clip,
      onReplayLine: handleReplayLine,
      onGraded(updatedClip) {
        const idx = clips.findIndex((c) => c.id === updatedClip.id);
        if (idx >= 0) {
          clips[idx] = updatedClip;
          renderClipsList();
        }
      },
      async onMarkedKnown(knownClip) {
        await deleteClip(knownClip.id);
        triggeredClipIds.delete(knownClip.id);
        await refreshClips();
      },
      onContinue(shouldResume) {
        activeModal = null;
        activeReplay = null;
        updateSubtitleDisplay(currentTimeDisplay);
        updateSkipIntroButton(currentTimeDisplay);
        updateNextStopReadout(currentTimeDisplay);
        if (shouldResume && resumeAfter) {
          ytController?.play();
          scheduleControlsFade();
        }
      },
    });
    updateSkipIntroButton(currentTimeDisplay);
  }

  function openManualClipDialog() {
    if (activeModal) return;
    setDrawerOpen(false);
    clearFadeTimer();
    ytController?.pause();
    const capturedTime = ytController?.isReady()
      ? ytController.getCurrentTime()
      : currentTimeDisplay;

    activeModal = openClipModal({
      videoId,
      timestamp: capturedTime,
      onSaved: async (savedClip) => {
        activeModal = null;
        triggeredClipIds.add(savedClip.id);
        await refreshClips();
      },
      onClose: () => {
        activeModal = null;
      },
    });
  }

  // --- 250ms Playback Polling ---

  function pollPlayback() {
    if (destroyed || !ytController || !ytController.isReady()) return;

    const nowTime = ytController.getCurrentTime();
    currentTimeDisplay = nowTime;
    timeReadoutEl.textContent = formatTime(nowTime);

    // Periodically save playback progress (every 5s) so reopening an episode resumes where you left off
    const nowMs = Date.now();
    if (nowTime >= 5 && nowMs - lastSavedProgressAt >= 5000) {
      lastSavedProgressAt = nowMs;
      saveVideoProgress(videoId, nowTime, ytController.getDuration()).catch(() => {});
    }

    // Handle active Replay Line auto-pause
    if (activeReplay) {
      if (nowTime >= activeReplay.end) {
        const done = activeReplay.onDone;
        activeReplay = null;
        ytController.pause();
        done?.();
      }
      lastPolledTime = nowTime;
      return;
    }

    updateSubtitleDisplay(nowTime);
    updateSkipIntroButton(nowTime);
    updateNextStopReadout(nowTime);

    // Reset triggered stops if user sought back past them
    for (const clip of clips) {
      if (triggeredClipIds.has(clip.id) && nowTime < clip.timestamp - 0.5) {
        triggeredClipIds.delete(clip.id);
      }
    }

    const isPlaying = ytController.getPlayerState() === YT_STATE.PLAYING;
    if (quizMode && isPlaying && !activeModal && !drawerOpen) {
      const delta = nowTime - lastPolledTime;
      if (delta >= 0 && delta <= 2.5) {
        for (const clip of clips) {
          if (triggeredClipIds.has(clip.id)) continue;
          const crossed =
            (lastPolledTime < clip.timestamp && nowTime >= clip.timestamp) ||
            (clip.timestamp === 0 && lastPolledTime === 0 && nowTime >= 0.1);
          if (crossed) {
            lastPolledTime = nowTime;
            triggerQuizForClip(clip, { resumeAfter: true });
            return;
          }
        }
      }
    }

    lastPolledTime = nowTime;
  }

  function startPolling() {
    stopPolling();
    pollTimer = window.setInterval(pollPlayback, POLL_INTERVAL_MS);
  }

  function stopPolling() {
    if (pollTimer !== null) {
      window.clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  // --- Event Listeners ---

  backBtn.addEventListener('click', () => onBack?.());
  drawerAnalyzeBtn.addEventListener('click', () => {
    setDrawerOpen(false);
    onAnalyze?.();
  });

  subtitlesToggleBtn.addEventListener('click', async () => {
    resetControlsTimer();
    subtitlesEnabled = !subtitlesEnabled;
    updateSubtitlesToggleUI();
    await setSetting('subtitlesEnabled', subtitlesEnabled);
  });

  quizToggleBtn.addEventListener('click', async () => {
    resetControlsTimer();
    quizMode = !quizMode;
    updateQuizToggleUI();
    await setSetting('quizModeEnabled', quizMode);
  });

  quickManualClipBtn.addEventListener('click', openManualClipDialog);
  drawerManualClipBtn.addEventListener('click', openManualClipDialog);

  function seekByDelta(deltaSeconds) {
    resetControlsTimer();
    const base = ytController?.isReady() ? ytController.getCurrentTime() : currentTimeDisplay;
    const duration = ytController?.isReady() ? ytController.getDuration() : 0;
    let target = Math.max(0, base + deltaSeconds);
    if (duration > 0) target = Math.min(duration, target);

    if (deltaSeconds < 0) {
      // Seeking back resets any stops ahead of the new position so they can quiz again
      for (const c of clips) {
        if (c.timestamp > target - 0.5) {
          triggeredClipIds.delete(c.id);
        }
      }
    } else {
      // Seeking forward marks skipped stops as passed so they don't pop retroactively
      for (const c of clips) {
        if (c.timestamp <= target) {
          triggeredClipIds.add(c.id);
        }
      }
    }

    lastPolledTime = target;
    currentTimeDisplay = target;
    timeReadoutEl.textContent = formatTime(target);
    updateSubtitleDisplay(target);
    updateSkipIntroButton(target);
    updateNextStopReadout(target);
    ytController?.seekTo(target, true);
  }

  seekBack10Btn.addEventListener('click', () => seekByDelta(-10));
  seekFwd10Btn.addEventListener('click', () => seekByDelta(10));

  skipIntroBtn.addEventListener('click', () => {
    const targetTime = Number(skipIntroBtn.dataset.targetTime);
    if (!Number.isFinite(targetTime)) return;
    if (skipIntroBtn.dataset.isDetected !== '1') {
      manualSkipDismissed = true;
    }

    // Mark stops before targetTime as already passed so skipping the intro never pops old quizzes
    for (const c of clips) {
      if (c.timestamp <= targetTime) {
        triggeredClipIds.add(c.id);
      } else {
        triggeredClipIds.delete(c.id);
      }
    }

    lastPolledTime = targetTime;
    currentTimeDisplay = targetTime;
    timeReadoutEl.textContent = formatTime(targetTime);
    updateSubtitleDisplay(targetTime);
    updateSkipIntroButton(targetTime);
    updateNextStopReadout(targetTime);
    ytController?.seekTo(targetTime, true);
    ytController?.play();
    scheduleControlsFade();
  });

  clipsListEl.addEventListener('click', async (e) => {
    const actionEl = e.target.closest('[data-action]');
    if (!actionEl) return;
    const action = actionEl.dataset.action;
    const clipId = actionEl.dataset.clipId;
    const clip = clips.find((c) => c.id === clipId);
    if (!clip) return;

    if (action === 'seek') {
      const seekTarget = Math.max(0, clip.lineStart != null ? clip.lineStart : clip.timestamp);
      for (const c of clips) {
        if (c.timestamp >= seekTarget) {
          triggeredClipIds.delete(c.id);
        }
      }
      if (clip.lineStart == null) {
        triggeredClipIds.add(clip.id);
      }
      lastPolledTime = seekTarget;
      currentTimeDisplay = seekTarget;
      timeReadoutEl.textContent = formatTime(seekTarget);
      updateSubtitleDisplay(seekTarget);
      setDrawerOpen(false);
      ytController?.seekTo(seekTarget, true);
      ytController?.play();
      return;
    }

    if (action === 'quiz') {
      triggerQuizForClip(clip, { resumeAfter: false });
      return;
    }

    if (action === 'edit') {
      if (activeModal) return;
      setDrawerOpen(false);
      ytController?.pause();
      activeModal = openClipModal({
        videoId,
        clip,
        onSaved: async () => {
          activeModal = null;
          await refreshClips();
        },
        onDeleted: async () => {
          activeModal = null;
          await refreshClips();
        },
        onClose: () => {
          activeModal = null;
        },
      });
      return;
    }

    if (action === 'delete') {
      const confirmed = window.confirm(`Delete stop "${clip.hanzi || clip.meaning}"?`);
      if (!confirmed) return;
      await deleteClip(clip.id);
      triggeredClipIds.delete(clip.id);
      await refreshClips();
    }
  });

  // --- Initialize ---

  async function init() {
    const [savedVideo, savedQuizMode, savedSubs, cachedTr] = await Promise.all([
      getVideo(videoId),
      getSetting('quizModeEnabled', true),
      getSetting('subtitlesEnabled', true),
      getTranscript(videoId),
    ]);
    if (destroyed) return;

    quizMode = savedQuizMode !== false;
    // If the episode already has burned-in subtitles (read via Gemini OCR), hide DramaClip's overlay by default
    // so you don't see duplicate Chinese subtitles; user can still toggle "Subs" ON anytime.
    const isBurnedIn = cachedTr?.source === 'gemini-ocr';
    subtitlesEnabled = isBurnedIn ? false : savedSubs !== false;
    transcriptLines = cachedTr?.lines || [];
    introWindows = detectIntroWindows(transcriptLines);

    updateQuizToggleUI();
    updateSubtitlesToggleUI();
    updateSkipIntroButton(initialTime != null ? initialTime : 0);

    video = savedVideo || {
      id: videoId,
      title: `YouTube Video (${videoId})`,
      thumbnailUrl: `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`,
    };
    titleEl.textContent = video.title;

    await refreshClips();
    if (destroyed) return;

    // Show the first subtitle if available at t=0
    updateSubtitleDisplay(0);

    try {
      ytController = await createYouTubeController('yt-player-mount', videoId, {
        onStateChange: (state) => {
          if (destroyed) return;
          const t = ytController?.getCurrentTime?.() ?? currentTimeDisplay;
          currentTimeDisplay = t;
          timeReadoutEl.textContent = formatTime(t);
          updateSubtitleDisplay(t);
          updateSkipIntroButton(t);
          if (state === YT_STATE.PLAYING) {
            scheduleControlsFade();
          } else if (state === YT_STATE.PAUSED || state === YT_STATE.ENDED) {
            clearFadeTimer();
            setControlsVisible(true);
            saveVideoProgress(videoId, t, ytController?.getDuration?.() || 0).catch(() => {});
          }
        },
        onError: (code) => {
          if (destroyed) return;
          ytFallbackEl.hidden = false;
          ytFallbackEl.innerHTML = `
            <p>YouTube player reported an error (code ${escapeHtml(code)}).</p>
            <p class="muted-small">Open <strong>Stops</strong> above to review and practice this episode's words.</p>
          `;
        },
      });
      if (destroyed) return;

      const ytTitle = ytController?.getVideoTitle();
      const ytDuration = ytController?.getDuration?.() || 0;
      if ((ytTitle && ytTitle !== video.title) || (ytDuration > 0 && ytDuration !== video.duration)) {
        video = await saveVideo({
          ...video,
          title: ytTitle || video.title,
          duration: ytDuration || video.duration || 0,
        });
        if (!destroyed) titleEl.textContent = video.title;
      }

      const resumeTime =
        initialTime != null && Number.isFinite(initialTime) && initialTime >= 0
          ? initialTime
          : video?.lastPosition >= 15
            ? video.lastPosition
            : null;

      if (resumeTime != null) {
        // Mark stops before resume point as already passed so resuming mid-episode doesn't pop old quizzes
        for (const c of clips) {
          if (c.timestamp <= resumeTime) {
            triggeredClipIds.add(c.id);
          }
        }
        lastPolledTime = resumeTime;
        currentTimeDisplay = resumeTime;
        timeReadoutEl.textContent = formatTime(resumeTime);
        updateSubtitleDisplay(resumeTime);
        updateSkipIntroButton(resumeTime);
        updateNextStopReadout(resumeTime);
        ytController.seekTo(resumeTime, true);
        if (initialTime != null) {
          ytController.play();
        }
      } else {
        const cur = ytController.getCurrentTime();
        currentTimeDisplay = cur;
        updateSkipIntroButton(cur);
      }

      startPolling();
    } catch (err) {
      if (destroyed) return;
      ytFallbackEl.hidden = false;
      ytFallbackEl.innerHTML = `
        <p>Could not load YouTube player.</p>
        <p class="muted-small">${escapeHtml(err?.message || 'Check your internet connection.')} Open <strong>Stops</strong> above to practice this episode's words.</p>
      `;
    }
  }

  init();

  return {
    destroy() {
      destroyed = true;
      if (currentTimeDisplay >= 5) {
        saveVideoProgress(videoId, currentTimeDisplay, ytController?.getDuration?.() || 0).catch(() => {});
      }
      unsubTheme();
      clearFadeTimer();
      stopPolling();
      activeModal?.close?.();
      activeModal = null;
      activeReplay = null;
      document.body.classList.remove('modal-open');
      ytController?.destroy?.();
      ytController = null;
    },
  };
}
