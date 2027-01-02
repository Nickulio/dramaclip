import HanziWriter from 'hanzi-writer';
import { getSetting, loadStrokeData, recordClipQuizResult, recordDeckReview, setSetting } from '../db.js';
import { holdFocus } from '../focus.js';
import { icon } from '../icons.js';
import { getTheme } from '../theme.js';
import {
  computeHandwritingGrade,
  escapeHtml,
  extractHanziChars,
  formatTime,
  gradeLabel,
} from '../utils.js';

/**
 * Open the Quiz Flashcard on paper over a flat 40% black overlay.
 * Calling Continue closes the card and invokes onContinue() to resume playback.
 */
export function openQuizModal({ clip, practiceOnly = false, onGraded, onContinue }) {
  const overlay = document.createElement('div');
  overlay.className = 'modal-backdrop quiz-backdrop';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-labelledby', 'quiz-modal-title');

  document.body.classList.add('modal-open');

  let cleanupFns = [];
  let closed = false;

  function closeAndContinue(shouldResume = true) {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKeyDown);
    for (const fn of cleanupFns) {
      try {
        fn();
      } catch {
        // Ignore cleanup errors
      }
    }
    cleanupFns = [];
    document.body.classList.remove('modal-open');
    overlay.remove();
    onContinue?.(shouldResume);
    releaseFocus();
  }

  let backdropPointerDown = false;
  overlay.addEventListener('pointerdown', (e) => {
    backdropPointerDown = e.target === overlay;
  });
  overlay.addEventListener('click', (e) => {
    if (backdropPointerDown && e.target === overlay && !closed) {
      closeAndContinue(true);
    }
    backdropPointerDown = false;
  });

  function onKeyDown(e) {
    if (closed || e.isComposing) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeAndContinue(true);
    }
  }
  document.addEventListener('keydown', onKeyDown);

  if (clip.type === 'character') {
    mountCharacterQuiz(overlay, clip, { practiceOnly, onGraded, closeAndContinue, cleanupFns });
  } else {
    mountPhraseQuiz(overlay, clip, { onGraded, closeAndContinue });
  }

  document.body.appendChild(overlay);
  const releaseFocus = holdFocus(overlay);

  return {
    close: () => closeAndContinue(false),
  };
}

const MODE_HINTS = {
  trace: 'Go over the grey character, one stroke at a time.',
  memory: 'Write it from memory. A hint comes after three misses.',
};

