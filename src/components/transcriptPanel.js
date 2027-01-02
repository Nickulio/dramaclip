import { icon } from '../icons.js';
import { matches, plain, searchable } from '../search.js';
import { textBetween } from '../subtitles.js';
import { escapeHtml, formatTime } from '../utils.js';

const CHUNK = 40; // lines that get their pinyin in one go, a few milliseconds
const whenIdle = window.requestIdleCallback ? (run) => window.requestIdleCallback(run, { timeout: 500 }) : (run) => window.setTimeout(run, 30);

/** Everything said in the episode, in an element that stays in the page. Lines play from there, and open their words. */
export function createTranscriptPanel(root, { onPlay, onWords }) {
  let lines = [];
  let activeIndex = -1;
  let isFollowing = true; // until the learner scrolls somewhere else
  let isSearching = false;

  root.innerHTML = `
    <label class="transcript-search">
      ${icon('search', 16)}
      <input type="search" placeholder="Chinese, pinyin or English" aria-label="Search what was said" autocomplete="off" />
    </label>
    <p class="transcript-count muted-small" role="status" hidden></p>
    <div class="transcript-empty" hidden>
      <p></p>
      <button type="button" class="btn btn-secondary btn-sm" data-clear-search>Show every line</button>
    </div>
    <div class="transcript-lines"></div>
    <button type="button" class="btn btn-secondary btn-sm transcript-back" hidden>Back to the current line</button>`;
  const input = root.querySelector('input');
  const countEl = root.querySelector('.transcript-count');
  const emptyEl = root.querySelector('.transcript-empty');
  const listEl = root.querySelector('.transcript-lines');
  const backBtn = root.querySelector('.transcript-back');

  function applySearch() {
    isSearching = Boolean(plain(input.value));
    let found = 0;
    lines.forEach((line, i) => {
      const isHit = !isSearching || matches(line.index, input.value);
      listEl.children[i].hidden = !isHit;
      if (isHit) found += 1;
    });
    countEl.hidden = !isSearching || found === 0;
    countEl.textContent = found === 1 ? '1 line' : `${found} lines`;
    emptyEl.hidden = !isSearching || found > 0;
    emptyEl.firstElementChild.textContent = `Nobody says “${input.value.trim()}” in this episode. Try fewer letters, pinyin without tones, or an English word.`;
    syncBackButton();
  }

  /** Pinyin for a thousand lines takes a moment, so it is worked out bit by bit. */
  function addPinyin(ofLines, from = 0) {
    if (ofLines !== lines || from >= lines.length) return;
    for (const line of lines.slice(from, from + CHUNK)) line.index = searchable({ hanzi: line.text, english: line.english });
    const isLast = from + CHUNK >= lines.length;
    if (isLast && isSearching) applySearch();
    whenIdle(() => addPinyin(ofLines, from + CHUNK));
  }

  const activeRow = () => listEl.children[activeIndex];

  function isActiveInView() {
    const row = activeRow();
    if (!row || row.hidden) return false;
    const box = listEl.getBoundingClientRect();
    const { top, bottom } = row.getBoundingClientRect();
    return bottom > box.top && top < box.bottom;
  }

  function syncBackButton() {
    backBtn.hidden = activeIndex < 0 || (isFollowing && !isSearching);
  }

  /** Where the row is in the list, from 0 at the top to 1 at the bottom. */
  function placeOf(row) {
    const box = listEl.getBoundingClientRect();
    return (row.getBoundingClientRect().top - box.top) / (box.height || 1);
  }

  function showActive() {
    isFollowing = true;
    const bring = () => {
      const row = activeRow();
      if (row && isFollowing) listEl.scrollTop += (placeOf(row) - 0.35) * listEl.clientHeight;
    };
    bring();
    window.requestAnimationFrame(bring); // rows on the way only now got their real height
    syncBackButton();
  }

  function clearSearch() {
    input.value = '';
    applySearch();
    showActive();
  }

  // Scrolling away stops the following, and scrolling back to the line being said starts it again
  listEl.addEventListener(
    'scroll',
    () => {
      if (isSearching || listEl.clientHeight === 0) return;
      isFollowing = isActiveInView();
      syncBackButton();
    },
    { passive: true }
  );
  backBtn.addEventListener('click', clearSearch);
  emptyEl.querySelector('button').addEventListener('click', () => {
    clearSearch();
    input.focus();
  });
  input.addEventListener('input', applySearch);
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !input.value) return;
    e.preventDefault();
    e.stopPropagation(); // the first Escape empties the search, the next one closes the panel
    clearSearch();
  });
  listEl.addEventListener('click', (e) => {
    const row = e.target.closest('[data-line]');
    if (!row) return;
    const line = lines[Number(row.dataset.line)];
    if (e.target.closest('[data-words]')) onWords(line);
    else onPlay(line);
  });

  return {
    setLines(chinese, english) {
      const pool = [...(english || [])];
      lines = chinese.map(({ text, start, dur }) => {
        const end = start + dur;
        while (pool.length > 0 && pool[0].start + pool[0].dur < start - 1) pool.shift();
        const near = pool.slice(0, pool.findIndex((cue) => cue.start > end) >>> 0);
        return { text: text.trim(), start, end, english: textBetween(near, start, end) };
      });
      for (const line of lines) line.index = `${plain(line.text)}|${plain(line.english)}`;
      activeIndex = -1;
      const { scrollTop } = listEl;
      listEl.innerHTML =
        lines.length > 0
          ? lines
              .map(
                (line, i) => `
        <div class="transcript-line" data-line="${i}">
          <button type="button" class="transcript-play">
            <span class="clip-timestamp">${formatTime(line.start)}</span>
            <span class="transcript-text">
              <span lang="zh-CN">${escapeHtml(line.text)}</span>
              ${line.english ? `<span class="transcript-english">${escapeHtml(line.english)}</span>` : ''}
            </span>
          </button>
          <button type="button" class="btn btn-ghost btn-sm" data-words aria-label="Words in ${escapeHtml(line.text)}">Words</button>
        </div>`
              )
              .join('')
          : '<p class="clips-empty">This episode has no subtitles yet.</p>';
      listEl.scrollTop = scrollTop;
      applySearch();
      whenIdle(() => addPinyin(lines));
    },
    /** Marks the line being said and keeps it in view, unless the learner is looking at another part. `isOpening` is for a panel that just came up. */
    follow(time, isOpening = false) {
      let next = -1;
      for (let i = 0; i < lines.length && lines[i].start <= time + 0.05; i++) next = i;
      const hasMoved = next !== activeIndex;
      if (hasMoved) {
        activeRow()?.classList.remove('is-active');
        activeIndex = next;
        activeRow()?.classList.add('is-active');
      }
      const place = activeRow() ? placeOf(activeRow()) : 0;
      // Only when the line gets near an edge, so that the list does not jump at every line
      if (!isSearching && (isOpening || (hasMoved && isFollowing && (place < 0.1 || place > 0.7)))) showActive();
      else if (hasMoved) syncBackButton();
    },
  };
}
