import { pinyin as computePinyin } from 'pinyin-pro';
import {
  getPhraseFeedback,
  markWordKnown,
  recordClipQuizResult,
  recordDeckReview,
  saveClipTranslation,
} from '../db.js';
import { clearPhraseFeedback, submitPhraseFeedback } from '../feedback.js';
import { holdFocus } from '../focus.js';
import { fetchSentenceTranslation, gradeAnswer } from '../grader.js';
import { icon } from '../icons.js';
import { formatDueLabel } from '../sm2.js';
import { escapeHtml, extractHanziChars, formatTime } from '../utils.js';
import { openQuizModal } from './quizModal.js';

function highlightWord(sentence, word) {
  if (!sentence) return '';
  if (!word) return escapeHtml(sentence);
  const idx = sentence.indexOf(word);
  if (idx === -1) return escapeHtml(sentence);
  return (
    escapeHtml(sentence.slice(0, idx)) +
    `<mark class="word-highlight">${escapeHtml(sentence.slice(idx, idx + word.length))}</mark>` +
    escapeHtml(sentence.slice(idx + word.length))
  );
}

function renderLineWithPinyin(sentence, highlightTerm = '') {
  if (!sentence) return '';
  const items = computePinyin(sentence, { type: 'all' });
  const matchStart = highlightTerm ? sentence.indexOf(highlightTerm) : -1;
  const matchEnd = matchStart >= 0 ? matchStart + highlightTerm.length : -1;

  let html = '';
  let offset = 0;
  let inMark = false;

  for (const item of items) {
    const start = offset;
    const ch = item.origin || '';
    offset += ch.length;

    const shouldMark = matchStart >= 0 && start >= matchStart && start < matchEnd;
    if (shouldMark && !inMark) {
      html += '<mark class="word-highlight">';
      inMark = true;
    } else if (!shouldMark && inMark) {
      html += '</mark>';
      inMark = false;
    }

    if (item.isZh && item.pinyin) {
      html += `<ruby class="py-ruby">${escapeHtml(ch)}<rt>${escapeHtml(item.pinyin)}</rt></ruby>`;
    } else {
      html += escapeHtml(ch);
    }
  }

  if (inMark) html += '</mark>';
  return html;
}

function buildContextLinesHtml(clip, showPinyin, { fullScene = false } = {}) {
  const highlightTerm = clip.isListeningCheckpoint ? '' : clip.hanzi;
  if (fullScene && Array.isArray(clip.sceneLines) && clip.sceneLines.length >= 2) {
    return clip.sceneLines
      .map((line, idx) => {
        const isLast = idx === clip.sceneLines.length - 1;
        const term = isLast ? highlightTerm : '';
        const cls = isLast ? 'context-target-line' : 'context-prev-line';
        const inner = showPinyin
          ? renderLineWithPinyin(line, term)
          : term
            ? highlightWord(line, term)
            : escapeHtml(line);
        return `<div class="${cls}${showPinyin ? ' has-pinyin' : ''}">${inner}</div>`;
      })
      .join('');
  }
  const prevHtml = clip.contextPrevLine
    ? `<div class="context-prev-line${showPinyin ? ' has-pinyin' : ''}">${
        showPinyin
          ? renderLineWithPinyin(clip.contextPrevLine)
          : escapeHtml(clip.contextPrevLine)
      }</div>`
    : '';
  const mainHtml = `<div class="context-target-line${showPinyin ? ' has-pinyin' : ''}">${
    showPinyin
      ? renderLineWithPinyin(clip.sentence, highlightTerm)
      : highlightWord(clip.sentence, highlightTerm)
  }</div>`;
  return prevHtml + mainHtml;
}

function getSpeechRecognitionCtor() {
  if (typeof window === 'undefined') return null;
  return window.SpeechRecognition || window.webkitSpeechRecognition || null;
}

/**
 * Open the Pause Quiz ("What does this mean?") → Teach Card flashcard overlay.
 * Slides up over a flat 40% black overlay on top of the paused video.
 */
