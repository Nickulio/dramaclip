import { icon } from '../icons.js';
import { textBetween } from '../subtitles.js';
import { escapeHtml, formatTime } from '../utils.js';

const plain = (text) => text.toLowerCase().replace(/[\s，。！？、,.!?'"]+/g, '');

/** Everything said in the episode, in an element that stays in the page. Lines play from there, and open their words. */
export function createTranscriptPanel(root, { onPlay, onWords }) {
  let lines = [];
  let activeIndex = -1;

  root.innerHTML = `
    <label class="transcript-search">
      ${icon('search', 16)}
      <input type="search" placeholder="Search in Chinese or English" aria-label="Search what was said" autocomplete="off" />
    </label>
    <p class="transcript-count muted-small" role="status" hidden></p>
    <div class="transcript-lines"></div>`;
  const input = root.querySelector('input');
  const countEl = root.querySelector('.transcript-count');
  const listEl = root.querySelector('.transcript-lines');

  function applySearch() {
    const wanted = plain(input.value);
    let found = 0;
    [...listEl.children].forEach((row, i) => {
      row.hidden = Boolean(wanted) && !lines[i].search.includes(wanted);
      if (!row.hidden) found += 1;
    });
    countEl.hidden = !wanted;
    countEl.textContent = found === 1 ? '1 line' : `${found} lines`;
  }

  input.addEventListener('input', applySearch);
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
      for (const line of lines) line.search = plain(line.text + line.english);
      activeIndex = -1;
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
      applySearch();
    },
    /** Marks the line being said. `isJumping` also brings it into view. */
    follow(time, isJumping = false) {
      let next = -1;
      for (let i = 0; i < lines.length && lines[i].start <= time + 0.05; i++) next = i;
      if (next !== activeIndex) {
        listEl.children[activeIndex]?.classList.remove('is-active');
        listEl.children[next]?.classList.add('is-active');
        activeIndex = next;
      }
      if (isJumping) listEl.children[next]?.scrollIntoView?.({ block: 'center' });
    },
  };
}
