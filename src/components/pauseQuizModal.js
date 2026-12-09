import {
  markWordKnown,
  recordClipQuizResult,
  recordDeckReview,
  saveClipTranslation,
} from '../db.js';
import { fetchSentenceTranslation, gradeAnswer } from '../grader.js';
import { icon } from '../icons.js';
import { formatDueLabel, ratingLabel } from '../sm2.js';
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
  onReplayLine,
  onWatchMoment,
  onGraded,
  onMarkedKnown,
  onContinue,
  continueLabel = 'Continue',
  progressLabel = '',
}) {
  const overlay = document.createElement('div');
  overlay.className = 'modal-backdrop pause-quiz-backdrop';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-labelledby', 'pause-quiz-title');

  document.body.classList.add('modal-open');

  let stage = 'quiz'; // 'quiz' | 'teach'
  let pinyinVisible = false;
  let lastUserAnswer = '';
  let lastResult = null; // { verdict, feedback, translation, source, nextDueLabel, rating }
  let isReplaying = false;
  let isGrading = false;
  let isListening = false;
  let voiceStatusText = '';
  let recognition = null;
  let cancelReplayFn = null;
  let activeHandwritingModal = null;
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
  }

  function cleanupAndClose(shouldResume = true) {
    closed = true;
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
    onContinue?.(shouldResume);
  }

  function startReplay() {
    if (!onReplayLine || isReplaying) return;
    stopVoiceRecognition();
    isReplaying = true;
    overlay.classList.add('is-replaying');
    renderReplayBanner();

    const lineStart = clip.lineStart != null ? clip.lineStart : Math.max(0, clip.timestamp - 3);
    const lineEnd = clip.lineEnd != null ? clip.lineEnd : clip.timestamp;

    cancelReplayFn = onReplayLine({
      start: lineStart,
      end: lineEnd,
      onDone: () => {
        isReplaying = false;
        cancelReplayFn = null;
        overlay.classList.remove('is-replaying');
        if (!closed) render();
      },
    });
  }

  function stopReplayEarly() {
    if (cancelReplayFn) {
      cancelReplayFn();
      cancelReplayFn = null;
    }
    isReplaying = false;
    overlay.classList.remove('is-replaying');
    render();
  }

  function renderReplayBanner() {
    overlay.innerHTML = `
      <div class="replay-bar paper-sheet">
        <div class="replay-bar-left">
          ${icon('volume', 17)}
          <span>Replaying line from ${escapeHtml(formatTime(clip.lineStart ?? Math.max(0, clip.timestamp - 3)))}…</span>
        </div>
        <button type="button" id="replay-return-btn" class="btn btn-secondary btn-sm">
          <span>Back to card</span>
        </button>
      </div>
    `;
    overlay.querySelector('#replay-return-btn').addEventListener('click', stopReplayEarly);
  }

  async function handleMarkKnown() {
    stopVoiceRecognition();
    await markWordKnown(clip.hanzi);
    onMarkedKnown?.(clip);
    cleanupAndClose(true);
  }

  async function enterTeachCard({
    userAnswer = '',
    verdict = 'unknown',
    feedback = '',
    translation = '',
    source = 'fuzzy',
  }) {
    stopVoiceRecognition();
    lastUserAnswer = userAnswer;
    const effectiveTranslation = translation || clip.sentenceTranslation || '';
    lastResult = { verdict, feedback, translation: effectiveTranslation, source };
    stage = 'teach';

    if (translation && translation !== clip.sentenceTranslation) {
      clip.sentenceTranslation = translation;
      saveClipTranslation(clip.id, translation).catch(() => {});
    }

    const mappedGrade =
      verdict === 'correct'
        ? 'perfect'
        : verdict === 'close'
          ? 'okay'
          : 'missed';

    const updated = clip.id ? await recordClipQuizResult(clip.id, mappedGrade) : null;
    const deckUpdated = await recordDeckReview(clip, verdict);
    if (deckUpdated) {
      lastResult.rating = deckUpdated.lastRating;
      lastResult.nextDueLabel = formatDueLabel(deckUpdated.dueAt);
    }
    if (updated) onGraded?.(updated, deckUpdated);
    else if (deckUpdated) onGraded?.(deckUpdated, deckUpdated);

    if (closed) return;
    render();

    // If user clicked "I don't know" and we don't yet have a sentence translation, fetch one in the background
    if (!effectiveTranslation && clip.sentence) {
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
    if (activeHandwritingModal) return;
    overlay.hidden = true;

    activeHandwritingModal = openQuizModal({
      clip: { ...clip, type: 'character' },
      onGraded(updated) {
        onGraded?.(updated);
      },
      onContinue() {
        activeHandwritingModal = null;
        document.body.classList.add('modal-open');
        overlay.hidden = false;
      },
    });
  }

  function renderQuizStage() {
    const hasLineTiming = clip.lineStart != null || clip.timestamp > 0;

    overlay.innerHTML = `
      <div class="paper-sheet flashcard-sheet pause-quiz-card">
        <div class="quiz-header">
          <div class="quiz-header-left">
            <h2 id="pause-quiz-title" class="flashcard-kicker">What does this mean?</h2>
            ${
              progressLabel
                ? `<span class="tag">${escapeHtml(progressLabel)}</span>`
                : `<span class="quiz-time-pill">${escapeHtml(formatTime(clip.timestamp))}</span>`
            }
          </div>
          <div class="quiz-header-right">
            <button type="button" id="quiz-known-btn" class="btn btn-ghost btn-sm" title="Mark as known — never quiz again">
              ${icon('check', 15)}
              <span>I know this</span>
            </button>
            <button type="button" id="quiz-skip-btn" class="icon-btn" aria-label="Skip and resume" title="Skip">
              ${icon('x', 17)}
            </button>
          </div>
        </div>

        <div class="pause-word-stage">
          <div id="pause-pinyin-slot" class="pause-pinyin" ${pinyinVisible ? '' : 'hidden'}>
            ${escapeHtml(clip.pinyin || '')}
          </div>
          <div class="pause-hanzi" lang="zh-CN">${escapeHtml(clip.hanzi)}</div>
          <div class="pause-assist-row">
            ${
              clip.pinyin
                ? `<button type="button" id="btn-show-pinyin" class="btn btn-ghost btn-sm">
                    ${icon('eye', 15)}
                    <span>${pinyinVisible ? 'Hide pinyin' : 'Show pinyin'}</span>
                  </button>`
                : ''
            }
            ${
              hasLineTiming && onReplayLine
                ? `<button type="button" id="btn-replay-line" class="btn btn-ghost btn-sm">
                    ${icon('rotate-ccw', 15)}
                    <span>Replay line</span>
                  </button>`
                : ''
            }
          </div>
        </div>

        <form id="pause-answer-form" class="pause-answer-form" novalidate>
          <div class="form-field">
            <label class="field-label" for="pause-answer-input">
              Answer in English (type, Scribble${SpeechRecognitionCtor ? ', or tap mic' : ', or keyboard mic'})
            </label>
            <div class="answer-input-row">
              <input
                id="pause-answer-input"
                name="answer"
                type="text"
                class="text-input input-lg"
                value="${escapeHtml(lastUserAnswer)}"
                placeholder="Write or speak what this means"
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
              <span>I don't know</span>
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
    const showPinyinBtn = overlay.querySelector('#btn-show-pinyin');
    const pinyinSlot = overlay.querySelector('#pause-pinyin-slot');
    const replayBtn = overlay.querySelector('#btn-replay-line');
    const micBtn = overlay.querySelector('#btn-voice-mic');
    const voiceStatusEl = overlay.querySelector('#voice-status');
    const dontKnowBtn = overlay.querySelector('#btn-dont-know');
    const checkBtn = overlay.querySelector('#btn-check-answer');
    const knownBtn = overlay.querySelector('#quiz-known-btn');
    const skipBtn = overlay.querySelector('#quiz-skip-btn');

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
      if (!SpeechRecognitionCtor || isGrading) return;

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
          isListening = true;
          updateMicButtonUI();
          setVoiceStatus('Listening (English)… tap mic to stop.');
        };

        rec.onresult = (event) => {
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
          const errCode = event?.error || '';
          isListening = false;
          recognition = null;
          updateMicButtonUI();
          if (errCode === 'not-allowed' || errCode === 'service-not-allowed') {
            setVoiceStatus('Microphone access was denied. Type or use keyboard dictation instead.');
          } else if (errCode === 'no-speech') {
            setVoiceStatus('No speech detected. Try again or type your answer.');
          } else if (errCode !== 'aborted') {
            setVoiceStatus('Voice input unavailable. Type or use keyboard dictation instead.');
          }
        };

        rec.onend = () => {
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
        setVoiceStatus('Could not start voice input. Type or use keyboard dictation instead.');
      }
    });

    showPinyinBtn?.addEventListener('click', () => {
      pinyinVisible = !pinyinVisible;
      pinyinSlot.hidden = !pinyinVisible;
      showPinyinBtn.querySelector('span').textContent = pinyinVisible
        ? 'Hide pinyin'
        : 'Show pinyin';
    });

    replayBtn?.addEventListener('click', () => {
      lastUserAnswer = answerInput.value;
      startReplay();
    });

    dontKnowBtn.addEventListener('click', () => {
      if (isGrading) return;
      enterTeachCard({
        userAnswer: '',
        verdict: 'unknown',
        feedback: 'Review the meaning and how it was used in the line.',
        source: 'unknown',
      });
    });

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (isGrading) return;
      stopVoiceRecognition();

      const typed = answerInput.value.trim();
      if (!typed) {
        enterTeachCard({
          userAnswer: '',
          verdict: 'unknown',
          feedback: 'Review the meaning and how it was used in the line.',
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
          userAnswer: typed,
        });

        if (closed) return;
        await enterTeachCard({
          userAnswer: typed,
          verdict: graded.verdict,
          feedback: graded.feedback,
          translation: graded.sentenceTranslation,
          source: graded.source,
        });
      } finally {
        isGrading = false;
      }
    });

    knownBtn.addEventListener('click', handleMarkKnown);
    skipBtn.addEventListener('click', () => cleanupAndClose(true));

    if (window.matchMedia('(pointer: fine)').matches) {
      answerInput.focus();
    }
  }

  function renderTeachStage() {
    const verdict = lastResult?.verdict || 'unknown';
    const verdictTitle =
      verdict === 'correct'
        ? 'Correct'
        : verdict === 'close'
          ? 'Close'
          : verdict === 'incorrect'
            ? 'Not quite'
            : 'Study Note';

    const bannerClass =
      verdict === 'incorrect' || verdict === 'unknown'
        ? 'teach-verdict is-accent'
        : 'teach-verdict is-ink';

    const metaTags = [];
    if (clip.isChengyu) metaTags.push('<span class="tag tag-accent">Chengyu</span>');
    if (clip.hskLevel) metaTags.push(`<span class="tag">HSK ${clip.hskLevel}</span>`);

    const hasLineTiming = clip.lineStart != null || clip.timestamp > 0;
    const contextTranslation = lastResult?.translation || clip.sentenceTranslation || clip.note || '';

    overlay.innerHTML = `
      <div class="paper-sheet flashcard-sheet teach-card">
        <div class="quiz-header">
          <div class="quiz-header-left">
            <h2 id="pause-quiz-title" class="flashcard-kicker">Teach Card</h2>
            ${
              progressLabel
                ? `<span class="tag">${escapeHtml(progressLabel)}</span>`
                : `<span class="quiz-time-pill">${escapeHtml(formatTime(clip.timestamp))}</span>`
            }
            ${metaTags.join('')}
          </div>
          <div class="quiz-header-right">
            <button type="button" id="teach-known-btn" class="btn btn-ghost btn-sm" title="Mark as known — never quiz again">
              ${icon('check', 15)}
              <span>I know this</span>
            </button>
          </div>
        </div>

        <div class="${bannerClass}">
          <div class="teach-verdict-top">
            <span class="teach-verdict-title">${escapeHtml(verdictTitle)}</span>
            ${
              lastUserAnswer
                ? `<span class="teach-user-answer">Your answer: "${escapeHtml(lastUserAnswer)}"</span>`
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
              ? `<div class="teach-sm2-meta">Deck: ${escapeHtml(ratingLabel(lastResult.rating))} · Next review: ${escapeHtml(lastResult.nextDueLabel || 'Due now')}</div>`
              : ''
          }
        </div>

        <div class="teach-entry">
          <div class="hanzi-stack hanzi-stack-center">
            ${
              clip.pinyin
                ? `<span class="teach-pinyin">${escapeHtml(clip.pinyin)}</span>`
                : ''
            }
            <span class="teach-hanzi" lang="zh-CN">${escapeHtml(clip.hanzi)}</span>
          </div>
          <div class="teach-meaning">${escapeHtml(clip.meaning || '—')}</div>
        </div>

        ${
          clip.sentence
            ? `
              <div class="teach-context">
                <div class="teach-context-label">In this line</div>
                <div class="teach-sentence" lang="zh-CN">
                  ${highlightWord(clip.sentence, clip.hanzi)}
                </div>
                <div id="teach-sentence-en" class="teach-sentence-en" ${contextTranslation ? '' : 'hidden'}>
                  ${escapeHtml(contextTranslation)}
                </div>
              </div>
            `
            : clip.note
              ? `
                <div class="teach-context">
                  <div class="teach-context-label">Note</div>
                  <div class="teach-sentence-en">${escapeHtml(clip.note)}</div>
                </div>
              `
              : ''
        }

        <div class="teach-actions">
          <div class="teach-secondary-actions">
            ${
              hasLineTiming && onReplayLine
                ? `<button type="button" id="btn-teach-replay" class="btn btn-secondary">
                    ${icon('rotate-ccw', 16)}
                    <span>Replay line</span>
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

          <button type="button" id="btn-teach-continue" class="btn btn-primary btn-lg btn-block">
            <span>${escapeHtml(continueLabel)}</span>
            ${icon('arrow-right', 17)}
          </button>
        </div>
      </div>
    `;

    overlay.querySelector('#btn-teach-replay')?.addEventListener('click', startReplay);
    overlay.querySelector('#btn-watch-moment')?.addEventListener('click', () => {
      const targetTime = clip.lineStart != null ? clip.lineStart : Math.max(0, (clip.timestamp || 0) - 3);
      cleanupAndClose(false);
      onWatchMoment?.(clip.videoId, targetTime);
    });
    overlay.querySelector('#btn-practice-writing')?.addEventListener('click', openHandwritingPractice);
    overlay.querySelector('#teach-known-btn').addEventListener('click', handleMarkKnown);
    overlay.querySelector('#btn-teach-continue').addEventListener('click', () => cleanupAndClose(true));
  }

  function render() {
    if (isReplaying) {
      renderReplayBanner();
    } else if (stage === 'teach') {
      renderTeachStage();
    } else {
      renderQuizStage();
    }
  }

  render();
  document.body.appendChild(overlay);

  return {
    close: () => cleanupAndClose(false),
  };
}