function mountCharacterQuiz(overlay, clip, { practiceOnly, onGraded, closeAndContinue, cleanupFns }) {
  const chars = extractHanziChars(clip.hanzi);
  const continueText = practiceOnly ? 'Back to card' : 'Continue Watching';
  let currentIndex = 0;
  let writer = null;
  let isAnimating = false;
  let currentCharDone = false;
  let currentCharMistakes = 0;
  let currentCharNeededHint = false;
  let totalStrokesCount = 0;
  let completedStrokesCount = 0;
  let allDone = false;
  let isDisposed = false;
  let loadToken = 0;
  let activeAnimId = 0;
  let loadFailed = false;

  let writeMode = 'trace'; // 'trace' has the character to go over, 'memory' an empty box

  const charResults = new Array(chars.length).fill(null);

  // Grid size >= 300px, ergonomic for Apple Pencil in iPad landscape and portrait
  const computeGridSize = () => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    if (vw >= 900 && vh >= 680) return 340;
    if (vw >= 700) return 320;
    return 300;
  };

  const gridSize = computeGridSize();
  const isDark = getTheme() === 'dark';
  const inkColor = isDark ? '#EDE7DA' : '#1C1A17';
  const outlineColor = isDark ? '#4A453E' : '#C5BCAE';
  const accentColor = '#B23A2B';

  overlay.innerHTML = `
    <div class="paper-sheet quiz-card quiz-card-character">
      <div class="quiz-header">
        <div class="quiz-header-left">
          <span class="tag tag-accent">${icon('pen-tool', 12)}Character Quiz</span>
          <span class="quiz-time-pill">${escapeHtml(formatTime(clip.timestamp))}</span>
        </div>
        <h2 id="quiz-modal-title" class="sr-only">Character Handwriting Quiz</h2>
        <button type="button" class="btn btn-ghost btn-sm" id="quiz-skip-btn">
          <span>Skip</span>
          ${icon('x', 15)}
        </button>
      </div>

      <div class="quiz-char-layout">
        <div class="quiz-grid-column">
          <div
            id="tianzige-stage"
            class="tianzige-stage"
            style="width: ${gridSize}px; height: ${gridSize}px;"
            aria-label="Handwriting practice grid"
          >
            <svg class="tianzige-bg" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
              <rect x="0.75" y="0.75" width="98.5" height="98.5" fill="none" stroke="#B23A2B" stroke-width="0.9" />
              <line x1="50" y1="1" x2="50" y2="99" stroke="#B23A2B" stroke-opacity="0.45" stroke-width="0.6" stroke-dasharray="2.8 2.8" />
              <line x1="1" y1="50" x2="99" y2="50" stroke="#B23A2B" stroke-opacity="0.45" stroke-width="0.6" stroke-dasharray="2.8 2.8" />
            </svg>
            <div id="hanzi-writer-target" class="hanzi-writer-target"></div>
            <div id="grid-status-overlay" class="grid-status-overlay" hidden></div>
          </div>

          <div class="grid-footer-meta">
            <span id="stroke-progress" class="stroke-progress">Loading strokes…</span>
            <span id="cache-indicator" class="cache-indicator"></span>
          </div>
        </div>

        <div class="quiz-info-column">
          <div id="char-progress-bar" class="char-progress-bar" aria-label="Character progress"></div>

          <div class="quiz-prompt-box">
            ${
              clip.pinyin
                ? `<div class="quiz-pinyin">${escapeHtml(clip.pinyin)}</div>`
                : ''
            }
            ${
              clip.meaning
                ? `<div class="quiz-meaning">${escapeHtml(clip.meaning)}</div>`
                : ''
            }
            ${
              clip.note
                ? `
                  <div class="tip-callout">
                    <span class="tip-callout-label">How natives use it</span>
                    <div>${escapeHtml(clip.note)}</div>
                  </div>
                `
                : ''
            }
          </div>

          <div class="cc-pos-group write-modes" role="group" aria-label="How to practice">
            <button type="button" id="btn-stroke-order" class="cc-pos-btn" aria-pressed="false">Watch</button>
            <button type="button" class="cc-pos-btn" data-write-mode="trace" aria-pressed="false">Trace</button>
            <button type="button" class="cc-pos-btn" data-write-mode="memory" aria-pressed="false">From memory</button>
          </div>

          <div id="quiz-feedback" class="quiz-feedback" aria-live="polite">
            Write in the box with Apple Pencil, a finger or the mouse.
          </div>

          <div id="quiz-grade-banner" class="quiz-grade-banner" aria-live="polite" hidden></div>

          <p class="quiz-encouragement">Even one calm pass helps your hand remember the shape.</p>

          <div class="quiz-char-controls">
            <button type="button" id="btn-practice-again" class="btn btn-secondary">
              ${icon('rotate-ccw', 16)}
              <span>Practice again</span>
            </button>
          </div>

          <div class="quiz-primary-action">
            <button type="button" id="btn-next-char" class="btn btn-primary btn-lg btn-block" hidden>
              <span>Next Character</span>
              ${icon('arrow-right', 17)}
            </button>
            <button type="button" id="btn-continue" class="btn btn-ghost btn-lg btn-block">
              <span>${continueText}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  `;

  const stageEl = overlay.querySelector('#tianzige-stage');
  const targetEl = overlay.querySelector('#hanzi-writer-target');
  const statusOverlayEl = overlay.querySelector('#grid-status-overlay');
  const strokeProgressEl = overlay.querySelector('#stroke-progress');
  const cacheIndicatorEl = overlay.querySelector('#cache-indicator');
  const progressBarEl = overlay.querySelector('#char-progress-bar');
  const feedbackEl = overlay.querySelector('#quiz-feedback');
  const gradeBannerEl = overlay.querySelector('#quiz-grade-banner');
  const strokeOrderBtn = overlay.querySelector('#btn-stroke-order');
  const practiceAgainBtn = overlay.querySelector('#btn-practice-again');
  const nextCharBtn = overlay.querySelector('#btn-next-char');
  const continueBtn = overlay.querySelector('#btn-continue');
  const skipBtn = overlay.querySelector('#quiz-skip-btn');

  // Block iPad Safari scroll, bounce, and pinch-zoom while writing on the grid
  const preventTouchDefault = (e) => {
    e.preventDefault();
  };
  stageEl.addEventListener('touchmove', preventTouchDefault, { passive: false });
  stageEl.addEventListener('touchstart', preventTouchDefault, { passive: false });
  stageEl.addEventListener('gesturestart', preventTouchDefault, { passive: false });
  stageEl.addEventListener('gesturechange', preventTouchDefault, { passive: false });

  cleanupFns.push(() => {
    isDisposed = true;
    loadToken += 1;
    activeAnimId += 1;
    stageEl.removeEventListener('touchmove', preventTouchDefault);
    stageEl.removeEventListener('touchstart', preventTouchDefault);
    stageEl.removeEventListener('gesturestart', preventTouchDefault);
    stageEl.removeEventListener('gesturechange', preventTouchDefault);
    try {
      writer?.cancelQuiz?.();
    } catch {
      // Ignore
    }
    writer = null;
  });

  function renderProgressPills() {
    if (chars.length <= 1) {
      const done = charResults[0];
      progressBarEl.innerHTML = `
        <span class="char-step-label">Character 1 of 1</span>
        ${
          done
            ? `<span class="char-box char-box-done" lang="zh-CN">${escapeHtml(chars[0])}</span>`
            : `<span class="char-box char-box-active">?</span>`
        }
      `;
      return;
    }

    const boxes = chars
      .map((ch, idx) => {
        const res = charResults[idx];
        if (res) {
          return `<span class="char-box char-box-done" lang="zh-CN" title="${gradeLabel(res.grade)}">${escapeHtml(ch)}</span>`;
        }
        if (idx === currentIndex) {
          return `<span class="char-box char-box-active">${idx + 1}</span>`;
        }
        return `<span class="char-box">${idx + 1}</span>`;
      })
      .join('');

    progressBarEl.innerHTML = `
      <span class="char-step-label">Character ${currentIndex + 1} of ${chars.length}</span>
      <div class="char-pills">${boxes}</div>
    `;
  }

  function showMode(mode) {
    strokeOrderBtn.classList.toggle('is-active', mode === 'watch');
    strokeOrderBtn.setAttribute('aria-pressed', String(mode === 'watch'));
    overlay.querySelectorAll('[data-write-mode]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.writeMode === mode);
      btn.setAttribute('aria-pressed', String(btn.dataset.writeMode === mode));
    });
  }

  function setFeedback(text, tone = 'neutral') {
    feedbackEl.textContent = text;
    feedbackEl.className = `quiz-feedback tone-${tone}`;
  }

  function updateStrokeCounter() {
    const missLabel = currentCharMistakes === 1 ? 'miss' : 'misses';
    if (totalStrokesCount > 0) {
      strokeProgressEl.textContent = `Stroke ${completedStrokesCount} of ${totalStrokesCount} · ${currentCharMistakes} ${missLabel}`;
    } else {
      strokeProgressEl.textContent = `${currentCharMistakes} ${missLabel}`;
    }
  }

  function showGradeBanner(grade, detailText) {
    gradeBannerEl.hidden = false;
    gradeBannerEl.className = `quiz-grade-banner grade-${grade}`;
    gradeBannerEl.innerHTML = `
      <span class="grade-title">${escapeHtml(gradeLabel(grade))}</span>
      <span class="grade-detail">${escapeHtml(detailText)}</span>
    `;
  }

  function hideGradeBanner() {
    gradeBannerEl.hidden = true;
    gradeBannerEl.innerHTML = '';
  }

  function startQuizOnWriter() {
    if (!writer) return;
    isAnimating = false;
    currentCharDone = false;
    currentCharMistakes = 0;
    currentCharNeededHint = false;
    completedStrokesCount = 0;
    hideGradeBanner();
    nextCharBtn.hidden = true;
    continueBtn.hidden = false;
    continueBtn.className = 'btn btn-ghost btn-lg btn-block';
    continueBtn.innerHTML = `<span>${continueText}</span>`;
    updateStrokeCounter();
    setFeedback(MODE_HINTS[writeMode], 'neutral');
    showMode(writeMode);

    writer.hideCharacter({ duration: 0 });
    if (writeMode === 'trace') writer.showOutline({ duration: 0 });
    else writer.hideOutline({ duration: 0 });

    writer.quiz({
      showHintAfterMisses: 3,
      highlightOnComplete: true,
      acceptBackwardsStrokes: false,
      leniency: 1.05,
      onMistake(strokeData) {
        currentCharMistakes = strokeData.totalMistakes;
        if (strokeData.mistakesOnStroke >= 3) {
          currentCharNeededHint = true;
        }
        updateStrokeCounter();

        if (strokeData.mistakesOnStroke >= 3) {
          setFeedback(
            `Here is a hint for stroke ${strokeData.strokeNum + 1}. Trace along the highlighted line.`,
            'warn'
          );
        } else if (strokeData.isBackwards) {
          setFeedback(
            `Close. Stroke ${strokeData.strokeNum + 1} goes the other direction. Try it again.`,
            'warn'
          );
        } else {
          setFeedback(
            `Almost. Try stroke ${strokeData.strokeNum + 1} once more (${strokeData.mistakesOnStroke}/3 before a hint appears).`,
            'warn'
          );
        }
      },
      onCorrectStroke(strokeData) {
        completedStrokesCount = strokeData.strokeNum + 1;
        currentCharMistakes = strokeData.totalMistakes;
        updateStrokeCounter();

        if (strokeData.strokesRemaining > 0) {
          setFeedback(
            `Nice stroke. ${strokeData.strokesRemaining} ${
              strokeData.strokesRemaining === 1 ? 'stroke' : 'strokes'
            } left.`,
            'good'
          );
        }
      },
      async onComplete(summary) {
        currentCharDone = true;
        currentCharMistakes = summary.totalMistakes;
        completedStrokesCount = totalStrokesCount || completedStrokesCount + 1;
        updateStrokeCounter();

        const charGrade = computeHandwritingGrade(
          currentCharMistakes,
          currentCharNeededHint
        );
        charResults[currentIndex] = {
          char: chars[currentIndex],
          mistakes: currentCharMistakes,
          neededHint: currentCharNeededHint,
          grade: charGrade,
        };
        renderProgressPills();

        const isLastChar = currentIndex >= chars.length - 1;
        if (!isLastChar) {
          const hintNote = currentCharNeededHint ? ' · hint used' : '';
          showGradeBanner(
            charGrade,
            `"${chars[currentIndex]}": ${currentCharMistakes} ${
              currentCharMistakes === 1 ? 'miss' : 'misses'
            }${hintNote}`
          );
          setFeedback('Nicely written. Move to the next character when ready, or practice this one again.', 'good');
          nextCharBtn.hidden = false;
          continueBtn.hidden = true;
        } else {
          allDone = true;
          const totalClipMistakes = charResults.reduce(
            (sum, r) => sum + (r?.mistakes || 0),
            0
          );
          const anyHint = charResults.some((r) => r?.neededHint);
          const finalGrade = computeHandwritingGrade(totalClipMistakes, anyHint);

          const hintNote = anyHint ? ' · hints used' : '';
          showGradeBanner(
            finalGrade,
            `${totalClipMistakes} total ${
              totalClipMistakes === 1 ? 'miss' : 'misses'
            }${hintNote}`
          );
          setFeedback(
            `All done with "${clip.hanzi}".${practiceOnly ? '' : ' Tap Continue whenever you are ready to keep watching.'}`,
            'good'
          );
          nextCharBtn.hidden = true;
          continueBtn.hidden = false;
          continueBtn.className = 'btn btn-primary btn-lg btn-block';
          continueBtn.innerHTML = `<span>${continueText}</span>${icon('arrow-right', 17)}`;

          // Opened from the study card, the meaning was already graded; writing is extra practice
          if (practiceOnly) return;
          const updated = clip.id ? await recordClipQuizResult(clip.id, finalGrade) : null;
          await recordDeckReview(clip, finalGrade);
          if (!isDisposed && updated) onGraded?.(updated);
        }
      },
    });
  }

  async function loadCharacterAt(index) {
    const token = ++loadToken;
    activeAnimId += 1;
    currentIndex = index;
    currentCharDone = false;
    isAnimating = false;
    loadFailed = false;
    totalStrokesCount = 0;
    completedStrokesCount = 0;
    currentCharMistakes = 0;
    currentCharNeededHint = false;

    renderProgressPills();
    hideGradeBanner();
    nextCharBtn.hidden = true;
    nextCharBtn.innerHTML = `<span>Next Character</span>${icon('arrow-right', 17)}`;
    continueBtn.hidden = false;
    continueBtn.className = 'btn btn-ghost btn-lg btn-block';
    continueBtn.innerHTML = `<span>${continueText}</span>`;

    if (writer) {
      try {
        writer.cancelQuiz();
      } catch {
        // Ignore
      }
      writer = null;
    }

    targetEl.innerHTML = '';
    statusOverlayEl.hidden = false;
    statusOverlayEl.innerHTML = '<span>Loading stroke data…</span>';
    cacheIndicatorEl.textContent = '';
    strokeProgressEl.textContent = 'Loading strokes…';
    strokeOrderBtn.disabled = true;
    practiceAgainBtn.disabled = true;

    const char = chars[index];
    if (!char) {
      loadFailed = true;
      statusOverlayEl.innerHTML =
        '<span>No Chinese characters found in this clip yet.</span>';
      setFeedback('Edit this clip to add Chinese characters (汉字).', 'warn');
      return;
    }

    try {
      const { data, fromCache } = await loadStrokeData(char);
      if (isDisposed || token !== loadToken) return;
      totalStrokesCount = Array.isArray(data?.strokes) ? data.strokes.length : 0;
      cacheIndicatorEl.textContent = fromCache ? 'Offline ready' : 'Saved offline';
      statusOverlayEl.hidden = true;

      writer = HanziWriter.create(targetEl, char, {
        width: gridSize,
        height: gridSize,
        padding: 18,
        showCharacter: false,
        showOutline: false,
        strokeColor: inkColor,
        outlineColor,
        drawingColor: inkColor,
        drawingWidth: 16,
        highlightColor: accentColor,
        highlightCompleteColor: accentColor,
        strokeAnimationSpeed: 1.1,
        delayBetweenStrokes: 260,
        charDataLoader: (_c, onLoad) => {
          onLoad(data);
        },
      });

      strokeOrderBtn.disabled = false;
      practiceAgainBtn.disabled = false;
      startQuizOnWriter();
    } catch {
      if (isDisposed || token !== loadToken) return;
      loadFailed = true;
      statusOverlayEl.hidden = false;
      statusOverlayEl.innerHTML = `
        <div class="grid-error">
          <div class="grid-error-char" lang="zh-CN">${escapeHtml(char)}</div>
          <p>Stroke guide isn't available for this character right now.</p>
          <p class="muted-small">If you're offline, connect once to save it for offline practice. You can still move on anytime.</p>
        </div>
      `;
      strokeProgressEl.textContent = 'Strokes unavailable';
      practiceAgainBtn.disabled = false;
      setFeedback('No worries. Try again later or move on when ready.', 'warn');
      if (index + 1 < chars.length) {
        nextCharBtn.hidden = false;
        nextCharBtn.innerHTML = `<span>Skip to next character</span>${icon('arrow-right', 17)}`;
        continueBtn.hidden = false;
        continueBtn.className = 'btn btn-ghost btn-lg btn-block';
      } else {
        continueBtn.className = 'btn btn-primary btn-lg btn-block';
      }
    }
  }

  strokeOrderBtn.addEventListener('click', () => {
    if (!writer || isAnimating) return;
    const animId = ++activeAnimId;
    isAnimating = true;
    const wasDone = currentCharDone;
    if (!wasDone) {
      currentCharNeededHint = true;
    }
    try {
      writer.cancelQuiz();
    } catch {
      // Ignore
    }
    strokeOrderBtn.disabled = true;
    showMode('watch');
    setFeedback('Watch how it is written. Then it is your turn.', 'neutral');

    writer.animateCharacter({
      onComplete() {
        if (isDisposed || animId !== activeAnimId) return;
        isAnimating = false;
        strokeOrderBtn.disabled = false;
        if (!wasDone) {
          const preservedHint = currentCharNeededHint;
          const preservedMistakes = currentCharMistakes;
          startQuizOnWriter();
          currentCharNeededHint = preservedHint;
          currentCharMistakes = preservedMistakes;
          updateStrokeCounter();
          setFeedback(`Your turn. ${MODE_HINTS[writeMode]}`, 'neutral');
        } else {
          showMode(writeMode);
          setFeedback('Watch again anytime, or tap Practice again.', 'good');
        }
      },
    });
  });

  overlay.querySelectorAll('[data-write-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      writeMode = btn.dataset.writeMode;
      setSetting('writingMode', writeMode).catch(() => {});
      showMode(writeMode);
      if (loadFailed || !writer) return;
      activeAnimId += 1;
      strokeOrderBtn.disabled = false;
      if (isAnimating) {
        loadCharacterAt(currentIndex);
        return;
      }
      try {
        writer.cancelQuiz();
      } catch {
        // Ignore
      }
      charResults[currentIndex] = null;
      allDone = false;
      renderProgressPills();
      startQuizOnWriter();
    });
  });

  practiceAgainBtn.addEventListener('click', () => {
    if (loadFailed) {
      loadCharacterAt(currentIndex);
      return;
    }
    if (!writer) return;
    if (isAnimating) {
      charResults[currentIndex] = null;
      allDone = false;
      loadCharacterAt(currentIndex);
      return;
    }
    if (allDone && chars.length > 1) {
      allDone = false;
      charResults.fill(null);
      loadCharacterAt(0);
    } else {
      charResults[currentIndex] = null;
      allDone = false;
      renderProgressPills();
      startQuizOnWriter();
    }
  });

  nextCharBtn.addEventListener('click', () => {
    if (currentIndex + 1 < chars.length) {
      loadCharacterAt(currentIndex + 1);
    }
  });

  continueBtn.addEventListener('click', () => closeAndContinue(true));
  skipBtn.addEventListener('click', () => closeAndContinue(true));

  getSetting('writingMode', 'trace')
    .catch(() => 'trace')
    .then((saved) => {
      if (isDisposed) return;
      writeMode = saved === 'memory' ? 'memory' : 'trace';
      loadCharacterAt(0);
    });
}

