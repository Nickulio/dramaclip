import HanziWriter from 'hanzi-writer';
import { loadStrokeData, recordClipQuizResult, recordDeckReview } from '../db.js';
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
export function openQuizModal({ clip, onGraded, onContinue }) {
  const overlay = document.createElement('div');
  overlay.className = 'modal-backdrop quiz-backdrop';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-labelledby', 'quiz-modal-title');

  document.body.classList.add('modal-open');

  let cleanupFns = [];

  function closeAndContinue(shouldResume = true) {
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
  }

  if (clip.type === 'character') {
    mountCharacterQuiz(overlay, clip, { onGraded, closeAndContinue, cleanupFns });
  } else {
    mountPhraseQuiz(overlay, clip, { onGraded, closeAndContinue });
  }

  document.body.appendChild(overlay);

  return {
    close: () => closeAndContinue(false),
  };
}

function mountCharacterQuiz(overlay, clip, { onGraded, closeAndContinue, cleanupFns }) {
  const chars = extractHanziChars(clip.hanzi);
  let currentIndex = 0;
  let writer = null;
  let isAnimating = false;
  let currentCharDone = false;
  let currentCharMistakes = 0;
  let currentCharNeededHint = false;
  let totalStrokesCount = 0;
  let completedStrokesCount = 0;
  let allDone = false;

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
  const outlineColor = isDark ? '#33302B' : '#DDD6C8';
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
                ? `<div class="quiz-note">${escapeHtml(clip.note)}</div>`
                : ''
            }
          </div>

          <div id="quiz-feedback" class="quiz-feedback" aria-live="polite">
            Write the character in the 田字格 grid using Apple Pencil or finger.
          </div>

          <div id="quiz-grade-banner" class="quiz-grade-banner" hidden></div>

          <div class="quiz-char-controls">
            <button type="button" id="btn-stroke-order" class="btn btn-secondary">
              ${icon('play', 16)}
              <span>Show stroke order</span>
            </button>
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
              <span>Continue Watching</span>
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

  function setFeedback(text, tone = 'neutral') {
    feedbackEl.textContent = text;
    feedbackEl.className = `quiz-feedback tone-${tone}`;
  }

  function updateStrokeCounter() {
    if (totalStrokesCount > 0) {
      strokeProgressEl.textContent = `Strokes: ${completedStrokesCount} / ${totalStrokesCount} · Mistakes: ${currentCharMistakes}`;
    } else {
      strokeProgressEl.textContent = `Mistakes: ${currentCharMistakes}`;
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
    continueBtn.innerHTML = '<span>Continue Watching</span>';
    updateStrokeCounter();
    setFeedback('Draw stroke 1 with Apple Pencil or finger.', 'neutral');

    writer.hideCharacter({ duration: 0 });
    writer.hideOutline({ duration: 0 });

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
            `Hint shown for stroke ${strokeData.strokeNum + 1}. Trace the highlighted direction.`,
            'warn'
          );
        } else if (strokeData.isBackwards) {
          setFeedback(
            `Wrong stroke direction on stroke ${strokeData.strokeNum + 1}. Try drawing it the other way.`,
            'warn'
          );
        } else {
          setFeedback(
            `Not quite — try stroke ${strokeData.strokeNum + 1} again (${strokeData.mistakesOnStroke}/3 before hint).`,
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
            `Good stroke. ${strokeData.strokesRemaining} ${
              strokeData.strokesRemaining === 1 ? 'stroke' : 'strokes'
            } remaining.`,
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
            `"${chars[currentIndex]}" — ${currentCharMistakes} ${
              currentCharMistakes === 1 ? 'mistake' : 'mistakes'
            }${hintNote}`
          );
          setFeedback('Character complete. Move to the next character or practice again.', 'good');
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
              totalClipMistakes === 1 ? 'mistake' : 'mistakes'
            }${hintNote}`
          );
          setFeedback(
            `Finished "${clip.hanzi}". Tap Continue to resume watching.`,
            'good'
          );
          nextCharBtn.hidden = true;
          continueBtn.hidden = false;
          continueBtn.className = 'btn btn-primary btn-lg btn-block';
          continueBtn.innerHTML = `<span>Continue Watching</span>${icon('arrow-right', 17)}`;

          const updated = clip.id ? await recordClipQuizResult(clip.id, finalGrade) : null;
          await recordDeckReview(clip, finalGrade);
          if (updated) onGraded?.(updated);
        }
      },
    });
  }

  async function loadCharacterAt(index) {
    currentIndex = index;
    currentCharDone = false;
    isAnimating = false;
    totalStrokesCount = 0;
    completedStrokesCount = 0;
    currentCharMistakes = 0;
    currentCharNeededHint = false;

    renderProgressPills();
    hideGradeBanner();
    nextCharBtn.hidden = true;
    continueBtn.hidden = false;
    continueBtn.className = 'btn btn-ghost btn-lg btn-block';
    continueBtn.innerHTML = '<span>Continue Watching</span>';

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
      statusOverlayEl.innerHTML =
        '<span>No valid Chinese characters found in this clip.</span>';
      setFeedback('Edit this clip to include Chinese characters (汉字).', 'warn');
      return;
    }

    try {
      const { data, fromCache } = await loadStrokeData(char);
      totalStrokesCount = Array.isArray(data?.strokes) ? data.strokes.length : 0;
      cacheIndicatorEl.textContent = fromCache ? 'Offline cached' : 'Cached offline';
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
    } catch (err) {
      statusOverlayEl.hidden = false;
      statusOverlayEl.innerHTML = `
        <div class="grid-error">
          <div class="grid-error-char" lang="zh-CN">${escapeHtml(char)}</div>
          <p>${escapeHtml(err?.message || 'Could not load stroke data.')}</p>
          <p class="muted-small">Connect to the internet once to cache this character for offline use.</p>
        </div>
      `;
      strokeProgressEl.textContent = 'Stroke data unavailable';
      setFeedback('Could not load stroke data for this character.', 'warn');
      continueBtn.className = 'btn btn-primary btn-lg btn-block';
    }
  }

  strokeOrderBtn.addEventListener('click', () => {
    if (!writer || isAnimating) return;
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
    setFeedback('Showing stroke order…', 'neutral');

    writer.animateCharacter({
      onComplete() {
        isAnimating = false;
        strokeOrderBtn.disabled = false;
        if (!wasDone) {
          const preservedHint = currentCharNeededHint;
          const preservedMistakes = currentCharMistakes;
          startQuizOnWriter();
          currentCharNeededHint = preservedHint;
          currentCharMistakes = preservedMistakes;
          updateStrokeCounter();
          setFeedback('Now try writing it yourself.', 'neutral');
        } else {
          setFeedback('Stroke order shown. Tap Practice again to retry or Continue.', 'good');
        }
      },
    });
  });

  practiceAgainBtn.addEventListener('click', () => {
    if (!writer) return;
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

  loadCharacterAt(0);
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
          Your answer (write with Apple Pencil Scribble or type)
        </label>
        <textarea
          id="phrase-answer-input"
          rows="2"
          class="text-input text-area input-lg"
          placeholder="Write or type the meaning"
        ></textarea>
      </div>

      <div id="phrase-reveal-box" class="phrase-reveal-box" hidden>
        <div class="reveal-label">Saved Meaning</div>
        <div class="reveal-meaning">${escapeHtml(clip.meaning || '—')}</div>
        ${
          clip.note
            ? `<div class="reveal-note">Note: ${escapeHtml(clip.note)}</div>`
            : ''
        }
      </div>

      <div id="phrase-reveal-actions" class="phrase-reveal-actions">
        <button type="button" id="btn-reveal" class="btn btn-primary btn-lg btn-block">
          ${icon('eye', 17)}
          <span>Reveal Meaning</span>
        </button>
      </div>

      <div id="phrase-grade-section" class="phrase-grade-section" hidden>
        <div class="field-label">How did you do?</div>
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
          <span>Select a grade to Continue</span>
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
      gradeButtons.forEach((b) =>
        b.classList.toggle('is-selected', b.dataset.grade === selectedGrade)
      );
      continueBtn.disabled = false;
      continueBtn.innerHTML = `<span>Continue Watching</span>${icon('arrow-right', 17)}`;

      const updated = await recordClipQuizResult(clip.id, selectedGrade);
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
