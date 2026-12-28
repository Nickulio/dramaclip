import { renderAppHeader } from '../components/appNav.js';
import {
  deleteVideo,
  listVideosWithClipCounts,
  saveVideo,
} from '../db.js';
import { icon } from '../icons.js';
import { STARTER_SERIES } from '../starter.js';
import {
  addAllStarterEpisodes,
  ensureStarterSeriesSeeded,
  fetchPreAnalyzedStarter,
} from '../starterSeed.js';
import { escapeHtml, formatTime } from '../utils.js';

export function renderHomeView(container, { onNavigate, onOpenVideo, onAnalyzeVideo }) {
  let videos = [];
  let episodesOpen = false;
  let preAnalyzedIds = new Set();
  let destroyed = false;

  const header = renderAppHeader('home', { onNavigate });
  const firstEpisode = STARTER_SERIES.episodes[0];
  const starterById = new Map(STARTER_SERIES.episodes.map((ep) => [ep.id, ep]));
  let seedPromise = null;

  container.innerHTML = `
    <div class="home-shell">
      ${header.html}

      <main class="home-main">
        <section class="starter-section starter-section-top" aria-label="Starter recommendation">
          <div class="section-header">
            <h2 class="section-title">Starter Recommendation</h2>
            <span class="muted-count">${STARTER_SERIES.episodes.length} public episodes · ${STARTER_SERIES.totalEpisodes} total</span>
          </div>

          <article class="starter-card">
            <button
              type="button"
              class="starter-thumb-btn"
              data-starter-ep="${escapeHtml(firstEpisode.id)}"
              aria-label="Start ${escapeHtml(STARTER_SERIES.englishTitle)} Episode 1"
            >
              <img
                class="starter-thumb"
                src="https://img.youtube.com/vi/${escapeHtml(firstEpisode.id)}/maxresdefault.jpg"
                onerror="this.onerror=null;this.src='https://img.youtube.com/vi/${escapeHtml(firstEpisode.id)}/hqdefault.jpg';"
                alt="${escapeHtml(STARTER_SERIES.englishTitle)}"
                loading="lazy"
              />
            </button>

            <div class="starter-body">
              <div class="starter-kicker-row">
                <span class="tag tag-accent">Recommended starter</span>
                <span class="muted-small">${escapeHtml(STARTER_SERIES.cast)}</span>
              </div>
              <h3 class="starter-hanzi" lang="zh-CN">${escapeHtml(STARTER_SERIES.hanziTitle)}</h3>
              <p class="starter-english">${escapeHtml(STARTER_SERIES.englishTitle)}</p>
              <p class="starter-note">${escapeHtml(STARTER_SERIES.recommendation)}</p>

              <div class="starter-actions">
                <button
                  type="button"
                  id="starter-play-ep1"
                  class="btn btn-primary"
                  data-starter-ep="${escapeHtml(firstEpisode.id)}"
                >
                  ${icon('play', 16)}
                  <span id="starter-ep1-label">Try Episode 1</span>
                </button>

                <button
                  type="button"
                  id="starter-toggle-eps"
                  class="btn btn-secondary"
                  aria-expanded="false"
                  aria-controls="starter-episode-list"
                >
                  <span>Episodes 1–${STARTER_SERIES.episodes.length}</span>
                  ${icon('chevron-down', 16)}
                </button>

                <button
                  type="button"
                  id="starter-add-all"
                  class="btn btn-ghost"
                  hidden
                >
                  ${icon('plus', 15)}
                  <span>Add all ${STARTER_SERIES.episodes.length}</span>
                </button>

                <a
                  class="btn btn-ghost"
                  href="${escapeHtml(STARTER_SERIES.playlistUrl)}"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <span>Full playlist</span>
                  ${icon('external-link', 15)}
                </a>
              </div>
            </div>
          </article>

          <div id="starter-episode-list" class="starter-episode-list" hidden>
            ${STARTER_SERIES.episodes
              .map((ep) => {
                const epLabel = `EP${String(ep.num).padStart(2, '0')}`;
                return `
                  <div class="starter-ep-row" data-ep-id="${escapeHtml(ep.id)}">
                    <span class="starter-ep-num">${epLabel}</span>
                    <div class="starter-ep-info">
                      <span class="starter-ep-title" lang="zh-CN">${escapeHtml(ep.subtitle)}</span>
                      <span class="starter-ep-meta" data-ep-meta="${escapeHtml(ep.id)}">${ep.duration ? escapeHtml(ep.duration) : 'Full episode'}</span>
                    </div>
                    <button
                      type="button"
                      class="btn btn-secondary btn-sm starter-ep-btn"
                      data-starter-ep="${escapeHtml(ep.id)}"
                    >
                      ${icon('plus', 14)}
                      <span>Add</span>
                    </button>
                  </div>
                `;
              })
              .join('')}
            <div class="starter-ep-footer">
              <span class="muted-small">Episodes 16–${STARTER_SERIES.totalEpisodes} aren't listed on YouTube's public feed yet, so I can't pull them in automatically. Whenever you're ready for the next one, just copy its link from the playlist and tap <strong>Add new series</strong> beside Library.</span>
              <a
                class="starter-playlist-link"
                href="${escapeHtml(STARTER_SERIES.playlistUrl)}"
                target="_blank"
                rel="noopener noreferrer"
              >
                <span>Open playlist on YouTube</span>
                ${icon('external-link', 14)}
              </a>
            </div>
          </div>
        </section>

        <section class="library-section" aria-label="Saved videos">
          <div class="section-header">
            <h2 class="section-title">Library</h2>
            <span id="library-count" class="muted-count"></span>
          </div>
          <div id="video-grid" class="video-grid"></div>
        </section>
      </main>
    </div>
  `;

  const navCtrl = header.bind(container);

  const gridEl = container.querySelector('#video-grid');
  const countEl = container.querySelector('#library-count');
  const starterSection = container.querySelector('.starter-section');
  const starterEp1Label = container.querySelector('#starter-ep1-label');
  const addAllBtn = container.querySelector('#starter-add-all');
  const toggleEpsBtn = container.querySelector('#starter-toggle-eps');
  const episodeListEl = container.querySelector('#starter-episode-list');

  function updateStarterStates() {
    const savedIds = new Set(videos.map((v) => v.id));
    if (starterEp1Label) {
      starterEp1Label.textContent = savedIds.has(firstEpisode.id)
        ? 'Open Episode 1'
        : 'Try Episode 1';
    }
    const missingCount = STARTER_SERIES.episodes.filter((ep) => !savedIds.has(ep.id)).length;
    if (addAllBtn) {
      addAllBtn.hidden = missingCount === 0;
      const span = addAllBtn.querySelector('span');
      if (span) span.textContent = `Add missing (${missingCount})`;
    }
    episodeListEl.querySelectorAll('.starter-ep-row').forEach((row) => {
      const id = row.dataset.epId;
      const btn = row.querySelector('.starter-ep-btn');
      const meta = row.querySelector('[data-ep-meta]');
      const ep = STARTER_SERIES.episodes.find((e) => e.id === id);
      if (meta && ep) {
        const base = ep.duration || 'Full episode';
        meta.textContent = preAnalyzedIds.has(id) ? `${base} · Phrases ready` : base;
      }
      if (!btn) return;
      if (savedIds.has(id)) {
        btn.innerHTML = `${icon('play', 14)}<span>Open</span>`;
      } else {
        btn.innerHTML = `${icon('plus', 14)}<span>Add</span>`;
      }
    });
  }

  function sortLibraryVideos(list) {
    const starterOrder = new Map(STARTER_SERIES.episodes.map((ep, idx) => [ep.id, idx]));
    return [...list].sort((a, b) => {
      const aStarter = starterOrder.has(a.id);
      const bStarter = starterOrder.has(b.id);
      // Keep starter episodes together in ascending EP01 -> EP15 order going down
      if (aStarter && bStarter) {
        return starterOrder.get(a.id) - starterOrder.get(b.id);
      }
      // Put starter series first so EP01 starts right at the top
      if (aStarter !== bStarter) {
        return aStarter ? -1 : 1;
      }
      // Non-starter episodes sorted newest first
      return (b.addedAt || 0) - (a.addedAt || 0);
    });
  }

  function renderGrid() {
    const ordered = sortLibraryVideos(videos);
    countEl.textContent =
      ordered.length === 0
        ? '0 episodes'
        : ordered.length === 1
          ? '1 episode'
          : `${ordered.length} episodes in your notebook`;

    if (ordered.length === 0) {
      gridEl.innerHTML = `
        <div class="empty-state">
          <div class="empty-hanzi" lang="zh-CN">开始看剧</div>
          <p class="empty-title">Your notebook is empty</p>
          <p class="empty-desc">
            Tap <strong>Add new series</strong> beside Library to save a YouTube episode, or start with the recommended series above — Episode 1 is ready whenever you are.
          </p>
        </div>
      `;
    } else {
      gridEl.innerHTML = ordered
        .map((video) => {
          const starterEp = starterById.get(video.id);
          const folioBadge = starterEp
            ? `<span class="ep-folio-badge">EP ${String(starterEp.num).padStart(2, '0')}</span>`
            : '';
          let statusHtml = '';
          if (video.clipCount > 0) {
            const phraseLabel =
              video.clipCount === 1 ? '1 phrase ready' : `${video.clipCount} phrases ready`;
            const watchLabel =
              video.lastPosition >= 15 ? `Resume ${formatTime(video.lastPosition)}` : 'Ready to watch';
            statusHtml = `
              <div class="video-item-meta video-status-line video-status-ready">
                <span class="video-clip-count">${escapeHtml(phraseLabel)}</span>
                <span aria-hidden="true">·</span>
                <span>${escapeHtml(watchLabel)}</span>
              </div>
            `;
          } else if (video.hasTranscript) {
            statusHtml = `
              <div class="video-item-meta video-status-line">
                <span>Transcript ready — tap to pick phrases</span>
              </div>
            `;
          } else {
            statusHtml = `
              <div class="video-item-meta video-status-line">
                <span>Needs subtitles</span>
              </div>
            `;
          }
          return `
            <article class="video-item" data-video-id="${escapeHtml(video.id)}">
              <button type="button" class="video-card-open" data-action="open" data-video-id="${escapeHtml(video.id)}">
                <div class="video-thumb-wrap">
                  <img
                    class="video-thumb"
                    src="${escapeHtml(video.thumbnailUrl || `https://img.youtube.com/vi/${video.id}/hqdefault.jpg`)}"
                    alt="${escapeHtml(video.title)}"
                    loading="lazy"
                  />
                </div>
                <div class="video-item-body">
                  ${folioBadge}
                  <h3 class="video-item-title">${escapeHtml(video.title)}</h3>
                  ${statusHtml}
                </div>
              </button>
              <div class="video-item-actions">
                <button
                  type="button"
                  class="icon-btn"
                  data-action="analyze"
                  data-video-id="${escapeHtml(video.id)}"
                  aria-label="Pick phrases for ${escapeHtml(video.title)}"
                  title="Pick phrases"
                >
                  ${icon('sliders', 16)}
                </button>
                <button
                  type="button"
                  class="icon-btn icon-btn-danger"
                  data-action="delete"
                  data-video-id="${escapeHtml(video.id)}"
                  aria-label="Remove ${escapeHtml(video.title)} from library"
                  title="Remove from library"
                >
                  ${icon('trash', 16)}
                </button>
              </div>
            </article>
          `;
        })
        .join('');
    }

    updateStarterStates();
  }

  async function refresh() {
    videos = await listVideosWithClipCounts();
    if (destroyed) return;
    renderGrid();
    navCtrl.refreshDue();
  }

  async function initLibrary() {
    // Paint existing library immediately, then seed starter episodes/pre-analyzed data cleanly
    await refresh();
    seedPromise = (async () => {
      try {
        const seedResult = await ensureStarterSeriesSeeded();
        if (destroyed) return;
        preAnalyzedIds = seedResult.preAnalyzedIds || new Set();
        if (seedResult.changed) {
          await refresh();
        } else {
          updateStarterStates();
        }
      } catch {
        const data = await fetchPreAnalyzedStarter();
        if (destroyed) return;
        if (data?.episodes) {
          preAnalyzedIds = new Set(Object.keys(data.episodes));
          updateStarterStates();
        }
      }
    })();
    await seedPromise;
  }

  async function ensurePreAnalyzedLoaded() {
    if (preAnalyzedIds.size > 0) return;
    if (seedPromise) {
      await Promise.race([
        seedPromise.catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, 1500)),
      ]);
      if (preAnalyzedIds.size > 0) return;
    }
    try {
      const data = await fetchPreAnalyzedStarter();
      if (data?.episodes) {
        preAnalyzedIds = new Set(Object.keys(data.episodes));
        if (!destroyed) updateStarterStates();
      }
    } catch {
      // Ignore offline fetch failure
    }
  }

  async function openOrAddStarterEpisode(videoId) {
    const ep = STARTER_SERIES.episodes.find((e) => e.id === videoId);
    if (!ep) return;
    const isLikelyPreAnalyzed = ep.num <= 3;

    if (preAnalyzedIds.size === 0 && isLikelyPreAnalyzed) {
      await ensurePreAnalyzedLoaded();
    }

    const existing = videos.find((v) => v.id === videoId);
    if (existing) {
      const shouldOpenPlayer =
        existing.clipCount > 0 || preAnalyzedIds.has(videoId) || isLikelyPreAnalyzed;
      if (shouldOpenPlayer) {
        onOpenVideo(existing.id);
      } else {
        (onAnalyzeVideo || onOpenVideo)(existing.id);
      }
      return;
    }

    const saved = await saveVideo({
      id: ep.id,
      title: `${ep.title} — ${ep.subtitle}`,
      thumbnailUrl: `https://img.youtube.com/vi/${ep.id}/hqdefault.jpg`,
    });
    await refresh();
    if (preAnalyzedIds.has(videoId) || isLikelyPreAnalyzed) {
      onOpenVideo(saved.id);
    } else {
      (onAnalyzeVideo || onOpenVideo)(saved.id);
    }
  }

  gridEl.addEventListener('click', async (e) => {
    const deleteBtn = e.target.closest('[data-action="delete"]');
    if (deleteBtn) {
      e.stopPropagation();
      const videoId = deleteBtn.dataset.videoId;
      const target = videos.find((v) => v.id === videoId);
      const confirmed = window.confirm(
        `Remove "${target?.title || videoId}" and its saved phrases from your library?`
      );
      if (confirmed) {
        await deleteVideo(videoId);
        await refresh();
      }
      return;
    }

    const analyzeBtn = e.target.closest('[data-action="analyze"]');
    if (analyzeBtn) {
      e.stopPropagation();
      (onAnalyzeVideo || onOpenVideo)(analyzeBtn.dataset.videoId);
      return;
    }

    const openBtn = e.target.closest('[data-action="open"]');
    if (openBtn) {
      onOpenVideo(openBtn.dataset.videoId);
    }
  });

  toggleEpsBtn.addEventListener('click', () => {
    episodesOpen = !episodesOpen;
    episodeListEl.hidden = !episodesOpen;
    toggleEpsBtn.setAttribute('aria-expanded', String(episodesOpen));
    toggleEpsBtn.innerHTML = `<span>Episodes 1–${STARTER_SERIES.episodes.length}</span>${icon(
      episodesOpen ? 'chevron-up' : 'chevron-down',
      16
    )}`;
  });

  addAllBtn?.addEventListener('click', async () => {
    addAllBtn.disabled = true;
    try {
      await addAllStarterEpisodes();
      await refresh();
    } finally {
      addAllBtn.disabled = false;
    }
  });

  starterSection.addEventListener('click', async (e) => {
    const epBtn = e.target.closest('[data-starter-ep]');
    if (!epBtn) return;
    epBtn.disabled = true;
    try {
      await openOrAddStarterEpisode(epBtn.dataset.starterEp);
    } finally {
      epBtn.disabled = false;
    }
  });

  initLibrary();

  return {
    destroy() {
      destroyed = true;
      navCtrl.destroy();
    },
  };
}
