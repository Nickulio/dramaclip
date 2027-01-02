import { icon } from '../icons.js';
import { escapeHtml, formatTime } from '../utils.js';

const pad = (n) => String(n).padStart(2, '0');

function highlight(sentence, word) {
  const at = word ? sentence.indexOf(word) : -1;
  if (at === -1) return escapeHtml(sentence);
  const [before, after] = [sentence.slice(0, at), sentence.slice(at + word.length)];
  return `${escapeHtml(before)}<mark class="word-highlight">${escapeHtml(word)}</mark>${escapeHtml(after)}`;
}

/** Arrows for anything that goes sideways. */
export const renderArrows = (id, what) => `
  <div class="slider-arrow-pair">
    <button type="button" id="${id}-prev-btn" class="icon-btn slider-arrow-btn" aria-label="Previous ${what}">
      ${icon('chevron-left', 17)}
    </button>
    <button type="button" id="${id}-next-btn" class="icon-btn slider-arrow-btn" aria-label="Next ${what}">
      ${icon('chevron-right', 17)}
    </button>
  </div>`;

/**
 * Phrase of the Moment, in an empty section. A phrase is { hanzi, pinyin, meaning, sentence, note, epNum, lineStart },
 * with `showName` where there is more than one show. `onWatch` gets the phrase whose line is to be played.
 */
export function mountSpotlight(section, { phrases, start = 0, onWatch }) {
  let at = Math.min(start, phrases.length - 1);
  let isPinyinShown = false;
  section.innerHTML = `
    <div class="section-header">
      <h2 class="section-title">Phrase of the Moment</h2>
      <div class="slider-controls-group">
        <span id="phrase-spotlight-index" class="slider-index"></span>
        ${renderArrows('phrase', 'phrase')}
      </div>
    </div>
    <article class="spotlight-card">
      <div class="spotlight-word-col">
        <div class="spotlight-meta-row">
          <span id="spotlight-show" class="muted-small"></span>
          <span id="spotlight-ep-badge" class="ep-folio-badge"></span>
          <span id="spotlight-time" class="slider-index"></span>
        </div>
        <div id="spotlight-pinyin" class="spotlight-pinyin" hidden></div>
        <div id="spotlight-hanzi" class="spotlight-hanzi" lang="zh-CN"></div>
        <button type="button" id="spotlight-toggle-pinyin" class="btn btn-ghost btn-sm spotlight-pinyin-btn">
          ${icon('eye', 14)}
          <span></span>
        </button>
      </div>
      <div class="spotlight-detail-col">
        <div id="spotlight-meaning" class="spotlight-meaning"></div>
        <div id="spotlight-sentence" class="spotlight-sentence" lang="zh-CN"></div>
        <div id="spotlight-tip" class="tip-callout" hidden>
          <span class="tip-callout-label">How natives use it</span>
          <span id="spotlight-tip-text"></span>
        </div>
        <div class="spotlight-actions">
          <button type="button" id="spotlight-watch-btn" class="btn btn-primary">
            ${icon('play', 15)}
            <span>Watch this line</span>
          </button>
          <button type="button" id="spotlight-next-inline" class="btn btn-secondary">
            <span>Next phrase</span>
            ${icon('arrow-right', 15)}
          </button>
        </div>
      </div>
    </article>`;
  const find = (selector) => section.querySelector(selector);

  function render() {
    const item = phrases[at];
    find('#phrase-spotlight-index').textContent = `${pad(at + 1)} / ${pad(phrases.length)}`;
    find('#spotlight-ep-badge').textContent = `EP ${pad(item.epNum)}`;
    find('#spotlight-show').textContent = item.showName || '';
    find('#spotlight-time').textContent = formatTime(item.lineStart);
    find('#spotlight-hanzi').textContent = item.hanzi;
    find('#spotlight-pinyin').textContent = item.pinyin;
    find('#spotlight-pinyin').hidden = !isPinyinShown;
    find('#spotlight-toggle-pinyin span').textContent = isPinyinShown ? 'Hide pinyin' : 'Show pinyin';
    find('#spotlight-meaning').textContent = item.meaning;
    find('#spotlight-sentence').innerHTML = highlight(item.sentence, item.hanzi);
    find('#spotlight-tip').hidden = !item.note;
    find('#spotlight-tip-text').textContent = item.note;
  }

  function step(delta) {
    at = (at + delta + phrases.length) % phrases.length;
    isPinyinShown = false;
    render();
  }

  section.addEventListener('click', async (e) => {
    const id = e.target.closest('button')?.id;
    if (id === 'phrase-prev-btn') step(-1);
    if (id === 'phrase-next-btn' || id === 'spotlight-next-inline') step(1);
    if (id === 'spotlight-toggle-pinyin') {
      isPinyinShown = !isPinyinShown;
      render();
    }
    if (id === 'spotlight-watch-btn') {
      const btn = find('#spotlight-watch-btn');
      btn.disabled = true;
      await onWatch(phrases[at]);
      btn.disabled = false;
    }
  });

  section.addEventListener('keydown', (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.isComposing) return;
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    step(e.key === 'ArrowLeft' ? -1 : 1);
  });

  section.hidden = false;
  render();
  return { index: () => at };
}
