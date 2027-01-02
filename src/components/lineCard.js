import { addDeckCard, deleteDeckCard, getDeckCard } from '../db.js';
import { loadLexicalData } from '../dictionary.js';
import { holdFocus } from '../focus.js';
import { icon } from '../icons.js';
import { bindSayButtons, sayButton, stopSpeaking } from '../speak.js';
import { escapeHtml, formatTime } from '../utils.js';
import { splitLine } from '../words.js';

/**
 * One subtitle line, taken apart: tap a word for its meaning and put it in Review.
 * `line` is { text, start, end, english }, and `phrases` are words to keep in one piece. `onReplay` plays the line once
 * more, and is null when there is no video to play it.
 */
export function openLineCard({ videoId, line, syllable = null, phrases = new Set(), closeLabel = 'Keep watching', onReplay, onClose }) {
  let closed = false;
  let lexicon = null;
  let words = splitLine(line.text);
  let selected = wordOfSyllable(syllable);

  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop line-card-backdrop';
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-modal', 'true');
  backdrop.setAttribute('aria-label', 'Words in this line');
  backdrop.innerHTML = `
    <div class="paper-sheet line-card">
      <div class="quiz-header">
        <div class="quiz-header-left">
          <h2 class="flashcard-kicker">Words in this line</h2>
          <span class="flashcard-time">${formatTime(line.start)}</span>
        </div>
        <button type="button" class="icon-btn" data-close aria-label="${closeLabel}">${icon('x', 17)}</button>
      </div>
      <div class="line-words" lang="zh-CN"></div>
      ${line.english ? `<p class="line-english">${escapeHtml(line.english)}</p>` : ''}
      <div class="line-word" aria-live="polite"></div>
      <div class="line-card-actions">
        ${onReplay ? `<button type="button" class="btn btn-secondary" data-replay>${icon('repeat', 16)}<span>Replay line</span></button>` : ''}
        <button type="button" class="btn btn-primary" data-close><span>${closeLabel}</span>${icon('arrow-right', 16)}</button>
      </div>
    </div>`;
  const wordsEl = backdrop.querySelector('.line-words');
  const wordEl = backdrop.querySelector('.line-word');

  /** Which word the nth syllable of the pinyin belongs to. */
  function wordOfSyllable(nth) {
    let count = 0;
    const at = words.findIndex((word) => {
      count += word.pinyin ? word.pinyin.split(' ').length : 0;
      return nth !== null && word.isWord && count > nth;
    });
    return at >= 0 ? at : words.findIndex((word) => word.isWord);
  }

  function renderWords() {
    wordsEl.innerHTML = words
      .map((word, i) =>
        word.isWord
          ? `<button type="button" class="line-word-btn ${i === selected ? 'is-active' : ''}" data-word="${i}" aria-pressed="${i === selected}">
              <span class="line-word-pinyin">${escapeHtml(word.pinyin)}</span><span>${escapeHtml(word.text)}</span>
            </button>`
          : `<span class="line-gap">${escapeHtml(word.text)}</span>`
      )
      .join('');
  }

  function describe(word) {
    const entry = lexicon?.lookupWord(word.text);
    return {
      hanzi: word.text,
      // The line says how it is read here; the dictionary only lists one way
      pinyin: word.pinyin || entry?.pinyin || '',
      meaning: entry?.meaning || '',
      hskLevel: entry?.hskLevel || null,
      isChengyu: Boolean(entry?.isChengyu),
      sentence: line.text,
      sentenceTranslation: line.english || '',
      videoId,
      timestamp: line.end,
      lineStart: line.start,
      lineEnd: line.end,
    };
  }

  async function renderWord() {
    const at = selected;
    const word = words[at];
    if (!word) return;
    const card = describe(word);
    const saved = await getDeckCard(card.hanzi);
    if (closed || at !== selected) return;
    const meaning = card.meaning || (lexicon ? 'Not in the dictionary. It may be a name.' : 'Looking it up…');
    wordEl.innerHTML = `
      <div class="line-word-head">
        <span class="line-word-hanzi" lang="zh-CN">${escapeHtml(card.hanzi)}</span>
        <span class="line-word-reading">${escapeHtml(card.pinyin)}</span>
        ${sayButton(card.hanzi)}
        ${card.hskLevel ? `<span class="tag">HSK ${escapeHtml(card.hskLevel)}</span>` : ''}
        ${card.isChengyu ? '<span class="tag tag-accent">Chengyu</span>' : ''}
      </div>
      <p class="line-word-meaning">${escapeHtml(meaning)}</p>
      <button type="button" class="btn btn-secondary btn-sm" data-save aria-pressed="${Boolean(saved)}" ${card.meaning ? '' : 'disabled'}>
        ${icon(saved ? 'check' : 'plus', 15)}<span>${saved ? 'In your Review deck' : 'Save to Review'}</span>
      </button>`;
  }

  async function toggleSaved() {
    const card = describe(words[selected]);
    if (await getDeckCard(card.hanzi)) {
      if (!added.has(card.hanzi)) return; // it was there before, with its own history
      await deleteDeckCard(card.hanzi);
      added.delete(card.hanzi);
    } else {
      await addDeckCard(card);
      added.add(card.hanzi);
    }
    renderWord();
  }
  const added = new Set();

  function close(result = {}) {
    if (closed) return;
    closed = true;
    stopSpeaking();
    document.removeEventListener('keydown', onKey, true);
    document.body.classList.remove('modal-open');
    backdrop.remove();
    releaseFocus();
    onClose?.(result);
  }

  function onKey(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      const step = e.key === 'ArrowLeft' ? -1 : 1;
      let next = selected + step;
      while (words[next] && !words[next].isWord) next += step;
      if (words[next]) select(next);
    }
  }

  function select(next) {
    selected = next;
    renderWords();
    renderWord();
  }

  bindSayButtons(backdrop);
  backdrop.addEventListener('click', (e) => {
    const wordBtn = e.target.closest('[data-word]');
    if (e.target === backdrop || e.target.closest('[data-close]')) close();
    else if (wordBtn) select(Number(wordBtn.dataset.word));
    else if (e.target.closest('[data-save]')) toggleSaved();
    else if (e.target.closest('[data-replay]')) {
      close({ isReplay: true });
      onReplay();
    }
  });
  document.addEventListener('keydown', onKey, true);
  document.body.classList.add('modal-open');
  document.body.appendChild(backdrop);
  const releaseFocus = holdFocus(backdrop);

  renderWords();
  renderWord();
  loadLexicalData()
    .then((loaded) => {
      if (closed) return;
      lexicon = loaded;
      words = splitLine(
        line.text,
        (text) => Boolean(loaded.lookupWord(text)),
        (text) => phrases.has(text) || Boolean(loaded.hsk[text] && loaded.lookupWord(text))
      );
      selected = wordOfSyllable(syllable);
      renderWords();
      renderWord();
    })
    .catch(() => {
      if (!closed) wordEl.textContent = 'The dictionary could not be loaded. Check your connection.';
    });
  return { close };
}