export function openPauseQuizModal({
  clip,
  studyMode = 'reading',
  onReplayLine,
  onReplayWithCC,
  onToggleReplayPause,
  onWatchMoment,
  onGraded,
  onMarkedKnown,
  onContinue,
  continueLabel = 'Continue',
  progressLabel = '',
}) {
  const isListeningMode = studyMode === 'listening';
  const isCheckpoint = Boolean(clip.isListeningCheckpoint);
  const overlay = document.createElement('div');
  overlay.className = 'modal-backdrop pause-quiz-backdrop';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-labelledby', 'pause-quiz-title');

  document.body.classList.add('modal-open');

  let stage = 'quiz'; // 'quiz' | 'teach'
  let textRevealed = !isListeningMode;
  let pinyinVisible = false;
  let lineVisible = true;
  let hasReplayedWithCC = false;
  let lastUserAnswer = '';
  let lastResult = null; // { verdict, feedback, translation, source, nextDueLabel, rating }
  let isReplaying = false;
  let replayPaused = false;
  let activeReplayInfo = null; // { startSec, withCC, playbackRate }
  let isGrading = false;
  let isListening = false;
  let voiceStatusText = '';
  let recognition = null;
  let cancelReplayFn = null;
  let activeHandwritingModal = null;
  let feedbackRating = null; // 'useful' | 'not_useful' | null
  let feedbackNote = '';
  let closed = false;

  const SpeechRecognitionCtor = getSpeechRecognitionCtor();
  const hanziChars = extractHanziChars(clip.hanzi);
  const canPracticeWriting = hanziChars.length >= 1 && hanziChars.length <= 2;

  function stopVoiceRecognition() {
    if (recognition) {
      try {
        recognition.onresult = null;
        recognition.onerror = null;
        recognition.onend = null;
        recognition.abort();
      } catch {
        // Ignore abort errors
      }
      recognition = null;
    }
    isListening = false;
    if (voiceStatusText.startsWith('Listening')) voiceStatusText = '';
  }

  function cleanupAndClose(shouldResume = true, { dismissed = false } = {}) {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKeyDown);
    stopVoiceRecognition();
    if (cancelReplayFn) {
      cancelReplayFn();
      cancelReplayFn = null;
    }
    if (activeHandwritingModal) {
      activeHandwritingModal.close();
      activeHandwritingModal = null;
    }
    document.body.classList.remove('modal-open');
    overlay.remove();
    releaseFocus();
    onContinue?.(shouldResume, { dismissed });
  }

  let backdropPointerDown = false;
  overlay.addEventListener('pointerdown', (e) => {
    backdropPointerDown = e.target === overlay;
  });
  overlay.addEventListener('click', (e) => {
    // Tapping outside also puts the iPad keyboard away, so it must never throw out a typed answer
    const hasTypedAnswer = Boolean(overlay.querySelector('#pause-answer-input')?.value.trim());
    if (backdropPointerDown && e.target === overlay && !closed && !activeHandwritingModal && !hasTypedAnswer) {
      cleanupAndClose(true, { dismissed: true });
    }
    backdropPointerDown = false;
  });

  function hasLineTimingAvailable() {
    return clip.lineStart != null || clip.timestamp > 0;
  }

  function onKeyDown(e) {
    // Safari reports the key that closes a Pinyin candidate list as 229 without isComposing
    if (closed || activeHandwritingModal || e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      cleanupAndClose(true, { dismissed: true });
      return;
    }

    if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;

    const target = e.target;
    const tag = target?.tagName;
    const isEditable =
      tag === 'INPUT' ||
      tag === 'TEXTAREA' ||
      tag === 'SELECT' ||
      Boolean(target?.isContentEditable);
    if (isEditable) return;

    if (e.code === 'Space' && isReplaying && onToggleReplayPause) {
      e.preventDefault();
      toggleReplayPauseUI();
      return;
    }

    if (e.key === 'r' || e.key === 'R') {
      if (isReplaying || isGrading || !hasLineTimingAvailable()) return;
      if (stage === 'teach' && isListeningMode && onReplayWithCC) {
        e.preventDefault();
        startReplay({ withCC: true });
      } else if (onReplayLine) {
        if (stage === 'quiz') {
          const input = overlay.querySelector('#pause-answer-input');
          if (input) lastUserAnswer = input.value;
        }
        e.preventDefault();
        startReplay({ withCC: false });
      }
      return;
    }

    if (e.key === 'Enter' && stage === 'teach' && !isReplaying && !needsSelfCheck()) {
      if (tag === 'BUTTON' || tag === 'A') return;
      e.preventDefault();
      cleanupAndClose(true);
    }
  }
  document.addEventListener('keydown', onKeyDown);

  function getReplayWindow() {
    const rawLineStart = clip.lineStart != null ? clip.lineStart : Math.max(0, clip.timestamp - 3);
    const rawLineEnd = clip.lineEnd != null ? clip.lineEnd : clip.timestamp;
    const lineEnd = rawLineEnd + 0.6;
    // Go back far enough for real scene context: include previous setup line (capped at 14s total lead-in)
    // or fall back to 5 full seconds before the target line starts.
    let replayStart = Math.max(0, rawLineStart - 5);
    if (
      isListeningMode &&
      clip.sceneStart != null &&
      Number.isFinite(clip.sceneStart) &&
      rawLineEnd - clip.sceneStart <= 26
    ) {
      replayStart = Math.max(0, clip.sceneStart - 0.8);
    } else if (
      clip.contextPrevLineStart != null &&
      Number.isFinite(clip.contextPrevLineStart) &&
      rawLineStart - clip.contextPrevLineStart <= 14
    ) {
      replayStart = Math.max(0, clip.contextPrevLineStart - 1.2);
    }
    return { start: replayStart, end: lineEnd };
  }

  function startReplay({ withCC = false, playbackRate = null } = {}) {
    if (closed || activeHandwritingModal || isReplaying) return;
    const effectiveWithCC = Boolean(withCC && onReplayWithCC);
    const replayHandler = effectiveWithCC ? onReplayWithCC : onReplayLine;
    if (!replayHandler) return;
    stopVoiceRecognition();
    isReplaying = true;
    replayPaused = false;
    if (effectiveWithCC) {
      hasReplayedWithCC = true;
    }
    overlay.classList.add('is-replaying');
    const win = getReplayWindow();
    activeReplayInfo = { startSec: win.start, withCC: effectiveWithCC, playbackRate };
    renderReplayBanner(activeReplayInfo);

    const payload = {
      start: win.start,
      end: win.end,
      forceCC: effectiveWithCC,
      onDone: () => {
        isReplaying = false;
        replayPaused = false;
        activeReplayInfo = null;
        cancelReplayFn = null;
        overlay.classList.remove('is-replaying');
        if (!closed && !activeHandwritingModal) render();
      },
    };
    if (typeof playbackRate === 'number' && Number.isFinite(playbackRate)) {
      payload.playbackRate = playbackRate;
    }

    const cancel = replayHandler(payload);
    if (isReplaying && typeof cancel === 'function') {
      cancelReplayFn = cancel;
    }
  }

  function stopReplayEarly() {
    if (closed || !isReplaying) return;
    if (cancelReplayFn) {
      cancelReplayFn();
      cancelReplayFn = null;
    }
    isReplaying = false;
    replayPaused = false;
    activeReplayInfo = null;
    overlay.classList.remove('is-replaying');
    if (!activeHandwritingModal) render();
  }

  function toggleReplayPauseUI() {
    if (closed || !isReplaying || !onToggleReplayPause) return;
    replayPaused = Boolean(onToggleReplayPause());
    renderReplayBanner(activeReplayInfo);
  }

  function renderReplayBanner(info = activeReplayInfo) {
    const startSec = info?.startSec ?? getReplayWindow().start;
    const withCC = Boolean(info?.withCC);
    const rate = info?.playbackRate;
    const speedLabel =
      typeof rate === 'number' && Number.isFinite(rate) && rate < 1 ? ` at ${rate}×` : '';
    const prefix = replayPaused
      ? withCC
        ? 'Paused with CC'
        : 'Replay paused'
      : withCC
        ? 'Replaying with CC'
        : 'Replaying scene';

    overlay.innerHTML = `
      <div class="replay-bar paper-sheet" aria-live="polite">
        <div class="replay-bar-left">
          ${icon(replayPaused ? 'pause' : withCC ? 'captions' : 'volume', 17)}
          <span>${escapeHtml(
            replayPaused ? `${prefix}${speedLabel}` : `${prefix}${speedLabel} from ${formatTime(startSec)}…`
          )}</span>
        </div>
        <div class="replay-bar-actions">
          ${
            onToggleReplayPause
              ? `<button type="button" id="replay-pause-btn" class="btn btn-secondary btn-sm" aria-pressed="${replayPaused ? 'true' : 'false'}">
                  ${icon(replayPaused ? 'play' : 'pause', 14)}
                  <span>${replayPaused ? 'Resume' : 'Pause'}</span>
                </button>`
              : ''
          }
          <button type="button" id="replay-return-btn" class="btn btn-secondary btn-sm">
            <span>Back to card</span>
          </button>
        </div>
      </div>
    `;
    overlay.querySelector('#replay-pause-btn')?.addEventListener('click', toggleReplayPauseUI);
    overlay.querySelector('#replay-return-btn')?.addEventListener('click', stopReplayEarly);
  }

  async function handleMarkKnown(btn) {
    if (closed || isReplaying || isGrading || activeHandwritingModal) return;
    if (btn) btn.disabled = true;
    stopVoiceRecognition();
    try {
      await markWordKnown(clip.hanzi);
    } catch {
      if (btn && !closed && !isReplaying) btn.disabled = false;
      return;
    }
    if (closed) return;
    onMarkedKnown?.(clip);
    cleanupAndClose(true);
  }

  function needsSelfCheck() {
    return lastResult?.verdict === 'unsure' && !isCheckpoint;
  }

  async function saveResult(verdict) {
    const grade = verdict === 'correct' ? 'perfect' : verdict === 'close' ? 'okay' : 'missed';
    // A storage hiccup must never strand the learner on "Checking…"
    const [updated, deckUpdated] = await Promise.all([
      clip.id ? recordClipQuizResult(clip.id, grade).catch(() => null) : null,
      recordDeckReview(clip, verdict).catch(() => null),
    ]);
    if (updated || deckUpdated) onGraded?.(updated || deckUpdated, deckUpdated);
    return deckUpdated;
  }

  async function enterTeachCard({
    userAnswer = '',
    verdict = 'unknown',
    feedback = '',
    translation = '',
    source = 'fuzzy',
  }) {
    if (closed || isReplaying || stage === 'teach') return;
    stopVoiceRecognition();
    lastUserAnswer = userAnswer;
    const effectiveTranslation = translation || clip.sentenceTranslation || '';
    lastResult = { verdict, feedback, translation: effectiveTranslation, source };
    stage = 'teach';

    // In Listening mode it sums up the whole scene, so show it but never save it for this one line
    if (translation && !isListeningMode && translation !== clip.sentenceTranslation) {
      clip.sentenceTranslation = translation;
      if (!isCheckpoint && clip.id) {
        saveClipTranslation(clip.id, translation).catch(() => {});
      }
    }

    const [deckUpdated, existingFeedback] = isCheckpoint
      ? [null, null]
      : await Promise.all([
          verdict === 'unsure' ? null : saveResult(verdict),
          getPhraseFeedback(clip.hanzi).catch(() => null),
        ]);
    feedbackRating = existingFeedback?.rating || null;
    feedbackNote = feedbackRating ? 'Noted' : '';
    if (deckUpdated) {
      lastResult.rating = deckUpdated.lastRating;
      lastResult.nextDueLabel = formatDueLabel(deckUpdated.dueAt);
    }

    if (closed) return;
    if (!isReplaying && !activeHandwritingModal) render();

    // If user clicked "I don't know" and we don't yet have a sentence translation, fetch one in the background
    if (!effectiveTranslation && clip.sentence && verdict !== 'unsure') {
      fetchSentenceTranslation({
        word: clip.hanzi,
        pinyin: clip.pinyin,
        meaning: clip.meaning,
        sentence: clip.sentence,
      }).then((fetched) => {
        if (!fetched || closed || stage !== 'teach') return;
        clip.sentenceTranslation = fetched;
        lastResult.translation = fetched;
        saveClipTranslation(clip.id, fetched).catch(() => {});
        const slot = overlay.querySelector('#teach-sentence-en');
        if (slot) {
          slot.textContent = fetched;
          slot.hidden = false;
        }
      });
    }
  }

  function openHandwritingPractice() {
    if (closed || isReplaying || activeHandwritingModal) return;
    overlay.hidden = true;

    activeHandwritingModal = openQuizModal({
      clip: { ...clip, type: 'character' },
      practiceOnly: true,
      onContinue() {
        activeHandwritingModal = null;
        if (!closed) {
          document.body.classList.add('modal-open');
          overlay.hidden = false;
        }
      },
    });
  }

  function renderQuizStage() {
    const hasLineTiming = hasLineTimingAvailable();
    const hideTextNow = isListeningMode && !textRevealed;

    overlay.innerHTML = `
      <div class="paper-sheet flashcard-sheet pause-quiz-card">
        <div class="quiz-header">
          <div class="quiz-header-left">
            <h2 id="pause-quiz-title" class="flashcard-kicker">${
              isListeningMode ? 'What just happened?' : 'What does this mean?'
            }</h2>
            ${
              isListeningMode
                ? '<span class="tag tag-accent">Listening</span>'
                : ''
            }
            ${
              progressLabel
                ? `<span class="tag">${escapeHtml(progressLabel)}</span>`
                : `<span class="quiz-time-pill">${escapeHtml(formatTime(clip.timestamp))}</span>`
            }
          </div>
          <div class="quiz-header-right">
            ${
              !hideTextNow && !isCheckpoint
                ? `<button type="button" id="quiz-known-btn" class="btn btn-ghost btn-sm" title="Mark as known, skip this word in future episodes">
                    ${icon('check', 15)}
                    <span>I know this</span>
                  </button>`
                : ''
            }
            <button type="button" id="quiz-skip-btn" class="icon-btn" aria-label="${progressLabel ? 'Close review' : 'Skip and keep watching'}" title="${progressLabel ? 'Close review' : 'Skip for now'}">
              ${icon('x', 17)}
            </button>
          </div>
        </div>

        ${
          hideTextNow
            ? `
              <div class="pause-word-stage listening-stage">
                <div class="listening-icon-box" aria-hidden="true">
                  ${icon('headphones', 26)}
                </div>
                <p class="listening-prompt-copy">
                  No subtitles on first pass. Listen to the moment and guess what they meant or were talking about.
                </p>
                <div class="pause-assist-row">
                  ${
                    hasLineTiming && onReplayLine
                      ? `<button type="button" id="btn-replay-line" class="btn btn-secondary btn-sm" title="Replay the audio without subtitles">
                          ${icon('rotate-ccw', 15)}
                          <span>Replay audio</span>
                        </button>
                        <button type="button" id="btn-replay-slow" class="btn btn-secondary btn-sm replay-rate-btn" title="Replay audio slowly at 0.75× speed without subtitles" aria-label="Replay audio at 0.75× speed">
                          <span>0.75×</span>
                        </button>`
                      : ''
                  }
                  <button type="button" id="btn-peek-text" class="btn btn-ghost btn-sm" title="Reveal the Chinese text before guessing">
                    ${icon('eye', 15)}
                    <span>Peek at text</span>
                  </button>
                </div>
              </div>
            `
            : `
              <div class="pause-word-stage">
                ${
                  !isCheckpoint
                    ? `
                      <div id="pause-pinyin-slot" class="pause-pinyin" aria-live="polite" ${pinyinVisible ? '' : 'hidden'}>
                        ${escapeHtml(clip.pinyin || '')}
                      </div>
                      <div class="pause-hanzi" lang="zh-CN">${escapeHtml(clip.hanzi)}</div>
                    `
                    : ''
                }
                ${
                  clip.sentence
                    ? `<div id="pause-line-slot" class="teach-sentence pause-context-line${pinyinVisible ? ' has-pinyin' : ''}" lang="zh-CN" ${lineVisible ? '' : 'hidden'}>
                        ${buildContextLinesHtml(clip, pinyinVisible, { fullScene: isListeningMode })}
                      </div>`
                    : ''
                }
                <div class="pause-assist-row">
                  ${
                    clip.pinyin || clip.sentence
                      ? `<button type="button" id="btn-show-pinyin" class="btn btn-ghost btn-sm">
                          ${icon('eye', 15)}
                          <span>${pinyinVisible ? 'Hide pinyin' : 'Show pinyin'}</span>
                        </button>`
                      : ''
                  }
                  ${
                    clip.sentence
                      ? `<button type="button" id="btn-show-line" class="btn btn-ghost btn-sm">
                          ${icon('file-text', 15)}
                          <span>${lineVisible ? 'Hide line' : 'Show line'}</span>
                        </button>`
                      : ''
                  }
                  ${
                    hasLineTiming && onReplayLine
                      ? `<button type="button" id="btn-replay-line" class="btn btn-ghost btn-sm" title="Replay the setup line and target line for context">
                          ${icon('rotate-ccw', 15)}
                          <span>${isListeningMode ? 'Replay audio' : 'Replay scene'}</span>
                        </button>${
                          isListeningMode
                            ? `<button type="button" id="btn-replay-slow" class="btn btn-secondary btn-sm replay-rate-btn" title="Replay audio slowly at 0.75× speed without subtitles" aria-label="Replay audio at 0.75× speed">
                                <span>0.75×</span>
                              </button>`
                            : ''
                        }`
                      : ''
                  }
                </div>
              </div>
            `
        }

        <form id="pause-answer-form" class="pause-answer-form" novalidate>
          <div class="form-field">
            <label class="field-label" for="pause-answer-input">
              ${isListeningMode ? 'What did they say or mean in this scene?' : 'What does this mean in English?'}
            </label>
            <p class="modal-helper">
              ${
                isListeningMode
                  ? `Give the gist in English. After you guess, you can replay the scene with CC on.`
                  : `Take a relaxed guess. Type, write with Apple Pencil Scribble, or use ${SpeechRecognitionCtor ? 'the mic button or ' : ''}dictation.`
              }
            </p>
            <div class="answer-input-row">
              <input
                id="pause-answer-input"
                name="answer"
                type="text"
                class="text-input input-lg"
                value="${escapeHtml(lastUserAnswer)}"
                placeholder="${isListeningMode ? 'Summarize what happened or what they meant' : 'Your best guess in English'}"
                autocomplete="off"
                enterkeyhint="done"
              />
              ${
                SpeechRecognitionCtor
                  ? `<button
                      type="button"
                      id="btn-voice-mic"
                      class="btn btn-secondary voice-mic-btn ${isListening ? 'is-listening' : ''}"
                      aria-label="${isListening ? 'Stop voice input' : 'Answer by voice (English)'}"
                      aria-pressed="${isListening ? 'true' : 'false'}"
                      title="${isListening ? 'Stop listening' : 'Speak English answer'}"
                    >
                      ${icon(isListening ? 'square' : 'mic', 18)}
                    </button>`
                  : ''
              }
            </div>
            <div id="voice-status" class="voice-status" aria-live="polite" ${voiceStatusText ? '' : 'hidden'}>
              ${escapeHtml(voiceStatusText)}
            </div>
          </div>

          <div class="pause-quiz-actions">
            <button type="button" id="btn-dont-know" class="btn btn-secondary btn-lg">
              <span>${isListeningMode ? "I couldn't catch it" : "I don't know"}</span>
            </button>
            <button type="submit" id="btn-check-answer" class="btn btn-primary btn-lg">
              <span>Check Answer</span>
              ${icon('arrow-right', 17)}
            </button>
          </div>
        </form>
      </div>
    `;

    const form = overlay.querySelector('#pause-answer-form');
    const answerInput = overlay.querySelector('#pause-answer-input');
    const peekTextBtn = overlay.querySelector('#btn-peek-text');
    const showPinyinBtn = overlay.querySelector('#btn-show-pinyin');
    const pinyinSlot = overlay.querySelector('#pause-pinyin-slot');
    const showLineBtn = overlay.querySelector('#btn-show-line');
    const lineSlot = overlay.querySelector('#pause-line-slot');
    const replayBtn = overlay.querySelector('#btn-replay-line');
    const replaySlowBtn = overlay.querySelector('#btn-replay-slow');
    const micBtn = overlay.querySelector('#btn-voice-mic');
    const voiceStatusEl = overlay.querySelector('#voice-status');
    const dontKnowBtn = overlay.querySelector('#btn-dont-know');
    const checkBtn = overlay.querySelector('#btn-check-answer');
    const knownBtn = overlay.querySelector('#quiz-known-btn');
    const skipBtn = overlay.querySelector('#quiz-skip-btn');

    peekTextBtn?.addEventListener('click', () => {
      if (closed || isReplaying || isGrading || activeHandwritingModal) return;
      stopVoiceRecognition();
      lastUserAnswer = answerInput.value;
      textRevealed = true;
      render();
    });

    function setVoiceStatus(msg) {
      voiceStatusText = msg || '';
      if (!voiceStatusEl) return;
      voiceStatusEl.textContent = voiceStatusText;
      voiceStatusEl.hidden = !voiceStatusText;
    }

    function updateMicButtonUI() {
      if (!micBtn) return;
      micBtn.classList.toggle('is-listening', isListening);
      micBtn.setAttribute('aria-pressed', String(isListening));
      micBtn.setAttribute(
        'aria-label',
        isListening ? 'Stop voice input' : 'Answer by voice (English)'
      );
      micBtn.innerHTML = icon(isListening ? 'square' : 'mic', 18);
    }

    micBtn?.addEventListener('click', () => {
      if (!SpeechRecognitionCtor || closed || isReplaying || isGrading || activeHandwritingModal) return;

      if (isListening) {
        stopVoiceRecognition();
        updateMicButtonUI();
        setVoiceStatus('');
        return;
      }

      try {
        const rec = new SpeechRecognitionCtor();
        rec.lang = 'en-US';
        rec.interimResults = true;
        rec.continuous = false;
        rec.maxAlternatives = 1;
        recognition = rec;

        rec.onstart = () => {
          if (closed || isReplaying || activeHandwritingModal) return;
          isListening = true;
          updateMicButtonUI();
          setVoiceStatus('Listening in English… tap the mic again to stop.');
        };

        rec.onresult = (event) => {
          if (closed || isReplaying || activeHandwritingModal) return;
          let transcript = '';
          for (let i = 0; i < event.results.length; i++) {
            transcript += event.results[i][0]?.transcript || '';
          }
          if (transcript.trim()) {
            answerInput.value = transcript.trim();
            lastUserAnswer = answerInput.value;
          }
        };

        rec.onerror = (event) => {
          if (closed || isReplaying || activeHandwritingModal) return;
          const errCode = event?.error || '';
          isListening = false;
          recognition = null;
          updateMicButtonUI();
          if (errCode === 'not-allowed' || errCode === 'service-not-allowed') {
            setVoiceStatus('Microphone access is off. You can type or use keyboard dictation anytime.');
          } else if (errCode === 'no-speech') {
            setVoiceStatus('Did not catch anything. Try again or type your answer.');
          } else if (errCode !== 'aborted') {
            setVoiceStatus('Voice input is unavailable right now. You can type or use keyboard dictation.');
          }
        };

        rec.onend = () => {
          if (closed || isReplaying || activeHandwritingModal) return;
          isListening = false;
          recognition = null;
          updateMicButtonUI();
          if (voiceStatusText.startsWith('Listening')) {
            setVoiceStatus('');
          }
        };

        rec.start();
      } catch {
        stopVoiceRecognition();
        updateMicButtonUI();
        setVoiceStatus('Could not start voice input. You can type or use keyboard dictation.');
      }
    });

    showPinyinBtn?.addEventListener('click', () => {
      if (closed || isReplaying || activeHandwritingModal) return;
      pinyinVisible = !pinyinVisible;
      if (pinyinSlot) pinyinSlot.hidden = !pinyinVisible;
      if (lineSlot && clip.sentence) {
        lineSlot.classList.toggle('has-pinyin', pinyinVisible);
        lineSlot.innerHTML = buildContextLinesHtml(clip, pinyinVisible, { fullScene: isListeningMode });
      }
      showPinyinBtn.querySelector('span').textContent = pinyinVisible
        ? 'Hide pinyin'
        : 'Show pinyin';
    });

    showLineBtn?.addEventListener('click', () => {
      if (closed || isReplaying || activeHandwritingModal) return;
      lineVisible = !lineVisible;
      if (lineSlot) lineSlot.hidden = !lineVisible;
      showLineBtn.querySelector('span').textContent = lineVisible
        ? 'Hide line'
        : 'Show line';
    });

    replayBtn?.addEventListener('click', () => {
      if (closed || isReplaying || isGrading || activeHandwritingModal) return;
      lastUserAnswer = answerInput.value;
      startReplay();
    });

    replaySlowBtn?.addEventListener('click', () => {
      if (closed || isReplaying || isGrading || activeHandwritingModal) return;
      lastUserAnswer = answerInput.value;
      startReplay({ withCC: false, playbackRate: 0.75 });
    });

    dontKnowBtn.addEventListener('click', () => {
      if (closed || isReplaying || isGrading || activeHandwritingModal) return;
      enterTeachCard({
        userAnswer: '',
        verdict: 'unknown',
        feedback: 'Take a quick look at the meaning and how it sounded in the line.',
        source: 'unknown',
      });
    });

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (closed || isReplaying || isGrading || activeHandwritingModal) return;
      stopVoiceRecognition();

      const typed = answerInput.value.trim();
      if (!typed) {
        enterTeachCard({
          userAnswer: '',
          verdict: 'unknown',
          feedback: 'Take a quick look at the meaning and how it sounded in the line.',
          source: 'unknown',
        });
        return;
      }

      isGrading = true;
      checkBtn.disabled = true;
      dontKnowBtn.disabled = true;
      if (micBtn) micBtn.disabled = true;
      checkBtn.innerHTML = '<span>Checking…</span>';

      try {
        const graded = await gradeAnswer({
          word: clip.hanzi,
          pinyin: clip.pinyin,
          meaning: clip.meaning,
          sentence: clip.sentence,
          contextPrevLine: clip.contextPrevLine || '',
          sceneLines: isListeningMode && Array.isArray(clip.sceneLines) ? clip.sceneLines : [],
          sentenceTranslation: clip.sentenceTranslation || '',
          quizMode: studyMode,
          userAnswer: typed,
        });

        if (closed || isReplaying) return;
        await enterTeachCard({
          userAnswer: typed,
          verdict: graded.verdict,
          feedback: graded.feedback,
          translation: graded.sentenceTranslation,
          source: graded.source,
        });
      } finally {
        isGrading = false;
        if (!closed && !isReplaying && !activeHandwritingModal && stage === 'quiz') {
          checkBtn.disabled = false;
          dontKnowBtn.disabled = false;
          if (micBtn) micBtn.disabled = false;
          checkBtn.innerHTML = `<span>Check Answer</span>${icon('arrow-right', 17)}`;
        }
      }
    });

    knownBtn?.addEventListener('click', () => handleMarkKnown(knownBtn));
    skipBtn.addEventListener('click', () => {
      if (closed || activeHandwritingModal) return;
      cleanupAndClose(true, { dismissed: true });
    });

    if (!closed && !isReplaying && !activeHandwritingModal && window.matchMedia('(pointer: fine)').matches) {
      answerInput.focus();
      answerInput.setSelectionRange(answerInput.value.length, answerInput.value.length);
    }
  }

  function renderTeachStage() {
    const verdict = lastResult?.verdict || 'unknown';
    const verdictTitle =
      verdict === 'correct'
        ? 'Got it'
        : verdict === 'close'
          ? 'Almost there'
          : verdict === 'incorrect'
            ? 'Not quite'
            : verdict === 'unsure'
              ? 'Check it yourself'
              : isListeningMode
                ? "No problem, here's what they said"
                : "No problem, here's the meaning";

    const bannerClass =
      verdict === 'incorrect' || verdict === 'unknown'
        ? 'teach-verdict is-accent'
        : 'teach-verdict is-ink';

    const metaTags = [];
    if (clip.isChengyu) metaTags.push('<span class="tag tag-accent">Chengyu</span>');
    if (clip.hskLevel) metaTags.push(`<span class="tag">HSK ${clip.hskLevel}</span>`);

    const hasLineTiming = hasLineTimingAvailable();
    const canReplayWithCC = Boolean(isListeningMode && hasLineTiming && onReplayWithCC);
    const contextTranslation = lastResult?.translation || clip.sentenceTranslation || '';

    overlay.innerHTML = `
      <div class="paper-sheet flashcard-sheet teach-card">
        <div class="quiz-header">
          <div class="quiz-header-left">
            <h2 id="pause-quiz-title" class="flashcard-kicker">Study Card</h2>
            ${
              progressLabel
                ? `<span class="tag">${escapeHtml(progressLabel)}</span>`
                : `<span class="quiz-time-pill">${escapeHtml(formatTime(clip.timestamp))}</span>`
            }
            ${metaTags.join('')}
          </div>
          <div class="quiz-header-right">
            ${
              !isCheckpoint
                ? `<button type="button" id="teach-known-btn" class="btn btn-ghost btn-sm" title="Mark as known, skip this word in future episodes">
                    ${icon('check', 15)}
                    <span>I know this</span>
                  </button>`
                : ''
            }
          </div>
        </div>

        <div class="${bannerClass}" aria-live="polite">
          <div class="teach-verdict-top">
            <span class="teach-verdict-title">${escapeHtml(verdictTitle)}</span>
            ${
              lastUserAnswer
                ? `<span class="teach-user-answer">You said: "${escapeHtml(lastUserAnswer)}"</span>`
                : ''
            }
          </div>
          ${
            lastResult?.feedback
              ? `<div class="teach-feedback">${escapeHtml(lastResult.feedback)}</div>`
              : ''
          }
          ${
            lastResult?.rating
              ? `<div class="teach-sm2-meta">Next review: ${escapeHtml((lastResult.nextDueLabel || 'Due now').toLowerCase())}</div>`
              : ''
          }
        </div>

        ${
          !isCheckpoint
            ? `
              <div class="teach-entry">
                <div class="hanzi-stack hanzi-stack-center">
                  ${
                    clip.pinyin
                      ? `<span class="teach-pinyin">${escapeHtml(clip.pinyin)}</span>`
                      : ''
                  }
                  <span class="teach-hanzi" lang="zh-CN">${escapeHtml(clip.hanzi)}</span>
                </div>
                <div class="teach-meaning">${escapeHtml(clip.meaning || '')}</div>
              </div>
            `
            : ''
        }

        ${
          clip.sentence
            ? `
              <div class="teach-context">
                <div class="teach-context-label">In this scene</div>
                <div class="teach-sentence has-pinyin" lang="zh-CN">
                  ${buildContextLinesHtml(clip, true, { fullScene: isListeningMode })}
                </div>
                <div id="teach-sentence-en" class="teach-sentence-en" aria-live="polite" ${contextTranslation ? '' : 'hidden'}>
                  ${escapeHtml(contextTranslation)}
                </div>
                ${
                  clip.note && clip.note !== contextTranslation
                    ? `
                      <div class="tip-callout">
                        <span class="tip-callout-label">How natives use it</span>
                        <div>${escapeHtml(clip.note)}</div>
                      </div>
                    `
                    : ''
                }
              </div>
            `
            : clip.note
              ? `
                <div class="teach-context">
                  <div class="tip-callout">
                    <span class="tip-callout-label">How natives use it</span>
                    <div>${escapeHtml(clip.note)}</div>
                  </div>
                </div>
              `
              : ''
        }

        <div class="teach-actions">
          <div class="teach-secondary-actions">
            ${
              hasLineTiming && (onReplayWithCC || onReplayLine)
                ? canReplayWithCC
                  ? `<button type="button" id="btn-teach-replay-cc" class="btn btn-secondary replay-cc-btn" title="Replay the scene with Chinese and English subtitles turned on">
                      ${icon('captions', 16)}
                      <span>${hasReplayedWithCC ? 'Replay again with CC' : 'Replay scene with CC'}</span>
                    </button>
                    <button type="button" id="btn-teach-replay-slow" class="btn btn-secondary replay-rate-btn" title="Replay the scene with subtitles slowly at 0.75× speed" aria-label="Replay scene with CC at 0.75× speed">
                      <span>0.75×</span>
                    </button>`
                  : `<button type="button" id="btn-teach-replay" class="btn btn-secondary" title="Replay the setup line and target line for context">
                      ${icon('rotate-ccw', 16)}
                      <span>Replay scene</span>
                    </button>
                    <button type="button" id="btn-teach-replay-slow" class="btn btn-secondary replay-rate-btn" title="Replay the scene slowly at 0.75× speed" aria-label="Replay scene at 0.75× speed">
                      <span>0.75×</span>
                    </button>`
                : ''
            }
            ${
              onWatchMoment && clip.videoId
                ? `<button type="button" id="btn-watch-moment" class="btn btn-secondary">
                    ${icon('play', 16)}
                    <span>Watch this moment</span>
                  </button>`
                : ''
            }
            ${
              canPracticeWriting
                ? `<button type="button" id="btn-practice-writing" class="btn btn-secondary">
                    ${icon('pen-tool', 16)}
                    <span>Practice writing</span>
                  </button>`
                : ''
            }
          </div>
          ${
            canReplayWithCC
              ? '<p class="listen-replay-note">Replays the full mini-scene with subtitles on.</p>'
              : ''
          }

          ${
            needsSelfCheck()
              ? `<div class="pause-quiz-actions">
                  <button type="button" class="btn btn-secondary btn-lg" data-self-check="incorrect"><span>I missed it</span></button>
                  <button type="button" class="btn btn-primary btn-lg" data-self-check="correct"><span>I had it</span></button>
                </div>`
              : `<button type="button" id="btn-teach-continue" class="btn btn-primary btn-lg btn-block">
                  <span>${escapeHtml(continueLabel)}</span>
                  ${icon('arrow-right', 17)}
                </button>`
          }

          ${
            !isCheckpoint
              ? `
                <div class="teach-feedback-row">
                  <span class="teach-feedback-prompt">
                    <span>Helpful phrase?</span>
                    <span id="teach-feedback-status" class="teach-feedback-status" aria-live="polite" ${feedbackNote ? '' : 'hidden'}>${escapeHtml(feedbackNote)}</span>
                  </span>
                  <div class="teach-feedback-btns" role="group" aria-label="Rate phrase usefulness">
                    <button
                      type="button"
                      class="feedback-icon-btn ${feedbackRating === 'useful' ? 'is-selected' : ''}"
                      data-feedback="useful"
                      aria-label="Useful phrase"
                      aria-pressed="${feedbackRating === 'useful' ? 'true' : 'false'}"
                      title="Useful phrase"
                    >
                      ${icon('thumbs-up', 14)}
                    </button>
                    <button
                      type="button"
                      class="feedback-icon-btn ${feedbackRating === 'not_useful' ? 'is-selected is-down' : ''}"
                      data-feedback="not_useful"
                      aria-label="Not useful"
                      aria-pressed="${feedbackRating === 'not_useful' ? 'true' : 'false'}"
                      title="Not useful"
                    >
                      ${icon('thumbs-down', 14)}
                    </button>
                  </div>
                </div>
              `
              : ''
          }
        </div>
      </div>
    `;

    overlay.querySelector('#btn-teach-replay')?.addEventListener('click', () => {
      if (closed || isReplaying || activeHandwritingModal) return;
      startReplay({ withCC: false });
    });
    overlay.querySelector('#btn-teach-replay-cc')?.addEventListener('click', () => {
      if (closed || isReplaying || activeHandwritingModal) return;
      startReplay({ withCC: true });
    });
    overlay.querySelector('#btn-teach-replay-slow')?.addEventListener('click', () => {
      if (closed || isReplaying || activeHandwritingModal) return;
      startReplay({ withCC: canReplayWithCC, playbackRate: 0.75 });
    });
    overlay.querySelector('#btn-watch-moment')?.addEventListener('click', () => {
      if (closed || isReplaying || activeHandwritingModal) return;
      const targetTime = clip.lineStart != null ? clip.lineStart : Math.max(0, (clip.timestamp || 0) - 3);
      cleanupAndClose(false);
      onWatchMoment?.(clip.videoId, targetTime);
    });
    overlay.querySelector('#btn-practice-writing')?.addEventListener('click', openHandwritingPractice);
    const teachKnownBtn = overlay.querySelector('#teach-known-btn');
    teachKnownBtn?.addEventListener('click', () => handleMarkKnown(teachKnownBtn));
    overlay.querySelector('#btn-teach-continue')?.addEventListener('click', () => {
      if (closed || activeHandwritingModal) return;
      cleanupAndClose(true);
    });

    overlay.querySelectorAll('[data-self-check]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (closed || isReplaying || isGrading || activeHandwritingModal) return;
        isGrading = true;
        await saveResult(btn.dataset.selfCheck);
        cleanupAndClose(true);
      });
    });

    const feedbackBtnsWrap = overlay.querySelector('.teach-feedback-btns');
    const feedbackStatusEl = overlay.querySelector('#teach-feedback-status');
    feedbackBtnsWrap?.addEventListener('click', async (e) => {
      if (closed || isReplaying || activeHandwritingModal) return;
      const btn = e.target.closest('[data-feedback]');
      if (!btn) return;
      const chosen = btn.dataset.feedback;
      const nextRating = feedbackRating === chosen ? null : chosen;
      feedbackRating = nextRating;
      feedbackNote = nextRating ? 'Noted' : 'Cleared';

      feedbackBtnsWrap.querySelectorAll('[data-feedback]').forEach((el) => {
        const isOn = el.dataset.feedback === feedbackRating;
        el.classList.toggle('is-selected', isOn);
        el.classList.toggle('is-down', isOn && el.dataset.feedback === 'not_useful');
        el.setAttribute('aria-pressed', String(isOn));
      });
      if (feedbackStatusEl) {
        feedbackStatusEl.textContent = feedbackNote;
        feedbackStatusEl.hidden = false;
      }

      try {
        if (nextRating) {
          await submitPhraseFeedback({
            word: clip.hanzi,
            rating: nextRating,
            pinyin: clip.pinyin,
            meaning: clip.meaning,
            videoId: clip.videoId,
            sentence: clip.sentence,
            hskLevel: clip.hskLevel,
            isChengyu: clip.isChengyu,
            source: progressLabel ? 'review' : 'teach_card',
          });
        } else {
          await clearPhraseFeedback(clip.hanzi, progressLabel ? 'review' : 'teach_card');
        }
      } catch {
        // Non-fatal
      }
    });
  }

  function render() {
    if (closed) return;
    if (isReplaying) {
      renderReplayBanner();
    } else if (stage === 'teach') {
      renderTeachStage();
    } else {
      renderQuizStage();
    }
    overlay.scrollTop = 0; // the question may have been scrolled down to its buttons
    // Re-rendering removes the button that was just pressed, so keep focus on the card itself
    if (!overlay.contains(document.activeElement)) overlay.focus({ preventScroll: true });
  }

  // Attach first: an input that is not on the page yet cannot take focus
  document.body.appendChild(overlay);
  const releaseFocus = holdFocus(overlay);
  render();

  return {
    close: () => cleanupAndClose(false),
  };
}
