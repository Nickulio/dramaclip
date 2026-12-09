import { renderAppHeader } from '../components/appNav.js';
import { openPauseQuizModal } from '../components/pauseQuizModal.js';
import {
  getStudyStats,
  listReviewDeck,
  markWordKnown,
} from '../db.js';
import { icon } from '../icons.js';
import { formatDueLabel, ratingLabel } from '../sm2.js';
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
            <h1 class="preview-title">Spaced Repetition Deck</h1>
            <p id="review-cta-sub" class="muted-small">
              Every word you encounter while watching enters your SM-2 review queue automatically.
            </p>
          </div>
          <div class="review-cta-actions">
            <button type="button" id="start-review-btn" class="btn btn-primary btn-lg" disabled>
              ${icon('play', 17)}
              <span id="start-review-label">Start Review</span>
            </button>
          </div>
        </section>

        <section class="deck-section" aria-label="Review cards">
          <div class="section-header">
            <h2 class="section-title">Deck Words</h2>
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

  function renderUI() {
    statDueEl.textContent = String(stats.dueCount);
    statDeckEl.textContent = String(stats.deckCount);
    statKnownEl.textContent = String(stats.knownCount);
    statStreakEl.textContent = String(stats.streak);

    deckCountEl.textContent =
      cards.length === 1 ? '1 word' : `${cards.length} words`;

    if (cards.length === 0) {
      startReviewBtn.disabled = true;
      startReviewLabel.textContent = 'Start Review';
      reviewCtaSub.textContent =
        'Watch an episode and complete a pause quiz to add words to your SM-2 deck.';
      deckListEl.innerHTML = `
        <div class="empty-state">
          <div class="empty-hanzi" lang="zh-CN">温故知新</div>
          <p class="empty-title">No cards in your review deck yet</p>
          <p class="empty-desc">
            Words you see during episode quizzes appear here automatically, scheduled with SM-2 spaced repetition.
          </p>
        </div>
      `;
      return;
    }

    startReviewBtn.disabled = false;
    if (stats.dueCount > 0) {
      startReviewLabel.textContent = `Start Review (${stats.dueCount} due)`;
      reviewCtaSub.textContent = `Due cards are shown first. Again resets the interval, Hard keeps it short, Good advances SM-2.`;
    } else {
      startReviewLabel.textContent = `Practice Deck (${cards.length})`;
      reviewCtaSub.textContent = 'All caught up for now. You can still review any card early below.';
    }

    const now = Date.now();
    deckListEl.innerHTML = cards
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
        if (card.isChengyu) {
          tags.push('<span class="tag tag-accent">Chengyu</span>');
        } else if (card.hskLevel) {
          tags.push(`<span class="tag">HSK ${card.hskLevel}</span>`);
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
                  <span class="stack-hanzi" lang="zh-CN">${escapeHtml(card.hanzi)}</span>
                </div>
                <div class="preview-meaning-col">
                  <div class="preview-meaning">${escapeHtml(card.meaning || '—')}</div>
                  <div class="preview-tags">${tags.join('')}</div>
                </div>
              </div>

              ${
                card.sentence
                  ? `<div class="preview-sentence" lang="zh-CN">
                      <span>${highlightWord(card.sentence, card.hanzi)}</span>
                    </div>`
                  : ''
              }
            </div>

            <div class="preview-row-actions">
              <button
                type="button"
                class="btn btn-secondary btn-sm"
                data-action="review"
                data-word="${escapeHtml(card.word)}"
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
                title="Mark as known — never quiz again"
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
        progressLabel: queue.length > 1 ? `Card ${idx + 1} of ${queue.length}` : 'Review',
        continueLabel: isLast ? 'Finish Review' : 'Next Card',
        onWatchMoment: (videoId, seconds) => {
          activeModal = null;
          onWatchMoment?.(videoId, seconds);
        },
        onMarkedKnown: async () => {
          // Word already marked known and removed from reviewDeck inside modal
        },
        onContinue: async (shouldAdvance) => {
          activeModal = null;
          if (!shouldAdvance || destroyed) {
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
    const dueCards = cards.filter((c) => (c.dueAt || 0) <= now);
    const queue = dueCards.length > 0 ? dueCards : cards.slice(0, 15);
    runReviewQueue(queue);
  });

  deckListEl.addEventListener('click', async (e) => {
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

    if (action === 'known') {
      await markWordKnown(card.word);
      await refresh();
    }
  });

  refresh();

  return {
    destroy() {
      destroyed = true;
      activeModal?.close?.();
      activeModal = null;
      navCtrl.destroy();
    },
  };
}
