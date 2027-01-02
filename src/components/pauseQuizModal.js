import { pinyinItems } from '../pinyin.js';
import { askTutor, tutor } from '../tutor.js';
import { getAnswerList, loadAnswerLists } from '../answerLists.js';
import { hintsFor, shortMeaning, whyNotRight, wordByWord } from '../cardHelp.js';
import {
  getClip,
  getDeckCard,
  getPhraseFeedback,
  getSetting,
  getStarredPhrases,
  markWordKnown,
  recordClipQuizResult,
  recordDeckReview,
  restoreClip,
  restoreDeckCard,
  setPhraseStar,
  setSetting,
  unmarkWordKnown,
} from '../db.js';
import { loadLexicalData } from '../dictionary.js';
import { clearPhraseFeedback, submitPhraseFeedback } from '../feedback.js';
import { holdFocus } from '../focus.js';
import { checkAnswer, prepareAnswerCheck } from '../answerCheck.js';
import { icon } from '../icons.js';
import { listen } from '../listen.js';
import { createRecorder } from '../recorder.js';
import { scenesWith } from '../scenes.js';
import { bindSayButtons, sayButton, stopSpeaking } from '../speak.js';
import { escapeHtml, extractHanziChars, formatTime } from '../utils.js';
import { addToLog, kindOfVerdict } from '../studyLog.js';
import { openQuizModal } from './quizModal.js';
import { showToast } from './toast.js';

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
  const items = pinyinItems(sentence);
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
        return `<div class="${cls}${showPinyin ? ' has-pinyin' : ''}">${inner}${sayButton(line)}</div>`;
      })
      .join('');
  }
  const prevHtml = clip.contextPrevLine
    ? `<div class="context-prev-line${showPinyin ? ' has-pinyin' : ''}">${
        showPinyin
          ? renderLineWithPinyin(clip.contextPrevLine)
          : escapeHtml(clip.contextPrevLine)
      }${sayButton(clip.contextPrevLine)}</div>`
    : '';
  const mainHtml = `<div class="context-target-line${showPinyin ? ' has-pinyin' : ''}">${
    showPinyin
      ? renderLineWithPinyin(clip.sentence, highlightTerm)
      : highlightWord(clip.sentence, highlightTerm)
  }${sayButton(clip.sentence)}</div>`;
  return prevHtml + mainHtml;
}

function getSpeechRecognitionCtor() {
  if (typeof window === 'undefined') return null;
  return window.SpeechRecognition || window.webkitSpeechRecognition || null;
}

const INTRO_KEY = 'quizIntroSeen';
const COUNTED_AS = { correct: 'right', close: 'almost', incorrect: 'missed' };
const INTRO_HTML = `
  <div class="quiz-intro">
    <p class="quiz-intro-title">How this works</p>
    <p>The video waits. Say in your own words what the phrase means.</p>
    <p>Not sure? Take a hint, or press "I don't know".</p>
    <p>Phrases you miss come back in Review.</p>
  </div>`;
const MOST_WAIT_MS = 1500; // for the reason why an answer was wrong
const DOUBLE_PRESS_MS = 500;

/**
 * Open the Pause Quiz ("What does this mean?") → Teach Card flashcard overlay.
 * Slides up over a flat 40% black overlay on top of the paused video.
 */
