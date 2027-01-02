import { COLOPHON } from '../components/episodeCard.js';
import { renderAppHeader } from '../components/appNav.js';
import { openPauseQuizModal } from '../components/pauseQuizModal.js';
import {
  getStudyStats,
  listReviewDeck,
  markWordKnown,
  restoreDeckCard,
  setPhraseStar,
  unmarkWordKnown,
} from '../db.js';
import { showToast } from '../components/toast.js';
import { describeDue } from '../deck.js';
import { toAnki, toCsv } from '../exportDeck.js';
import { icon } from '../icons.js';
import { episodeTag, findEpisode, listSeries } from '../series.js';
import { matches, searchable } from '../search.js';
import { ratingLabel } from '../sm2.js';
import { bindSayButtons, sayButton, stopSpeaking } from '../speak.js';
import { escapeHtml, formatTime } from '../utils.js';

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

const pluralPhrases = (count) => (count === 1 ? '1 phrase' : `${count} phrases`);

export function renderReviewView(container, { onNavigate, onWatchMoment }) {
  const PRACTICE_SIZE = 15;
  let cards = [];
  let stats = { knownCount: 0, deckCount: 0, dueCount: 0, streak: 0 };
  let activeModal = null;
  let destroyed = false;

  const header = renderAppHeader('review', { onNavigate });

  container.innerHTML = `
    <div class="page-shell">
      ${header.html}

      <main class="home-main">
        <section class="stats-strip" aria-label="Review overview">
          <div class="stat-cell">
            <span class="stat-label">Due now</span>
            <span id="stat-due" class="stat-value stat-value-accent">0</span>
          </div>
          <div class="stat-cell">
            <span class="stat-label">In deck</span>
            <span id="stat-deck" class="stat-value">0</span>
          </div>
          <div class="stat-cell">
            <span class="stat-label">Words known</span>
            <span id="stat-known" class="stat-value">0</span>
          </div>
          <div class="stat-cell">
            <span class="stat-label">Day streak</span>
            <span id="stat-streak" class="stat-value">0</span>
          </div>
        </section>

        <section class="review-cta-bar">
          <div>
            <h1 class="preview-title">Your Review Deck</h1>
            <p id="review-cta-sub" class="muted-small">
              Every phrase you pause on shows up here right before you'd forget it. Short, calm sessions.
            </p>
          </div>
          <div class="review-cta-actions">
            <button type="button" id="by-ear-btn" class="btn btn-secondary btn-lg" title="Hear each phrase before you see it" disabled>
              ${icon('headphones', 17)}
              <span>By ear</span>
            </button>
            <button type="button" id="start-review-btn" class="btn btn-primary btn-lg" disabled>
              ${icon('play', 17)}
              <span id="start-review-label">Start Review</span>
            </button>
          </div>
        </section>

        <section id="deck-section" class="deck-section" aria-label="Review cards">
          <div class="section-header">
            <h2 class="section-title">Saved Phrases</h2>
            <span id="deck-summary-count" class="muted-count"></span>
            <button type="button" id="practice-shown-btn" class="btn btn-secondary btn-sm" hidden>${icon('play', 14)}<span></span></button>
          </div>
          <div id="deck-tools" class="deck-tools" hidden>
            <label class="transcript-search">
              ${icon('search', 16)}
              <input type="search" id="deck-search" placeholder="Search Chinese, pinyin or English" aria-label="Search your phrases" autocomplete="off" />
            </label>
            <div class="deck-filters">
              <div class="filter-tabs" role="tablist" aria-label="Which phrases"></div>
              <select id="deck-show" class="text-input deck-select" aria-label="Show"></select>
              <select id="deck-episode" class="text-input deck-select" aria-label="Episode" hidden></select>
              <select id="deck-level" class="text-input deck-select" aria-label="HSK level"></select>
            </div>
            <div class="deck-export">
              <span class="muted-small">Take them with you:</span>
              <button type="button" class="btn btn-ghost btn-sm" data-export="anki">${icon('download', 14)}<span>Anki</span></button>
              <button type="button" class="btn btn-ghost btn-sm" data-export="csv">${icon('download', 14)}<span>Spreadsheet (CSV)</span></button>
            </div>
          </div>
          <div id="deck-list" class="deck-list"></div>
        </section>
        ${COLOPHON}
      </main>
    </div>
  `;

  const navCtrl = header.bind(container);

  const statDueEl = container.querySelector('#stat-due');
  const statDeckEl = container.querySelector('#stat-deck');
  const statKnownEl = container.querySelector('#stat-known');
  const statStreakEl = container.querySelector('#stat-streak');
  const startReviewBtn = container.querySelector('#start-review-btn');
  const byEarBtn = container.querySelector('#by-ear-btn');
  const startReviewLabel = container.querySelector('#start-review-label');
  const reviewCtaSub = container.querySelector('#review-cta-sub');
  const deckCountEl = container.querySelector('#deck-summary-count');
  const deckListEl = container.querySelector('#deck-list');
  const toolsEl = container.querySelector('#deck-tools');
  const searchEl = container.querySelector('#deck-search');
  const showEl = container.querySelector('#deck-show');
  const episodeEl = container.querySelector('#deck-episode');
  const levelEl = container.querySelector('#deck-level');
  const practiceBtn = container.querySelector('#practice-shown-btn');
  let filter = 'all';
  let placeOf = () => null; // { series, episode } that a card is from
  const showOf = (card) => placeOf(card)?.series || null;
  let searchIndex = new Map();

  const KINDS = {
    all: { label: 'All', has: () => true },
    due: { label: 'Due', has: (c) => (c.dueAt || 0) <= Date.now() },
    starred: { label: 'Starred', has: (c) => c.starredAt },
    hard: { label: 'Difficult', has: (c) => c.lastRating === 'again' || (c.easeFactor || 2.5) < 2.3 },
    recent: { label: 'New this week', has: (c) => Date.now() - (c.createdAt || 0) < 7 * 24 * 60 * 60 * 1000 },
  };
  toolsEl.querySelector('.filter-tabs').innerHTML = Object.entries(KINDS)
    .map(([id, { label }]) => `<button type="button" class="filter-tab" role="tab" data-kind="${id}">${label}</button>`)
    .join('');

  const isFiltered = () => filter !== 'all' || Boolean(searchEl.value.trim() || showEl.value || levelEl.value);

  function shownCards() {
    return cards
      .filter(KINDS[filter].has)
      .filter((c) => !showEl.value || showOf(c)?.id === showEl.value)
      .filter((c) => !levelEl.value || String(c.hskLevel || 'none') === levelEl.value)
      .filter((c) => !episodeEl.value || placeOf(c)?.episode.videoId === episodeEl.value)
      .filter((c) => matches(searchIndex.get(c.word), searchEl.value))
      .sort((x, y) => (y.starredAt || 0) - (x.starredAt || 0)); // starred ones on top, the rest as they were
  }

  function fillSelect(select, options) {
    const before = select.value;
    select.innerHTML = options.map(([value, label]) => `<option value="${escapeHtml(value)}">${escapeHtml(label)}</option>`).join('');
    select.value = options.some(([value]) => value === before) ? before : '';
    select.hidden = options.length < 3; // nothing to choose between
  }

  function renderUI() {
    statDueEl.textContent = String(stats.dueCount);
    statDeckEl.textContent = String(stats.deckCount);
    statKnownEl.textContent = String(stats.knownCount);
    statStreakEl.textContent = String(stats.streak);

    toolsEl.hidden = cards.length === 0;
    const shows = new Map(cards.map(showOf).filter(Boolean).map((show) => [show.id, show.name]));
    fillSelect(showEl, [['', 'Every show'], ...shows]);
    const inShow = showEl.value ? cards.map(placeOf).filter((place) => place?.series.id === showEl.value) : [];
    const episodes = new Map(inShow.map(({ episode }) => [episode.videoId, episode]));
    const inOrder = [...episodes.values()].sort((x, y) => x.num - y.num);
    fillSelect(episodeEl, [['', 'Every episode'], ...inOrder.map((episode) => [episode.videoId, episodeTag(episode)])]);
    const levels = [...new Set(cards.map((c) => String(c.hskLevel || 'none')))].sort();
    fillSelect(levelEl, [['', 'Every level'], ...levels.map((level) => [level, level === 'none' ? 'No HSK level' : `HSK ${level}`])]);
    toolsEl.querySelectorAll('[data-kind]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.kind === filter);
      btn.setAttribute('aria-selected', String(btn.dataset.kind === filter));
    });
    const shown = shownCards();
    deckCountEl.textContent = isFiltered() ? `${shown.length} of ${pluralPhrases(cards.length)}` : pluralPhrases(cards.length);
    practiceBtn.hidden = !isFiltered() || shown.length === 0;
    practiceBtn.querySelector('span').textContent = `Practice these (${shown.length})`;

    if (cards.length === 0) {
      startReviewBtn.disabled = true;
      byEarBtn.disabled = true;
      startReviewLabel.textContent = 'Start Review';
      reviewCtaSub.textContent =
        "Every phrase you pause on shows up here right before you'd forget it. Short, calm sessions.";
      deckListEl.innerHTML = `
        <div class="empty-state">
          <div class="empty-hanzi" lang="zh-CN">温故知新</div>
          <p class="empty-title">Nothing waiting for review yet</p>
          <p class="empty-desc">
            Phrases arrive naturally as you watch and answer pause quizzes. Each one comes back here right before it fades from memory.
          </p>
        </div>
      `;
      return;
    }

    startReviewBtn.disabled = false;
    byEarBtn.disabled = false;
    if (stats.dueCount > 0) {
      startReviewLabel.textContent = `Review now (${stats.dueCount} due)`;
      reviewCtaSub.textContent =
        'Due phrases come first. Missed ones return soon; familiar ones wait a little longer.';
    } else {
      startReviewLabel.textContent = `Practice deck (${Math.min(PRACTICE_SIZE, cards.length)})`;
      reviewCtaSub.textContent =
        "You're all caught up for now. Take a breather, or practice any phrase early below.";
    }

    deckListEl.innerHTML = shown.length > 0 ? renderRows(shown) : nothingFoundHtml();
  }

  function nothingFoundHtml() {
    const wanted = searchEl.value.trim();
    const hasFilters = filter !== 'all' || Boolean(showEl.value || levelEl.value);
    return `
      <div class="clips-empty deck-nothing">
        <p>${wanted ? `Nothing found for "${escapeHtml(wanted)}"${hasFilters ? ' with these filters' : ''}.` : 'No phrases fit these filters.'}</p>
        ${wanted ? '<p class="muted-small">You can search by Chinese characters, by pinyin with or without tones (yong lai), or by English.</p>' : ''}
        <button type="button" class="btn btn-secondary btn-sm" data-clear-filters>${icon('x', 14)}<span>${hasFilters ? 'Clear the filters' : 'Clear the search'}</span></button>
      </div>`;
  }

  function clearFilters() {
    filter = 'all';
    for (const el of [searchEl, showEl, episodeEl, levelEl]) el.value = '';
    renderUI();
    searchEl.focus();
  }

  /** "First met in Love Story in the 1970s, EP03, at 12:40". Cards from before only know the last place. */
  function describePlace(card) {
    const { videoId, time } = card.firstMet || { videoId: card.videoId, time: card.lineStart ?? card.timestamp };
    const place = placeOf({ videoId });
    if (!videoId) return '';
    const where = place ? `${place.series.name}, ${episodeTag(place.episode)},` : 'a video you added,';
    return `${card.firstMet ? 'First met' : 'Met'} in ${where} at ${formatTime(time)}`;
  }

  function renderRows(list) {
    const now = Date.now();
    return list
      .map((card) => {
        const isDue = (card.dueAt || 0) <= now;
        const dueText = describeDue(card.dueAt, now);
        const place = describePlace(card);
        const tags = [];
        tags.push(
          `<span class="tag ${isDue ? 'tag-accent' : ''}">${escapeHtml(dueText)}</span>`
        );
        if (card.lastRating) {
          tags.push(`<span class="tag">Last: ${escapeHtml(ratingLabel(card.lastRating))}</span>`);
        }
        if (card.isConversational) {
          tags.push('<span class="tag">Spoken</span>');
        }
        if (card.isChengyu) {
          tags.push('<span class="tag tag-accent">Chengyu</span>');
        } else if (card.hskLevel) {
          tags.push(`<span class="tag">HSK ${escapeHtml(card.hskLevel)}</span>`);
        }

        return `
          <article class="preview-row deck-row" data-word="${escapeHtml(card.word)}">
            <div class="preview-row-main">
              <div class="preview-word-header">
                <div class="hanzi-stack">
                  ${
                    card.pinyin
                      ? `<span class="stack-pinyin">${escapeHtml(card.pinyin)}</span>`
                      : ''
                  }
                  <span class="word-with-say">
                    <span class="stack-hanzi" lang="zh-CN">${escapeHtml(card.hanzi)}</span>
                    ${sayButton(card.hanzi)}
                  </span>
                </div>
                <div class="preview-meaning-col">
                  <div class="preview-meaning">${escapeHtml(card.meaning || '')}</div>
                  <div class="preview-tags">${tags.join('')}</div>
                </div>
              </div>

              ${
                card.sentence
                  ? `<div class="preview-sentence" lang="zh-CN">
                      <span>${highlightWord(card.sentence, card.hanzi)}${sayButton(card.sentence)}</span>
                    </div>`
                  : ''
              }

              ${place ? `<p class="muted-small deck-place">${escapeHtml(place)}</p>` : ''}

              ${
                card.note
                  ? `<div class="tip-callout"><span class="tip-callout-label">How natives use it</span>${escapeHtml(card.note)}</div>`
                  : ''
              }
            </div>

            <div class="preview-row-actions">
              <button
                type="button"
                class="icon-btn star-btn"
                data-action="star"
                data-word="${escapeHtml(card.word)}"
                aria-pressed="${Boolean(card.starredAt)}"
                aria-label="Star ${escapeHtml(card.hanzi)}"
                title="${card.starredAt ? 'Remove star' : 'Star: keep at the top'}"
              >
                ${icon('star', 16)}
              </button>
              <button
                type="button"
                class="btn btn-secondary btn-sm"
                data-action="review"
                data-word="${escapeHtml(card.word)}"
                title="Review this phrase now"
                aria-label="Review ${escapeHtml(card.hanzi)}"
              >
                <span>Review</span>
              </button>
              ${
                card.videoId
                  ? `<button
                      type="button"
                      class="btn btn-ghost btn-sm"
                      data-action="watch"
                      data-word="${escapeHtml(card.word)}"
                      title="Watch this moment in the episode"
                      aria-label="Watch ${escapeHtml(card.hanzi)} in the episode"
                    >
                      ${icon('play', 14)}
                      <span>Watch</span>
                    </button>`
                  : ''
              }
              <button
                type="button"
                class="btn btn-ghost btn-sm"
                data-action="known"
                data-word="${escapeHtml(card.word)}"
                title="Mark as known, skip in future episodes"
                aria-label="Mark ${escapeHtml(card.hanzi)} as known"
              >
                ${icon('check', 14)}
                <span>I know this</span>
              </button>
            </div>
          </article>
        `;
      })
      .join('');
  }

  async function refresh() {
    const [deckCards, studyStats, series] = await Promise.all([listReviewDeck(), getStudyStats(), listSeries()]);
    if (destroyed) return;
    placeOf = (card) => findEpisode(series, card.videoId);
    cards = deckCards;
    searchIndex = new Map(
      cards.map((c) => [
        c.word,
        [
          searchable({ hanzi: c.hanzi, pinyin: c.pinyin, english: c.meaning }),
          searchable({ hanzi: c.sentence, pinyin: '-', english: c.sentenceTranslation }),
        ].join('|'),
      ])
    );
    stats = studyStats;
    renderUI();
    navCtrl.refreshDue();
  }

  function runReviewQueue(queue, { isByEar = false } = {}) {
    if (!queue || queue.length === 0) return;
    let idx = 0;

    function openCurrent() {
      if (destroyed || idx >= queue.length) {
        activeModal = null;
        refresh();
        return;
      }

      const card = queue[idx];
      const isLast = idx === queue.length - 1;

      activeModal = openPauseQuizModal({
        clip: {
          ...card,
          id: card.clipId || null,
        },
        isByEar,
        progressLabel: queue.length > 1 ? `Phrase ${idx + 1} of ${queue.length}` : 'Quick review',
        continueLabel: isLast ? 'Finish Review' : 'Next Card',
        onWatchMoment: (videoId, seconds) => {
          activeModal = null;
          onWatchMoment?.(videoId, seconds);
        },
        onKnownUndone: () => {
          if (!destroyed) refresh();
        },
        onTakenBack: () => {
          if (!destroyed) refresh();
        },
        onContinue: async (shouldAdvance, { dismissed = false } = {}) => {
          activeModal = null;
          if (!shouldAdvance || dismissed || destroyed) {
            await refresh();
            return;
          }
          idx += 1;
          openCurrent();
        },
      });
    }

    openCurrent();
  }

  function nextQueue() {
    const now = Date.now();
    const starredFirst = [...cards].sort((x, y) => (y.starredAt || 0) - (x.starredAt || 0));
    const dueCards = starredFirst.filter((c) => (c.dueAt || 0) <= now);
    return dueCards.length > 0 ? dueCards : starredFirst.slice(0, PRACTICE_SIZE);
  }
  startReviewBtn.addEventListener('click', () => runReviewQueue(nextQueue()));
  byEarBtn.addEventListener('click', () => runReviewQueue(nextQueue(), { isByEar: true }));
  practiceBtn.addEventListener('click', () => runReviewQueue(shownCards()));

  toolsEl.addEventListener('input', renderUI);
  toolsEl.addEventListener('click', (e) => {
    const kindBtn = e.target.closest('[data-kind]');
    const exportBtn = e.target.closest('[data-export]');
    if (kindBtn) {
      filter = kindBtn.dataset.kind;
      renderUI();
    } else if (exportBtn) {
      const isAnki = exportBtn.dataset.export === 'anki';
      const shown = shownCards();
      saveFile(isAnki ? 'dramaclip-anki.txt' : 'dramaclip-phrases.csv', isAnki ? toAnki(shown) : toCsv(shown), isAnki ? 'text/plain' : 'text/csv');
      showToast(
        isAnki
          ? `Saved ${pluralPhrases(shown.length)}. In Anki, choose File > Import and pick the file.`
          : `Saved ${pluralPhrases(shown.length)}.`
      );
    }
  });

  function saveFile(name, text, type) {
    const url = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
    const link = Object.assign(document.createElement('a'), { href: url, download: name });
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  const handleRowClick = async (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;
    const word = btn.dataset.word;
    const card = cards.find((c) => c.word === word);
    if (!card) return;

    if (action === 'review') {
      runReviewQueue([card]);
      return;
    }

    if (action === 'watch' && card.videoId) {
      const targetTime =
        card.lineStart != null ? card.lineStart : Math.max(0, (card.timestamp || 0) - 3);
      onWatchMoment?.(card.videoId, targetTime);
      return;
    }

    if (action === 'star') {
      await setPhraseStar(card, !card.starredAt);
      await refresh();
      return;
    }

    if (action === 'known') {
      await markWordKnown(card.word);
      await refresh();
      const { starredAt, ...saved } = card;
      showToast(`${card.word} won't come up again.`, {
        onAction: async () => {
          await unmarkWordKnown(card.word);
          await restoreDeckCard(card.word, saved);
          if (!destroyed) refresh();
        },
      });
    }
  };
  bindSayButtons(deckListEl);
  deckListEl.addEventListener('click', (e) => {
    if (e.target.closest('[data-clear-filters]')) clearFilters();
  });
  deckListEl.addEventListener('click', handleRowClick);

  refresh();

  return {
    destroy() {
      destroyed = true;
      stopSpeaking();
      activeModal?.close?.();
      activeModal = null;
      navCtrl.destroy();
    },
  };
}
