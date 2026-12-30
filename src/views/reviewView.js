import { renderAppHeader } from '../components/appNav.js';
import { openPauseQuizModal } from '../components/pauseQuizModal.js';
import {
  getStudyStats,
  listReviewDeck,
  markWordKnown,
  setPhraseStar,
} from '../db.js';
import { icon } from '../icons.js';
import { formatDueLabel, ratingLabel } from '../sm2.js';
import { bindSayButtons, sayButton, stopSpeaking } from '../speak.js';
import { escapeHtml } from '../utils.js';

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
            <button type="button" id="start-review-btn" class="btn btn-primary btn-lg" disabled>
              ${icon('play', 17)}
              <span id="start-review-label">Start Review</span>
            </button>
          </div>
        </section>

        <section id="starred-section" class="deck-section starred-section" aria-label="Starred phrases" hidden>
          <div class="section-header">
            <h2 class="section-title">Starred</h2>
            <button type="button" id="practice-starred-btn" class="btn btn-secondary btn-sm">
              ${icon('play', 14)}
              <span id="practice-starred-label">Practice starred</span>
            </button>
          </div>
          <div id="starred-list" class="deck-list"></div>
        </section>

        <section id="deck-section" class="deck-section" aria-label="Review cards">
          <div class="section-header">
            <h2 class="section-title">Saved Phrases</h2>
            <span id="deck-summary-count" class="muted-count"></span>
          </div>
          <div id="deck-list" class="deck-list"></div>
        </section>
      </main>
    </div>
  `;

  const navCtrl = header.bind(container);

  const statDueEl = container.querySelector('#stat-due');
  const statDeckEl = container.querySelector('#stat-deck');
  const statKnownEl = container.querySelector('#stat-known');
  const statStreakEl = container.querySelector('#stat-streak');
  const startReviewBtn = container.querySelector('#start-review-btn');
  const startReviewLabel = container.querySelector('#start-review-label');
  const reviewCtaSub = container.querySelector('#review-cta-sub');
  const deckCountEl = container.querySelector('#deck-summary-count');
  const deckListEl = container.querySelector('#deck-list');
  const deckSectionEl = container.querySelector('#deck-section');
  const starredSectionEl = container.querySelector('#starred-section');
  const starredListEl = container.querySelector('#starred-list');
  const practiceStarredBtn = container.querySelector('#practice-starred-btn');
  const practiceStarredLabel = container.querySelector('#practice-starred-label');
  let starredCards = [];

  function renderUI() {
    statDueEl.textContent = String(stats.dueCount);
    statDeckEl.textContent = String(stats.deckCount);
    statKnownEl.textContent = String(stats.knownCount);
    statStreakEl.textContent = String(stats.streak);

    starredCards = cards.filter((c) => c.starredAt).sort((a, b) => b.starredAt - a.starredAt);
    const otherCards = cards.filter((c) => !c.starredAt);
    starredSectionEl.hidden = starredCards.length === 0;
    practiceStarredLabel.textContent = `Practice starred (${starredCards.length})`;
    deckSectionEl.hidden = otherCards.length === 0 && starredCards.length > 0;
    deckCountEl.textContent =
      otherCards.length === 1 ? '1 phrase' : `${otherCards.length} phrases`;

    if (cards.length === 0) {
      startReviewBtn.disabled = true;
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
    if (stats.dueCount > 0) {
      startReviewLabel.textContent = `Review now (${stats.dueCount} due)`;
      reviewCtaSub.textContent =
        'Due phrases come first. Missed ones return soon; familiar ones wait a little longer.';
    } else {
      startReviewLabel.textContent = `Practice deck (${Math.min(PRACTICE_SIZE, cards.length)})`;
      reviewCtaSub.textContent =
        "You're all caught up for now. Take a breather, or practice any phrase early below.";
    }

    starredListEl.innerHTML = renderRows(starredCards);
    deckListEl.innerHTML = renderRows(otherCards);
  }

  function renderRows(list) {
    const now = Date.now();
    return list
      .map((card) => {
        const isDue = (card.dueAt || 0) <= now;
        const dueText = formatDueLabel(card.dueAt, now);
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
    const [deckCards, studyStats] = await Promise.all([
      listReviewDeck(),
      getStudyStats(),
    ]);
    if (destroyed) return;
    cards = deckCards;
    stats = studyStats;
    renderUI();
    navCtrl.refreshDue();
  }

  function runReviewQueue(queue) {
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
        progressLabel: queue.length > 1 ? `Phrase ${idx + 1} of ${queue.length}` : 'Quick review',
        continueLabel: isLast ? 'Finish Review' : 'Next Card',
        onWatchMoment: (videoId, seconds) => {
          activeModal = null;
          onWatchMoment?.(videoId, seconds);
        },
        onMarkedKnown: async () => {
          // Word already marked known and removed from reviewDeck inside modal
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

  startReviewBtn.addEventListener('click', () => {
    const now = Date.now();
    const starredFirst = [...starredCards, ...cards.filter((c) => !c.starredAt)];
    const dueCards = starredFirst.filter((c) => (c.dueAt || 0) <= now);
    const queue = dueCards.length > 0 ? dueCards : starredFirst.slice(0, PRACTICE_SIZE);
    runReviewQueue(queue);
  });

  practiceStarredBtn.addEventListener('click', () => runReviewQueue(starredCards));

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
    }
  };
  [starredListEl, deckListEl].forEach((list) => {
    bindSayButtons(list);
    list.addEventListener('click', handleRowClick);
  });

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