function mountPhraseQuiz(overlay, clip, { onGraded, closeAndContinue }) {
  let revealed = false;
  let selectedGrade = null;

  overlay.innerHTML = `
    <div class="paper-sheet quiz-card quiz-card-phrase">
      <div class="quiz-header">
        <div class="quiz-header-left">
          <span class="tag">${icon('book-open', 12)}Phrase Quiz</span>
          <span class="quiz-time-pill">${escapeHtml(formatTime(clip.timestamp))}</span>
        </div>
        <h2 id="quiz-modal-title" class="sr-only">Phrase Meaning Quiz</h2>
        <button type="button" class="btn btn-ghost btn-sm" id="quiz-skip-btn">
          <span>Skip</span>
          ${icon('x', 15)}
        </button>
      </div>

      <div class="phrase-prompt">
        ${
          clip.pinyin
            ? `<div class="phrase-pinyin">${escapeHtml(clip.pinyin)}</div>`
            : ''
        }
        <div class="phrase-hanzi" lang="zh-CN">${escapeHtml(clip.hanzi)}</div>
      </div>

      <div class="form-field">
        <label class="field-label" for="phrase-answer-input">
          What does this mean in English?
        </label>
        <p class="modal-helper">Write with Apple Pencil Scribble, dictate, or type, then compare when ready.</p>
        <textarea
          id="phrase-answer-input"
          rows="2"
          class="text-input text-area input-lg"
          placeholder="Your best guess in English"
        ></textarea>
      </div>

      <div id="phrase-reveal-box" class="phrase-reveal-box" aria-live="polite" hidden>
        <div class="reveal-label">Saved Meaning</div>
        <div class="reveal-meaning">${escapeHtml(clip.meaning || '')}</div>
        ${
          clip.note
            ? `
              <div class="tip-callout">
                <span class="tip-callout-label">How natives use it</span>
                <div>${escapeHtml(clip.note)}</div>
              </div>
            `
            : ''
        }
      </div>

      <div id="phrase-reveal-actions" class="phrase-reveal-actions">
        <button type="button" id="btn-reveal" class="btn btn-primary btn-lg btn-block">
          ${icon('eye', 17)}
          <span>Show Meaning</span>
        </button>
      </div>

      <div id="phrase-grade-section" class="phrase-grade-section" hidden>
        <div class="field-label">How did that feel?</div>
        <div class="grade-buttons" role="group" aria-label="Self-grade">
          <button type="button" class="btn grade-btn grade-btn-missed" data-grade="missed">
            Missed
          </button>
          <button type="button" class="btn grade-btn grade-btn-okay" data-grade="okay">
            Okay
          </button>
          <button type="button" class="btn grade-btn grade-btn-perfect" data-grade="perfect">
            Perfect
          </button>
        </div>

        <button type="button" id="btn-phrase-continue" class="btn btn-primary btn-lg btn-block" disabled>
          <span>Pick a rating to continue</span>
        </button>
      </div>
    </div>
  `;

  const revealBtn = overlay.querySelector('#btn-reveal');
  const revealActions = overlay.querySelector('#phrase-reveal-actions');
  const revealBox = overlay.querySelector('#phrase-reveal-box');
  const gradeSection = overlay.querySelector('#phrase-grade-section');
  const gradeButtons = overlay.querySelectorAll('[data-grade]');
  const continueBtn = overlay.querySelector('#btn-phrase-continue');
  const skipBtn = overlay.querySelector('#quiz-skip-btn');

  revealBtn.addEventListener('click', () => {
    if (revealed) return;
    revealed = true;
    revealBox.hidden = false;
    revealActions.hidden = true;
    gradeSection.hidden = false;
  });

  gradeButtons.forEach((btn) => {
    btn.addEventListener('click', async () => {
      selectedGrade = btn.dataset.grade;
      gradeButtons.forEach((b) => {
        const isOn = b.dataset.grade === selectedGrade;
        b.classList.toggle('is-selected', isOn);
        b.setAttribute('aria-pressed', String(isOn));
      });
      continueBtn.disabled = false;
      continueBtn.innerHTML = `<span>Continue Watching</span>${icon('arrow-right', 17)}`;

      const updated = clip.id ? await recordClipQuizResult(clip.id, selectedGrade) : null;
      if (updated) onGraded?.(updated);
    });
  });

  continueBtn.addEventListener('click', () => {
    closeAndContinue(true);
  });

  skipBtn.addEventListener('click', () => {
    closeAndContinue(true);
  });
}