export function openPauseQuizModal({
  clip,
  studyMode = 'reading',
  onReplayLine,
  onReplayWithCC,
  onWatchMoment,
  onGraded,
  onMarkedKnown,
  onKnownUndone,
  onTakenBack, // an answer was undone after the card had closed
  onContinue,
  continueLabel = 'Continue',
  progressLabel = '',
  countLabel = '',
  isByEar = false, // the phrase is read out instead of shown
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
  let textRevealed = !isListeningMode && !isByEar;
  let pinyinVisible = false;
  let lineVisible = true;
  let hasReplayedWithCC = false;
  let lastUserAnswer = '';
  let lastResult = null; // { verdict, feedback }
  let loggedKind = null; // how this answer was counted, in case the learner corrects it
  let stopTutorStatus = () => {};
  let before = null; // { card, clip } before this answer, to take it back
  let taughtAt = 0;
  let lexicon = null;
  let hints = null; // found when the first one is asked for
  let hintsShown = 0;
  let isFirstQuiz = false;
  let scenes = [];
  let openTool = ''; // what is unfolded on the study card: 'words' | 'scenes' | 'voice'
  let isReplaying = false;
  let isGrading = false;
  let isListening = false;
  let voiceStatusText = '';
  let stopListening = null;
  let cancelReplayFn = null;
  let releaseFocus = null;
  let activeHandwritingModal = null;
  let feedbackRating = null; // 'useful' | 'not_useful' | null
  let feedbackNote = '';
  let isStarred = false;
  let closed = false;

  const SpeechRecognitionCtor = getSpeechRecognitionCtor();
  const hanziChars = extractHanziChars(clip.hanzi);
  const canPracticeWriting = hanziChars.length >= 1 && hanziChars.length <= 2;

  const hasWordByWord = !isCheckpoint && hanziChars.length >= 2;
  const recorder = createRecorder(() => renderTool());

  function stopVoiceRecognition() {
    stopListening?.();
    stopListening = null;
    isListening = false;
    if (voiceStatusText.startsWith('Listening')) voiceStatusText = '';
  }

  function cleanupAndClose(shouldResume = true, { dismissed = false } = {}) {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKeyDown);
    stopTutorStatus();
    stopSpeaking();
    stopVoiceRecognition();
    recorder.close();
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
    // During a replay the keyboard belongs to the player
    if (closed || isReplaying || activeHandwritingModal || e.isComposing || e.keyCode === 229) return;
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

    if (e.key === 'r' || e.key === 'R') {
      if (isGrading || !hasLineTimingAvailable()) return;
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

    if (e.key === 'Enter' && stage === 'teach' && !needsSelfCheck()) {
      if (tag === 'BUTTON' || tag === 'A' || tag === 'SUMMARY') return;
      e.preventDefault();
      if (Date.now() - taughtAt < DOUBLE_PRESS_MS) return; // the second press was meant for the question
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

  // The card steps aside completely, so the whole player works while a line replays
  function startReplay({ withCC = false, playbackRate = null } = {}) {
    if (closed || activeHandwritingModal || isReplaying) return;
    const effectiveWithCC = Boolean(withCC && onReplayWithCC);
    const replayHandler = effectiveWithCC ? onReplayWithCC : onReplayLine;
    if (!replayHandler) return;
    stopSpeaking();
    stopVoiceRecognition();
    recorder.hush();
    isReplaying = true;
    if (effectiveWithCC) {
      hasReplayedWithCC = true;
    }
    overlay.hidden = true;
    document.body.classList.remove('modal-open');
    releaseFocus();
    cancelReplayFn = replayHandler({
      ...getReplayWindow(),
      forceCC: effectiveWithCC,
      playbackRate,
      onDone: returnToCard,
    });
  }

  /** The line has played to its end, or "Back to card" was pressed. */
  function returnToCard() {
    if (closed || !isReplaying) return;
    isReplaying = false;
    cancelReplayFn = null;
    overlay.hidden = false;
    document.body.classList.add('modal-open');
    releaseFocus = holdFocus(overlay);
    render();
  }

  async function handleMarkKnown(btn) {
    if (closed || isReplaying || isGrading || activeHandwritingModal) return;
    if (btn) btn.disabled = true;
    stopVoiceRecognition();
    const card = await getDeckCard(clip.hanzi).catch(() => null);
    try {
      await markWordKnown(clip.hanzi);
    } catch {
      if (btn && !closed && !isReplaying) btn.disabled = false;
      return;
    }
    if (closed) return;
    onMarkedKnown?.(clip);
    cleanupAndClose(true);
    showToast(`${clip.hanzi} won't come up again.`, {
      onAction: async () => {
        await unmarkWordKnown(clip.hanzi);
        if (card) await restoreDeckCard(clip.hanzi, card);
        onKnownUndone?.(clip);
      },
    });
  }

  function needsSelfCheck() {
    return lastResult?.verdict === 'unsure' && !isCheckpoint;
  }

  /** The check can be wrong too, and then the learner has the last word. */
  function canAppeal() {
    return ['incorrect', 'close'].includes(lastResult?.verdict) && Boolean(lastUserAnswer);
  }

  async function appeal() {
    if (closed || isReplaying || isGrading) return;
    isGrading = true;
    lastResult = { verdict: 'correct', feedback: 'Counted as right.' };
    if (!isCheckpoint) await saveResult('correct');
    isGrading = false;
    render();
  }

  /** Everything is as it was before the answer: the review card, the phrase and the study log. */
  async function takeBack() {
    if (!before) return;
    const { card, clip: savedClip } = before;
    before = null;
    addToLog({ [loggedKind]: -1 });
    loggedKind = null;
    await Promise.all([
      // A phrase that was starred just now keeps its card
      card || !isStarred ? restoreDeckCard(clip.hanzi, card).catch(() => {}) : null,
      savedClip ? restoreClip(savedClip).catch(() => {}) : null,
    ]);
    if (savedClip) onGraded?.(savedClip, card);
  }

  /** "I don't know" was pressed by accident: back to the question. */
  async function backToQuestion() {
    if (closed || isReplaying || isGrading) return;
    isGrading = true;
    await takeBack();
    isGrading = false;
    lastResult = null;
    stage = 'quiz';
    render();
  }

  async function saveResult(verdict) {
    await takeBack(); // only one answer counts
    const grade = verdict === 'correct' ? 'perfect' : verdict === 'close' ? 'okay' : 'missed';
    const [card, savedClip] = await Promise.all([
      getDeckCard(clip.hanzi).catch(() => null),
      clip.id ? getClip(clip.id).catch(() => null) : null,
    ]);
    before = { card, clip: savedClip };
    loggedKind = kindOfVerdict(verdict);
    addToLog({ [loggedKind]: 1 });
    // A storage hiccup must never strand the learner on the question
    const [updated, deckUpdated] = await Promise.all([
      clip.id ? recordClipQuizResult(clip.id, grade).catch(() => null) : null,
      recordDeckReview(clip, verdict).catch(() => null),
    ]);
    if (updated || deckUpdated) onGraded?.(updated || deckUpdated, deckUpdated);
  }

  /** Why an answer was not it, when the lists or the dictionary can tell. */
  async function explain(answer, verdict) {
    if (isListeningMode || !['close', 'incorrect'].includes(verdict)) return '';
    const tooLate = new Promise((resolve) => setTimeout(resolve, MOST_WAIT_MS, null));
    const lists = await Promise.race([loadAnswerLists(), tooLate]);
    await Promise.race([dictionary, tooLate]);
    return whyNotRight(answer, clip, { verdict, lists: lists || {}, lookUp });
  }

  async function enterTeachCard({ userAnswer = '', verdict = 'unknown', feedback = '', isExplained = false }) {
    if (closed || isReplaying || stage === 'teach') return;
    stopVoiceRecognition();
    lastUserAnswer = userAnswer;
    lastResult = { verdict, feedback };
    stage = 'teach';
    findScenes();

    const [existingFeedback, starred] = isCheckpoint
      ? [null, null]
      : await Promise.all([
          getPhraseFeedback(clip.hanzi).catch(() => null),
          getStarredPhrases().catch(() => ({})),
          verdict === 'unsure' ? null : saveResult(verdict),
        ]);
    isStarred = Boolean(starred?.[clip.hanzi]);
    feedbackRating = existingFeedback?.rating || null;
    feedbackNote = feedbackRating ? 'Noted' : '';

    if (closed) return;
    taughtAt = Date.now();
    if (!isReplaying && !activeHandwritingModal) render();
    if (!isExplained) addComment(lastResult); // what the data says for sure beats a comment
  }

  /** The tutor's words take the place of the standard ones while it writes. */
  async function addComment(result) {
    if (isListeningMode || !lastUserAnswer || !['correct', 'close', 'incorrect'].includes(result.verdict)) return;
    const show = (text) => {
      if (closed || lastResult !== result || !text) return;
      result.feedback = text;
      const slot = overlay.querySelector('.teach-feedback');
      if (slot) slot.textContent = text;
    };
    show(await askTutor(lastUserAnswer, result.verdict, clip, show));
  }

  const lookUp = (word) => lexicon?.lookupWord(word) || null;

  async function findScenes() {
    if (isCheckpoint || scenes.length > 0) return;
    scenes = await scenesWith(clip).catch(() => []);
    if (!closed && stage === 'teach' && scenes.length > 0) renderTools();
  }

  function tutorNote() {
    const { state, progress } = tutor.status();
    return state === 'loading' ? `<span class="muted-small">Your tutor is on the way (${progress}%)</span>` : '';
  }

  function showTutorNote() {
    const slot = overlay.querySelector('#teach-tutor-note');
    if (slot) slot.innerHTML = tutorNote();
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

  const canHint = !isListeningMode && !isCheckpoint;

  function showHints() {
    const slot = overlay.querySelector('#pause-hints');
    const hintBtn = overlay.querySelector('#btn-hint');
    if (!slot || !hintBtn || hintsShown === 0) return;
    slot.innerHTML = hints.slice(0, hintsShown).map((hint) => `<p>${escapeHtml(hint)}</p>`).join('');
    hintBtn.querySelector('span').textContent = 'Another hint';
    hintBtn.hidden = hintsShown >= hints.length;
  }

  function renderQuizStage() {
    const hasLineTiming = hasLineTimingAvailable();
    const hideTextNow = !textRevealed;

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
            ${countLabel ? `<span class="tag">${escapeHtml(countLabel)}</span>` : ''}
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
            ${
              progressLabel
                ? `<button type="button" id="quiz-skip-btn" class="icon-btn" aria-label="Close review" title="Close review">${icon('x', 17)}</button>`
                : `<button type="button" id="quiz-skip-btn" class="btn btn-ghost btn-sm" title="Keep watching. It comes back when you play this part again.">
                    <span>Skip</span>${icon('x', 15)}
                  </button>`
            }
          </div>
        </div>

        ${isFirstQuiz ? INTRO_HTML : ''}

        ${
          hideTextNow
            ? `
              <div class="pause-word-stage listening-stage">
                <div class="listening-icon-box" aria-hidden="true">
                  ${icon('headphones', 26)}
                </div>
                <p class="listening-prompt-copy">
                  ${
                    isByEar
                      ? 'Listen first. What does it mean?'
                      : 'No subtitles on first pass. Listen to the moment and guess what they meant or were talking about.'
                  }
                </p>
                ${isByEar ? `<div class="by-ear-row">${sayButton(clip.hanzi)}<span class="muted-small">The word</span>${clip.sentence ? `${sayButton(clip.sentence)}<span class="muted-small">The whole line</span>` : ''}</div>` : ''}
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
                      <div id="pause-pinyin-slot" class="pause-pinyin ${pinyinVisible ? '' : 'is-blank'}" aria-live="polite">
                        ${escapeHtml(clip.pinyin || '')}
                      </div>
                      <div class="word-with-say">
                        <div class="pause-hanzi" lang="zh-CN">${escapeHtml(clip.hanzi)}</div>
                        ${sayButton(clip.hanzi)}
                      </div>
                    `
                    : ''
                }
                ${
                  clip.sentence
                    ? `<div id="pause-line-slot" class="teach-sentence pause-context-line has-pinyin${pinyinVisible ? '' : ' hides-pinyin'}" lang="zh-CN" ${lineVisible ? '' : 'hidden'}>
                        ${buildContextLinesHtml(clip, true, { fullScene: isListeningMode })}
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
                  ${
                    canHint
                      ? `<button type="button" id="btn-hint" class="btn btn-ghost btn-sm">
                          ${icon('lightbulb', 15)}
                          <span>Hint</span>
                        </button>`
                      : ''
                  }
                </div>
                ${canHint ? '<div id="pause-hints" class="pause-hints" aria-live="polite"></div>' : ''}
              </div>
            `
        }

        <form id="pause-answer-form" class="pause-answer-form" novalidate>
          <div class="form-field">
            <label class="field-label" for="pause-answer-input">
              ${isListeningMode ? 'What did they say or mean in this scene?' : 'Your guess, in English'}
            </label>
            <p class="modal-helper">
              ${
                isListeningMode
                  ? `Give the gist in English. After you guess, you can replay the scene with CC on.`
                  : `Type, write with Apple Pencil, or ${SpeechRecognitionCtor ? 'use the mic' : 'dictate'}. Close is fine.`
              }
            </p>
            <div class="answer-input-row">
              <input
                id="pause-answer-input"
                name="answer"
                type="text"
                class="text-input input-lg"
                value="${escapeHtml(lastUserAnswer)}"
                placeholder="${isListeningMode ? 'Summarize what happened or what they meant' : 'It means…'}"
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
    const hintBtn = overlay.querySelector('#btn-hint');

    showHints();
    hintBtn?.addEventListener('click', async () => {
      if (closed || isReplaying || isGrading || activeHandwritingModal) return;
      hints ||= hintsFor(clip, await getAnswerList(clip.hanzi).catch(() => null));
      hintsShown = Math.min(hints.length, hintsShown + 1);
      showHints();
      if (hints.length === 0) hintBtn.hidden = true;
    });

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

    // It has done its work once there is something in the box
    answerInput.addEventListener('input', () => {
      if (!isListening) setVoiceStatus('');
    });

    function showChecking(isOn) {
      overlay.querySelector('.pause-quiz-card')?.setAttribute('aria-busy', String(isOn));
      checkBtn.querySelector('span').textContent = isOn ? 'Checking…' : 'Check Answer';
      answerInput.readOnly = isOn;
      for (const btn of overlay.querySelectorAll('.pause-quiz-card button')) btn.disabled = isOn;
      skipBtn.disabled = false; // there is always a way out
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
      stopSpeaking(); // the microphone would hear it

      if (isListening) {
        stopVoiceRecognition();
        updateMicButtonUI();
        setVoiceStatus('');
        return;
      }

      const isGone = () => closed || isReplaying || activeHandwritingModal;
      const endings = {
        done: '',
        nothing: 'Did not catch anything. Try again or type your answer.',
        denied: 'Microphone access is off. You can type or use keyboard dictation anytime.',
        unavailable: 'Voice input is unavailable right now. You can type or use keyboard dictation.',
      };
      const onEnd = (reason) => {
        stopVoiceRecognition();
        if (isGone()) return;
        updateMicButtonUI();
        setVoiceStatus(endings[reason]);
      };
      try {
        stopListening = listen(SpeechRecognitionCtor, {
          onStart() {
            if (isGone()) return;
            isListening = true;
            updateMicButtonUI();
            setVoiceStatus("Listening in English… it stops when you've been quiet for 3 seconds, or tap the mic.");
          },
          onText(text) {
            if (isGone()) return;
            answerInput.value = text;
            lastUserAnswer = text;
          },
          onEnd,
        });
      } catch {
        onEnd('unavailable');
      }
    });

    showPinyinBtn?.addEventListener('click', () => {
      if (closed || isReplaying || activeHandwritingModal) return;
      pinyinVisible = !pinyinVisible;
      // Its room is kept free all along, so nothing on the card moves
      pinyinSlot?.classList.toggle('is-blank', !pinyinVisible);
      lineSlot?.classList.toggle('hides-pinyin', !pinyinVisible);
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
      });
    });

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (closed || isReplaying || isGrading || activeHandwritingModal) return;
      stopVoiceRecognition();

      const typed = answerInput.value.trim();
      // An empty box is a slip, not a missed phrase
      if (!typed) {
        updateMicButtonUI();
        setVoiceStatus(`Write your guess first, or tap "${dontKnowBtn.textContent.trim()}".`);
        answerInput.focus();
        return;
      }

      isGrading = true;
      try {
        showChecking(true);
        setVoiceStatus('');
        const { verdict, feedback } = await checkAnswer(typed, clip, { isListening: isListeningMode });
        const why = await explain(typed, verdict).catch(() => '');
        if (closed || isReplaying) return;
        await enterTeachCard({ userAnswer: typed, verdict, feedback: why || feedback, isExplained: Boolean(why) });
      } finally {
        isGrading = false;
        showChecking(false);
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

  /** The rest of a long meaning, and what the dictionary says when that is something else. */
  function renderDictionary() {
    const el = overlay.querySelector('#teach-dictionary');
    if (!el) return;
    const { short, rest } = shortMeaning(clip.meaning);
    const entry = lookUp(clip.hanzi)?.meaning || '';
    const more = [rest, [short, clip.meaning].includes(entry) ? '' : entry && `In the dictionary: ${entry}`].filter(Boolean);
    el.hidden = more.length === 0;
    el.querySelector('div').innerHTML = more.map((text) => `<p>${escapeHtml(text)}</p>`).join('');
  }

  function renderTools() {
    const el = overlay.querySelector('#teach-tools');
    if (!el) return;
    const tools = [
      hasWordByWord && ['words', 'layers', 'Word by word'],
      clip.sentence && ['voice', 'mic', 'Say it yourself'],
      scenes.length > 0 && ['scenes', 'play', `More scenes with this (${scenes.length})`],
    ].filter(Boolean);
    el.innerHTML = tools
      .map(
        ([id, iconName, label]) =>
          `<button type="button" class="btn btn-ghost btn-sm" data-tool="${id}" aria-expanded="${id === openTool}" aria-controls="teach-tool">
            ${icon(iconName, 15)}<span>${label}</span>
          </button>`
      )
      .join('');
    renderTool();
  }

  function renderTool() {
    const el = overlay.querySelector('#teach-tool');
    if (!el) return;
    el.hidden = !openTool;
    const focused = el.contains(document.activeElement) && document.activeElement.dataset.voice;
    el.innerHTML = { words: wordsHtml, scenes: scenesHtml, voice: voiceHtml }[openTool]?.() || '';
    if (focused) el.querySelector(`[data-voice="${focused}"]`)?.focus();
  }

  function wordsHtml() {
    if (!lexicon) return '<p class="muted-small">Looking it up…</p>';
    return `<dl class="word-by-word">${wordByWord(clip, lookUp)
      .map(
        ({ char, reading, meaning }) =>
          `<div><dt lang="zh-CN">${escapeHtml(char)}</dt><dd><span class="muted-small">${escapeHtml(reading)}</span>${escapeHtml(meaning || 'only used in words like this')}</dd></div>`
      )
      .join('')}</dl>`;
  }

  function scenesHtml() {
    return `<ul class="more-scenes">${scenes
      .map(
        ({ start, line, english, label }, i) => `
          <li><button type="button" data-scene="${i}">
            <span class="more-scenes-where">${icon('play', 13)}${escapeHtml(label)} · ${escapeHtml(formatTime(start))}</span>
            <span class="more-scenes-line" lang="zh-CN">${highlightWord(line, clip.hanzi)}</span>
            ${english ? `<span class="muted-small">${escapeHtml(english)}</span>` : ''}
          </button></li>`
      )
      .join('')}</ul>`;
  }

  function voiceHtml() {
    const { status, note } = recorder;
    const isRecording = status === 'recording';
    const isPlaying = status === 'playing';
    const hasSound = status === 'ready' || isPlaying;
    const hint = isRecording
      ? 'Recording. Say the line, then press Stop.'
      : status === 'asking'
        ? 'Your browser asks whether it may use the microphone.'
        : hasSound
          ? 'Play both and compare. How close is the melody?'
          : 'Listen to the line, say it, and hear yourself next to it.';
    return `
      <div class="say-it">
        <button type="button" class="btn btn-secondary" data-voice="line" ${isRecording ? 'disabled' : ''}>${icon('volume', 16)}<span>Hear the line</span></button>
        <button type="button" class="btn btn-secondary ${isRecording ? 'is-recording' : ''}" data-voice="record" ${status === 'asking' ? 'disabled' : ''}>${icon(isRecording ? 'square' : 'mic', 16)}<span>${isRecording ? 'Stop' : hasSound ? 'Record again' : 'Record yourself'}</span></button>
        <button type="button" class="btn btn-secondary" data-voice="play" ${hasSound ? '' : 'disabled'}>${icon(isPlaying ? 'square' : 'play', 16)}<span>${isPlaying ? 'Stop' : 'Hear yourself'}</span></button>
      </div>
      <p class="muted-small" role="status">${escapeHtml(note || hint)}</p>
      <p class="muted-small">Your recording stays on this page and is gone when you close the card.</p>`;
  }

  /** The actor says it when the episode is here, and otherwise the voice of the device. */
  function playTheLine() {
    recorder.hush();
    if (onReplayLine && hasLineTimingAvailable()) startReplay();
    else overlay.querySelector('.teach-context .context-target-line .say-btn')?.click();
  }

  function openScene({ videoId, start }) {
    const hash = `#/video/${videoId}?t=${Math.max(0, Math.floor(start) - 1)}`;
    cleanupAndClose(false);
    if (window.location.hash === hash) window.dispatchEvent(new HashChangeEvent('hashchange'));
    else window.location.hash = hash;
  }

  overlay.addEventListener('click', (e) => {
    if (closed || isReplaying || activeHandwritingModal) return;
    const toolBtn = e.target.closest('[data-tool]');
    const voice = e.target.closest('[data-voice]')?.dataset.voice;
    const sceneBtn = e.target.closest('[data-scene]');
    if (toolBtn) {
      openTool = openTool === toolBtn.dataset.tool ? '' : toolBtn.dataset.tool;
      recorder.hush();
      for (const btn of overlay.querySelectorAll('[data-tool]')) btn.setAttribute('aria-expanded', String(btn.dataset.tool === openTool));
      renderTool();
      overlay.querySelector('#teach-tool').scrollIntoView({ block: 'nearest' });
    } else if (voice === 'line') playTheLine();
    else if (voice === 'record') {
      stopSpeaking();
      recorder.toggleRecording();
    } else if (voice === 'play') {
      stopSpeaking();
      recorder.togglePlaying();
    } else if (sceneBtn) openScene(scenes[Number(sceneBtn.dataset.scene)]);
  });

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
              ? isListeningMode
                ? "Here's what they said"
                : 'Check it yourself'
              : isListeningMode
                ? "No problem, here's what they said"
                : "No problem, here's the meaning";

    const bannerClass =
      verdict === 'incorrect' || verdict === 'unknown'
        ? 'teach-verdict is-accent'
        : verdict === 'correct'
          ? 'teach-verdict is-right'
          : 'teach-verdict is-ink';

    const metaTags = [];
    if (clip.isChengyu) metaTags.push('<span class="tag tag-accent">Chengyu</span>');
    if (clip.hskLevel) metaTags.push(`<span class="tag">HSK ${escapeHtml(clip.hskLevel)}</span>`);

    const hasLineTiming = hasLineTimingAvailable();
    const canReplayWithCC = Boolean(isListeningMode && hasLineTiming && onReplayWithCC);
    const contextTranslation = (isListeningMode && clip.sceneEnglish) || clip.sentenceTranslation || '';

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
                ? `<button type="button" id="teach-star-btn" class="btn btn-ghost btn-sm star-btn" aria-pressed="${isStarred}" title="Keep this phrase at the top of Review">
                    ${icon('star', 15)}
                    <span>${isStarred ? 'Starred' : 'Star'}</span>
                  </button>
                  <button type="button" id="teach-known-btn" class="btn btn-ghost btn-sm" title="Mark as known, skip this word in future episodes">
                    ${icon('check', 15)}
                    <span>I know this</span>
                  </button>`
                : ''
            }
          </div>
        </div>

        <div class="${bannerClass}" aria-live="polite">
          <div class="teach-verdict-top">
            <span class="teach-verdict-title">${verdict === 'correct' ? icon('check', 18) : ''}${escapeHtml(verdictTitle)}</span>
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
            canAppeal()
              ? '<button type="button" id="teach-appeal-btn" class="teach-appeal">No, I had it right</button>'
              : verdict === 'unknown' && !isCheckpoint
                ? '<button type="button" id="teach-undo-btn" class="teach-appeal">Undo, let me answer</button>'
                : ''
          }
          <div id="teach-tutor-note">${tutorNote()}</div>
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
                  <div class="word-with-say">
                    <span class="teach-hanzi" lang="zh-CN">${escapeHtml(clip.hanzi)}</span>
                    ${sayButton(clip.hanzi)}
                  </div>
                </div>
                <div class="teach-meaning">${escapeHtml(shortMeaning(clip.meaning).short)}</div>
                <details id="teach-dictionary" class="teach-dictionary" hidden>
                  <summary>More meanings</summary>
                  <div></div>
                </details>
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
                ${contextTranslation ? `<div class="teach-sentence-en">${escapeHtml(contextTranslation)}</div>` : ''}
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

        ${isCheckpoint ? '' : '<div id="teach-tools" class="teach-tools"></div><div id="teach-tool" class="teach-tool" hidden></div>'}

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
              ? `<div class="self-check-actions" role="group" aria-label="Did you have it?">
                  <button type="button" class="btn btn-secondary btn-lg" data-self-check="incorrect"><span>I missed it</span></button>
                  <button type="button" class="btn btn-secondary btn-lg" data-self-check="close"><span>Almost</span></button>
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

    renderDictionary();
    renderTools();
    overlay.querySelector('#teach-appeal-btn')?.addEventListener('click', appeal);
    overlay.querySelector('#teach-undo-btn')?.addEventListener('click', backToQuestion);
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
    const starBtn = overlay.querySelector('#teach-star-btn');
    starBtn?.addEventListener('click', async () => {
      isStarred = !isStarred;
      starBtn.setAttribute('aria-pressed', String(isStarred));
      starBtn.querySelector('span').textContent = isStarred ? 'Starred' : 'Star';
      await setPhraseStar(clip, isStarred).catch(() => {});
    });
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
        const verdict = btn.dataset.selfCheck;
        await saveResult(verdict);
        cleanupAndClose(true);
        showToast(`${clip.hanzi} counted as ${COUNTED_AS[verdict]}.`, {
          onAction: async () => {
            await takeBack();
            onTakenBack?.();
          },
        });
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
          await clearPhraseFeedback(clip.hanzi);
        }
      } catch {
        // Non-fatal
      }
    });
  }

  /** On the very first quiz ever, a few lines on how this goes. */
  async function showIntroOnce() {
    const [isSeen, studied] = await Promise.all([getSetting(INTRO_KEY, false), getSetting('reviewDays', null)]).catch(() => [true]);
    if (isSeen || closed) return;
    setSetting(INTRO_KEY, true).catch(() => {});
    if (studied || stage !== 'quiz') return;
    isFirstQuiz = true;
    overlay.querySelector('.quiz-header')?.insertAdjacentHTML('afterend', INTRO_HTML);
  }

  function render() {
    if (closed) return;
    stopSpeaking();
    if (stage === 'teach') {
      renderTeachStage();
    } else {
      renderQuizStage();
    }
    overlay.scrollTop = 0; // the question may have been scrolled down to its buttons
    // Re-rendering removes the button that was just pressed, so keep focus on the card itself
    if (!overlay.contains(document.activeElement)) overlay.focus({ preventScroll: true });
  }

  prepareAnswerCheck({ isQuiz: true });
  const dictionary = loadLexicalData()
    .then((loaded) => {
      lexicon = loaded;
      if (closed || stage !== 'teach') return;
      renderDictionary();
      renderTool();
    })
    .catch(() => {});
  stopTutorStatus = tutor.onStatus(showTutorNote);
  // Attach first: an input that is not on the page yet cannot take focus
  document.body.appendChild(overlay);
  bindSayButtons(overlay);
  releaseFocus = holdFocus(overlay);
  render();
  showIntroOnce();
  if (isByEar) overlay.querySelector('.by-ear-row .say-btn')?.click();

  return {
    close: () => cleanupAndClose(false),
  };
}
