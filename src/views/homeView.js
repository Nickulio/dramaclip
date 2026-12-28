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
  let drawerOpen = false;
  let preAnalyzedIds = new Set();
  let libraryFilter = 'all'; // 'all' | 'ready' | 'needs-subs'
  let libraryLayout = 'shelf'; // 'shelf' | 'grid'
  let heroIndex = 0;
  let destroyed = false;
  let seedPromise = null;

  const header = renderAppHeader('home', { onNavigate });
  const firstEpisode = STARTER_SERIES.episodes[0];
  const starterIndexMap = new Map(STARTER_SERIES.episodes.map((ep, idx) => [ep.id, ep]));

  // Featured carousel slides (EP01 lead pick + EP02 & EP03 quick jump slides)
  const heroSlides = [
    {
      ep: STARTER_SERIES.episodes[0],
      kicker: 'Recommended starter',
      title: STARTER_SERIES.hanziTitle,
      subtitle: STARTER_SERIES.englishTitle,
      note: STARTER_SERIES.recommendation,
      cast: STARTER_SERIES.cast,
      thumb: `https://img.youtube.com/vi/${firstEpisode.id}/maxresdefault.jpg`,
      fallbackThumb: `https://img.youtube.com/vi/${firstEpisode.id}/hqdefault.jpg`,
      isMain: true,
    },
    {
      ep: STARTER_SERIES.episodes[1],
      kicker: 'Episode 02 · Featured',
      title: '纯真年代的爱情',
      subtitle: 'Love Story in the 1970s — EP02',
      note: STARTER_SERIES.episodes[1].subtitle,
      cast: '45:40 · Spoken drama phrases ready',
      thumb: `https://img.youtube.com/vi/${STARTER_SERIES.episodes[1].id}/maxresdefault.jpg`,
      fallbackThumb: `https://img.youtube.com/vi/${STARTER_SERIES.episodes[1].id}/hqdefault.jpg`,
      isMain: false,
    },
    {
      ep: STARTER_SERIES.episodes[2],
      kicker: 'Episode 03 · Featured',
      title: '纯真年代的爱情',
      subtitle: 'Love Story in the 1970s — EP03',
      note: STARTER_SERIES.episodes[2].subtitle,
      cast: '45:40 · Spoken drama phrases ready',
      thumb: `https://img.youtube.com/vi/${STARTER_SERIES.episodes[2].id}/maxresdefault.jpg`,
      fallbackThumb: `https://img.youtube.com/vi/${STARTER_SERIES.episodes[2].id}/hqdefault.jpg`,
      isMain: false,
    },
  ];

  container.innerHTML = `
    <div class="home-shell">
      ${header.html}

      <main class="home-main">
        <section class="starter-section starter-section-top" aria-label="Featured episodes">
          <div class="section-header">
            <h2 class="section-title">Featured</h2>
            <div class="slider-controls-group">
              <span id="hero-slide-index" class="slider-index">01 / 0${heroSlides.length}</span>
              <div class="slider-arrow-pair">
                <button type="button" id="hero-prev-btn" class="icon-btn slider-arrow-btn" aria-label="Previous featured episode">
                  ${icon('chevron-left', 17)}
                </button>
                <button type="button" id="hero-next-btn" class="icon-btn slider-arrow-btn" aria-label="Next featured episode">
                  ${icon('chevron-right', 17)}
                </button>
              </div>
            </div>
          </div>

          <div class="hero-slider-viewport">
            <div id="hero-slider-track" class="hero-slider-track" role="region" aria-label="Featured starter episodes">
              ${heroSlides
                .map(
                  (slide, idx) => `
                  <article class="starter-card hero-slide" data-hero-index="${idx}" data-ep-id="${escapeHtml(slide.ep.id)}">
                    <button
                      type="button"
                      class="starter-thumb-btn"
                      data-starter-ep="${escapeHtml(slide.ep.id)}"
                      aria-label="Open ${escapeHtml(slide.subtitle)}"
                    >
                      <img
                        class="starter-thumb"
                        src="${escapeHtml(slide.thumb)}"
                        onerror="this.onerror=null;this.src='${escapeHtml(slide.fallbackThumb)}';"
                        alt="${escapeHtml(slide.subtitle)}"
                        loading="${idx === 0 ? 'eager' : 'lazy'}"
                      />
                    </button>

                    <div class="starter-body">
                      <div class="starter-kicker-row">
                        <span class="tag tag-accent">${escapeHtml(slide.kicker)}</span>
                        <span class="muted-small">${escapeHtml(slide.cast)}</span>
                      </div>
                      <h3 class="starter-hanzi" lang="zh-CN">${escapeHtml(slide.title)}</h3>
                      <p class="starter-english">${escapeHtml(slide.subtitle)}</p>
                      <p class="starter-note" ${slide.isMain ? '' : 'lang="zh-CN"'}>${escapeHtml(slide.note)}</p>

                      <div class="starter-actions">
                        <button
                          type="button"
                          ${idx === 0 ? 'id="starter-play-ep1"' : ''}
                          class="btn btn-primary"
                          data-starter-ep="${escapeHtml(slide.ep.id)}"
                        >
                          ${icon('play', 16)}
                          <span ${idx === 0 ? 'id="starter-ep1-label"' : ''}>${idx === 0 ? 'Try Episode 1' : `Open Episode ${slide.ep.num}`}</span>
                        </button>

                        <button
                          type="button"
                          class="btn btn-secondary"
                          ${idx === 0 ? 'id="starter-toggle-eps"' : ''}
                          data-open-drawer="episodes"
                          aria-expanded="false"
                          aria-controls="starter-episode-drawer"
                        >
                          <span>Episodes 1–${STARTER_SERIES.episodes.length}</span>
                          ${icon('chevron-right', 15)}
                        </button>

                        ${
                          idx === 0
                            ? `<button type="button" id="starter-add-all" class="btn btn-ghost" hidden>
                                ${icon('plus', 15)}
                                <span>Add missing</span>
                              </button>
                              <a
                                class="btn btn-ghost"
                                href="${escapeHtml(STARTER_SERIES.playlistUrl)}"
                                target="_blank"
                                rel="noopener noreferrer"
                              >
                                <span>Full playlist</span>
                                ${icon('external-link', 15)}
                              </a>`
                            : ''
                        }
                      </div>
                    </div>
                  </article>
                `
                )
                .join('')}
            </div>

            <div class="hero-progress-bar" role="tablist" aria-label="Choose featured slide">
              ${heroSlides
                .map(
                  (slide, idx) => `
                  <button
                    type="button"
                    class="hero-progress-seg ${idx === 0 ? 'is-active' : ''}"
                    role="tab"
                    aria-selected="${idx === 0 ? 'true' : 'false'}"
                    aria-label="Slide ${idx + 1}: Episode ${slide.ep.num}"
                    data-hero-goto="${idx}"
                  ></button>
                `
                )
                .join('')}
            </div>
          </div>
        </section>

        <section class="library-section" aria-label="Saved episodes">
          <div class="section-header library-header">
            <div class="library-header-left">
              <h2 class="section-title">Library</h2>
              <span id="library-count" class="muted-count"></span>
            </div>

            <div class="library-controls">
              <div class="filter-tabs" role="tablist" aria-label="Filter episodes">
                <button type="button" class="filter-tab is-active" data-filter="all" role="tab" aria-selected="true">All</button>
                <button type="button" class="filter-tab" data-filter="ready" role="tab" aria-selected="false">Ready</button>
                <button type="button" class="filter-tab" data-filter="needs-subs" role="tab" aria-selected="false">Needs subs</button>
              </div>

              <div class="layout-switch" role="group" aria-label="Library view mode">
                <button type="button" class="icon-btn layout-switch-btn is-active" data-layout="shelf" aria-label="Horizontal shelf view" aria-pressed="true" title="Shelf slider">
                  ${icon('gallery-horizontal', 16)}
                </button>
                <button type="button" class="icon-btn layout-switch-btn" data-layout="grid" aria-label="Grid view" aria-pressed="false" title="Full grid">
                  ${icon('layout-grid', 16)}
                </button>
              </div>

              <div id="shelf-arrow-group" class="slider-arrow-pair">
                <span id="shelf-range-label" class="slider-index"></span>
                <button type="button" id="shelf-prev-btn" class="icon-btn slider-arrow-btn" aria-label="Scroll library left">
                  ${icon('chevron-left', 17)}
                </button>
                <button type="button" id="shelf-next-btn" class="icon-btn slider-arrow-btn" aria-label="Scroll library right">
                  ${icon('chevron-right', 17)}
                </button>
              </div>
            </div>
          </div>

          <div id="video-grid" class="video-shelf"></div>
        </section>
      </main>

      <!-- Slide-out Episodes 1-15 drawer -->
      <div id="episode-drawer-backdrop" class="drawer-backdrop" hidden></div>
      <aside
        id="starter-episode-drawer"
        class="episode-drawer"
        aria-label="Love Story in the 1970s episodes"
        aria-hidden="true"
        hidden
      >
        <div class="episode-drawer-head">
          <div>
            <span class="drawer-kicker">Episode Index</span>
            <h3 class="episode-drawer-title" lang="zh-CN">${escapeHtml(STARTER_SERIES.hanziTitle)}</h3>
            <p class="episode-drawer-sub">${escapeHtml(STARTER_SERIES.englishTitle)} · ${STARTER_SERIES.episodes.length} public episodes</p>
          </div>
          <button type="button" id="episode-drawer-close" class="icon-btn" aria-label="Close episode list">
            ${icon('x', 18)}
          </button>
        </div>

        <div id="starter-episode-list" class="episode-drawer-list">
          ${STARTER_SERIES.episodes
            .map((ep) => {
              const epLabel = `EP ${String(ep.num).padStart(2, '0')}`;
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
        </div>

        <div class="starter-ep-footer">
          <span class="muted-small">Episodes 16–${STARTER_SERIES.totalEpisodes} aren't listed in YouTube's public feed. Use <strong>Add new series</strong> in the header to paste any link from the playlist.</span>
          <a
            class="starter-playlist-link"
            href="${escapeHtml(STARTER_SERIES.playlistUrl)}"
            target="_blank"
            rel="noopener noreferrer"
          >
            <span>Open full playlist on YouTube</span>
            ${icon('external-link', 14)}
          </a>
        </div>
      </aside>
    </div>
  `;

  const navCtrl = header.bind(container);

  const heroTrack = container.querySelector('#hero-slider-track');
  const heroPrevBtn = container.querySelector('#hero-prev-btn');
  const heroNextBtn = container.querySelector('#hero-next-btn');
  const heroIndexEl = container.querySelector('#hero-slide-index');
  const heroSegBtns = [...container.querySelectorAll('[data-hero-goto]')];

  const gridEl = container.querySelector('#video-grid');
  const countEl = container.querySelector('#library-count');
  const shelfArrowGroup = container.querySelector('#shelf-arrow-group');
  const shelfRangeEl = container.querySelector('#shelf-range-label');
  const shelfPrevBtn = container.querySelector('#shelf-prev-btn');
  const shelfNextBtn = container.querySelector('#shelf-next-btn');
  const filterTabBtns = [...container.querySelectorAll('[data-filter]')];
  const layoutBtns = [...container.querySelectorAll('[data-layout]')];

  const starterSection = container.querySelector('.starter-section');
  const starterEp1Label = container.querySelector('#starter-ep1-label');
  const addAllBtn = container.querySelector('#starter-add-all');
  const drawerEl = container.querySelector('#starter-episode-drawer');
  const drawerBackdrop = container.querySelector('#episode-drawer-backdrop');
  const drawerCloseBtn = container.querySelector('#episode-drawer-close');
  const episodeListEl = container.querySelector('#starter-episode-list');

  function updateHeroUI(nextIdx, scroll = true) {
    heroIndex = Math.max(0, Math.min(heroSlides.length - 1, nextIdx));
    heroIndexEl.textContent = `0${heroIndex + 1} / 0${heroSlides.length}`;
    heroPrevBtn.disabled = heroIndex === 0;
    heroNextBtn.disabled = heroIndex === heroSlides.length - 1;
    heroSegBtns.forEach((btn, idx) => {
      const active = idx === heroIndex;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', String(active));
    });
    if (scroll && heroTrack) {
      heroTrack.scrollTo({
        left: heroIndex * heroTrack.clientWidth,
        behavior: 'smooth',
      });
    }
  }

  let heroScrollTick = null;
  heroTrack?.addEventListener('scroll', () => {
    if (heroScrollTick) window.clearTimeout(heroScrollTick);
    heroScrollTick = window.setTimeout(() => {
      if (destroyed || !heroTrack || !heroTrack.clientWidth) return;
      const idx = Math.round(heroTrack.scrollLeft / heroTrack.clientWidth);
      if (idx !== heroIndex) updateHeroUI(idx, false);
    }, 60);
  });

  heroPrevBtn?.addEventListener('click', () => updateHeroUI(heroIndex - 1));
  heroNextBtn?.addEventListener('click', () => updateHeroUI(heroIndex + 1));
  heroSegBtns.forEach((btn) => {
    btn.addEventListener('click', () => updateHeroUI(Number(btn.dataset.heroGoto)));
  });

  function setDrawerOpen(open) {
    drawerOpen = Boolean(open);
    drawerEl.hidden = !drawerOpen;
    drawerBackdrop.hidden = !drawerOpen;
    drawerEl.setAttribute('aria-hidden', String(!drawerOpen));
    document.body.classList.toggle('drawer-open', drawerOpen);
    container.querySelectorAll('[data-open-drawer="episodes"]').forEach((btn) => {
      btn.setAttribute('aria-expanded', String(drawerOpen));
    });
    if (drawerOpen) {
      window.requestAnimationFrame(() => {
        drawerEl.classList.add('is-open');
      });
    } else {
      drawerEl.classList.remove('is-open');
    }
  }

  function handleKeydown(e) {
    if (e.key === 'Escape' && drawerOpen) {
      setDrawerOpen(false);
    }
  }
  window.addEventListener('keydown', handleKeydown);

  drawerBackdrop.addEventListener('click', () => setDrawerOpen(false));
  drawerCloseBtn.addEventListener('click', () => setDrawerOpen(false));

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
      const ep = starterIndexMap.get(id);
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
      if (aStarter && bStarter) {
        return starterOrder.get(a.id) - starterOrder.get(b.id);
      }
      if (aStarter !== bStarter) {
        return aStarter ? -1 : 1;
      }
      return (b.addedAt || 0) - (a.addedAt || 0);
    });
  }

  function filterVideos(list) {
    if (libraryFilter === 'ready') {
      return list.filter((v) => v.clipCount > 0 || v.hasTranscript);
    }
    if (libraryFilter === 'needs-subs') {
      return list.filter((v) => v.clipCount === 0 && !v.hasTranscript);
    }
    return list;
  }

  function updateShelfArrows() {
    if (libraryLayout !== 'shelf') {
      shelfArrowGroup.hidden = true;
      return;
    }
    const items = gridEl.querySelectorAll('.video-item');
    const total = items.length;
    if (total === 0) {
      shelfArrowGroup.hidden = true;
      return;
    }
    shelfArrowGroup.hidden = false;
    const maxScroll = Math.max(0, gridEl.scrollWidth - gridEl.clientWidth);
    shelfPrevBtn.disabled = gridEl.scrollLeft <= 6;
    shelfNextBtn.disabled = gridEl.scrollLeft >= maxScroll - 6;

    const firstCard = items[0];
    const step = firstCard ? firstCard.getBoundingClientRect().width + 18 : 340;
    const visibleCount = Math.max(1, Math.min(total, Math.floor((gridEl.clientWidth + 18) / step)));
    const startIdx = Math.max(1, Math.min(total, Math.round(gridEl.scrollLeft / step) + 1));
    const endIdx = Math.min(total, startIdx + visibleCount - 1);
    shelfRangeEl.textContent =
      startIdx === endIdx ? `${startIdx} / ${total}` : `${startIdx}–${endIdx} / ${total}`;
  }

  let shelfScrollTick = null;
  gridEl.addEventListener('scroll', () => {
    if (libraryLayout !== 'shelf') return;
    if (shelfScrollTick) window.clearTimeout(shelfScrollTick);
    shelfScrollTick = window.setTimeout(() => {
      if (!destroyed) updateShelfArrows();
    }, 50);
  });

  shelfPrevBtn.addEventListener('click', () => {
    const firstCard = gridEl.querySelector('.video-item');
    const step = firstCard ? firstCard.getBoundingClientRect().width + 18 : 340;
    gridEl.scrollBy({ left: -step * 2, behavior: 'smooth' });
  });

  shelfNextBtn.addEventListener('click', () => {
    const firstCard = gridEl.querySelector('.video-item');
    const step = firstCard ? firstCard.getBoundingClientRect().width + 18 : 340;
    gridEl.scrollBy({ left: step * 2, behavior: 'smooth' });
  });

  function renderGrid() {
    const orderedAll = sortLibraryVideos(videos);
    const filtered = filterVideos(orderedAll);

    gridEl.className = libraryLayout === 'shelf' ? 'video-shelf' : 'video-grid';

    countEl.textContent =
      orderedAll.length === 0
        ? '0 episodes'
        : orderedAll.length === 1
          ? '1 episode'
          : `${orderedAll.length} episodes`;

    filterTabBtns.forEach((btn) => {
      const active = btn.dataset.filter === libraryFilter;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', String(active));
    });

    layoutBtns.forEach((btn) => {
      const active = btn.dataset.layout === libraryLayout;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    });

    if (filtered.length === 0) {
      const emptyMsg =
        orderedAll.length === 0
          ? 'Tap <strong>Add new series</strong> in the header to add a YouTube episode, or start with the featured series above.'
          : libraryFilter === 'ready'
            ? 'No episodes have phrases ready yet. Open any episode and run analysis to pick phrases.'
            : 'Every episode in your notebook already has subtitles or phrases ready.';
      gridEl.innerHTML = `
        <div class="empty-state">
          <div class="empty-hanzi" lang="zh-CN">开始看剧</div>
          <p class="empty-title">${orderedAll.length === 0 ? 'Your notebook is empty' : 'Nothing in this filter'}</p>
          <p class="empty-desc">${emptyMsg}</p>
        </div>
      `;
      updateShelfArrows();
      return;
    }

    gridEl.innerHTML = filtered
      .map((video) => {
        const starterEp = starterIndexMap.get(video.id);
        const folioBadge = starterEp
          ? `<span class="ep-folio-badge">EP ${String(starterEp.num).padStart(2, '0')}</span>`
          : '';
        const resumeLabel =
          video.lastPosition >= 15 ? `Resume ${formatTime(video.lastPosition)}` : null;

        let primaryStatus = '';
        let secondaryStatus = '';
        if (video.clipCount > 0) {
          primaryStatus =
            video.clipCount === 1
              ? '1 phrase ready'
              : `${video.clipCount} phrases ready`;
          secondaryStatus = resumeLabel || 'Ready to watch';
        } else if (video.hasTranscript) {
          primaryStatus = 'Transcript ready — tap to pick phrases';
          secondaryStatus = resumeLabel || '';
        } else {
          primaryStatus = 'Needs subtitles';
          secondaryStatus = resumeLabel || '';
        }

        const isReady = video.clipCount > 0;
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
                <div class="video-item-meta">
                  <span class="video-clip-count">${escapeHtml(primaryStatus)}</span>
                  ${
                    secondaryStatus
                      ? `<span aria-hidden="true">·</span>
                         <span class="video-status-line ${isReady ? 'video-status-ready' : ''}">${escapeHtml(secondaryStatus)}</span>`
                      : ''
                  }
                </div>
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

    updateStarterStates();
    window.requestAnimationFrame(updateShelfArrows);
  }

  async function refresh() {
    videos = await listVideosWithClipCounts();
    if (destroyed) return;
    renderGrid();
    navCtrl.refreshDue();
  }

  async function initLibrary() {
    await refresh();
    seedPromise = ensureStarterSeriesSeeded()
      .then(async (seedResult) => {
        if (destroyed) return;
        preAnalyzedIds = seedResult.preAnalyzedIds || new Set();
        if (seedResult.changed) {
          await refresh();
        } else {
          updateStarterStates();
        }
      })
      .catch(async () => {
        const data = await fetchPreAnalyzedStarter();
        if (destroyed) return;
        if (data?.episodes) {
          preAnalyzedIds = new Set(Object.keys(data.episodes));
          updateStarterStates();
        }
      });
    await seedPromise;
  }

  async function openOrAddStarterEpisode(videoId) {
    const ep = starterIndexMap.get(videoId);
    if (!ep) return;

    if (seedPromise) {
      await Promise.race([
        seedPromise,
        new Promise((resolve) => window.setTimeout(resolve, 1500)),
      ]);
      if (destroyed) return;
    }

    const isLikelyPreAnalyzed = preAnalyzedIds.has(videoId) || ep.num <= 3;
    const existing = videos.find((v) => v.id === videoId);
    if (existing) {
      setDrawerOpen(false);
      if (existing.clipCount === 0 && !isLikelyPreAnalyzed) {
        (onAnalyzeVideo || onOpenVideo)(existing.id);
      } else {
        onOpenVideo(existing.id);
      }
      return;
    }

    const saved = await saveVideo({
      id: ep.id,
      title: `${ep.title} — ${ep.subtitle}`,
      thumbnailUrl: `https://img.youtube.com/vi/${ep.id}/hqdefault.jpg`,
    });
    await refresh();
    setDrawerOpen(false);
    if (isLikelyPreAnalyzed) {
      onOpenVideo(saved.id);
    } else {
      (onAnalyzeVideo || onOpenVideo)(saved.id);
    }
  }

  filterTabBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      libraryFilter = btn.dataset.filter;
      gridEl.scrollLeft = 0;
      renderGrid();
    });
  });

  layoutBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      libraryLayout = btn.dataset.layout;
      gridEl.scrollLeft = 0;
      renderGrid();
    });
  });

  gridEl.addEventListener('click', async (e) => {
    const deleteBtn = e.target.closest('[data-action="delete"]');
    if (deleteBtn) {
      e.stopPropagation();
      const videoId = deleteBtn.dataset.videoId;
      const target = videos.find((v) => v.id === videoId);
      const confirmed = window.confirm(
        `Remove "${target?.title || videoId}" and its saved phrases from your notebook?`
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

  starterSection.addEventListener('click', async (e) => {
    if (e.target.closest('[data-open-drawer="episodes"]')) {
      setDrawerOpen(true);
      return;
    }
    const epBtn = e.target.closest('[data-starter-ep]');
    if (!epBtn) return;
    epBtn.disabled = true;
    try {
      await openOrAddStarterEpisode(epBtn.dataset.starterEp);
    } finally {
      epBtn.disabled = false;
    }
  });

  drawerEl.addEventListener('click', async (e) => {
    const epBtn = e.target.closest('[data-starter-ep]');
    if (!epBtn) return;
    epBtn.disabled = true;
    try {
      await openOrAddStarterEpisode(epBtn.dataset.starterEp);
    } finally {
      epBtn.disabled = false;
    }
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

  updateHeroUI(0, false);
  initLibrary();

  return {
    destroy() {
      destroyed = true;
      window.removeEventListener('keydown', handleKeydown);
      if (heroScrollTick) window.clearTimeout(heroScrollTick);
      if (shelfScrollTick) window.clearTimeout(shelfScrollTick);
      document.body.classList.remove('drawer-open');
      navCtrl.destroy();
    },
  };
}
