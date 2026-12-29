import { renderAppHeader } from '../components/appNav.js';
import {
  deleteVideo,
  getSetting,
  listVideosWithClipCounts,
  saveVideo,
  setSetting,
} from '../db.js';
import { holdFocus } from '../focus.js';
import { icon } from '../icons.js';
import { STARTER_SERIES } from '../starter.js';
import {
  addAllStarterEpisodes,
  ensureStarterSeriesSeeded,
  fetchPreAnalyzedStarter,
  hydrateStarterEpisode,
} from '../starterSeed.js';
import { escapeHtml, formatTime } from '../utils.js';

export function renderHomeView(container, { onNavigate, onOpenVideo, onAnalyzeVideo }) {
  let videos = [];
  let drawerOpen = false;
  let preAnalyzedIds = new Set();
  let preAnalyzedCounts = new Map();
  let libraryFilter = 'all'; // 'all' | 'ready' | 'needs-subs'
  let libraryLayout = 'shelf'; // 'shelf' | 'grid'
  let studyMode = 'reading'; // 'reading' | 'listening'
  let homeModeTouched = false;
  let heroIndex = 0;
  let samplePhrases = [];
  let phraseIndex = 0;
  let phrasePinyinShown = false;
  let destroyed = false;
  let seedPromise = null;
  const activeTimers = new Set();

  function raceWithTimeout(promise, ms, fallbackValue = undefined) {
    let timerId = null;
    const timeout = new Promise((resolve) => {
      timerId = window.setTimeout(() => {
        activeTimers.delete(timerId);
        resolve(fallbackValue);
      }, ms);
      activeTimers.add(timerId);
    });
    return Promise.race([
      Promise.resolve(promise).finally(() => {
        if (timerId !== null) {
          window.clearTimeout(timerId);
          activeTimers.delete(timerId);
        }
      }),
      timeout,
    ]);
  }

  function formatPhraseReadyCount(count) {
    return count === 1 ? '1 phrase ready' : `${count} phrases ready`;
  }

  function syncPreAnalyzedMeta(data) {
    if (!data?.episodes) return;
    for (const [id, epData] of Object.entries(data.episodes)) {
      preAnalyzedIds.add(id);
      const count = Array.isArray(epData?.stops) ? epData.stops.length : 0;
      if (count > 0) preAnalyzedCounts.set(id, count);
    }
  }

  function getSpotlightStartTime(item) {
    if (!item) return 0;
    const lineStart = Number(item.lineStart);
    if (item.lineStart != null && item.lineStart !== '' && Number.isFinite(lineStart)) {
      return Math.max(0, Math.floor(lineStart));
    }
    const ts = Number(item.timestamp);
    if (item.timestamp != null && item.timestamp !== '' && Number.isFinite(ts)) {
      return Math.max(0, Math.floor(ts - 2));
    }
    return 0;
  }

  const header = renderAppHeader('home', { onNavigate });
  const firstEpisode = STARTER_SERIES.episodes[0];
  const starterIndexMap = new Map(STARTER_SERIES.episodes.map((ep) => [ep.id, ep]));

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
      subtitle: 'Love Story in the 1970s · EP02',
      note: STARTER_SERIES.episodes[1].subtitle,
      cast: `${STARTER_SERIES.episodes[1].duration || 'Full episode'} · Spoken drama`,
      thumb: `https://img.youtube.com/vi/${STARTER_SERIES.episodes[1].id}/maxresdefault.jpg`,
      fallbackThumb: `https://img.youtube.com/vi/${STARTER_SERIES.episodes[1].id}/hqdefault.jpg`,
      isMain: false,
    },
    {
      ep: STARTER_SERIES.episodes[2],
      kicker: 'Episode 03 · Featured',
      title: '纯真年代的爱情',
      subtitle: 'Love Story in the 1970s · EP03',
      note: STARTER_SERIES.episodes[2].subtitle,
      cast: `${STARTER_SERIES.episodes[2].duration || 'Full episode'} · Spoken drama`,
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
                        <span class="muted-small" ${slide.isMain ? '' : `data-hero-meta="${escapeHtml(slide.ep.id)}"`}>${escapeHtml(slide.cast)}</span>
                        ${
                          idx === 0
                            ? `<a
                                class="starter-inline-link"
                                href="${escapeHtml(STARTER_SERIES.playlistUrl)}"
                                target="_blank"
                                rel="noopener noreferrer"
                              >
                                <span>Playlist</span>
                                ${icon('external-link', 13)}
                              </a>`
                            : ''
                        }
                      </div>
                      <h3 class="starter-hanzi" lang="zh-CN">${escapeHtml(slide.title)}</h3>
                      <p class="starter-english">${escapeHtml(slide.subtitle)}</p>
                      <p class="starter-note" ${slide.isMain ? '' : 'lang="zh-CN"'}>${escapeHtml(slide.note)}</p>

                      <div class="hero-mode-picker" role="group" aria-label="Choose study mode">
                        <button type="button" class="hero-mode-option is-active" data-home-study-mode="reading" aria-pressed="true">
                          <span class="hero-mode-top">
                            ${icon('book-open', 16)}
                            <span>Reading</span>
                          </span>
                          <span class="hero-mode-sub">Subtitles on, phrase cards</span>
                        </button>
                        <button type="button" class="hero-mode-option" data-home-study-mode="listening" aria-pressed="false">
                          <span class="hero-mode-top">
                            ${icon('headphones', 16)}
                            <span>Listening</span>
                          </span>
                          <span class="hero-mode-sub">No subtitles first, replay with CC</span>
                        </button>
                      </div>

                      <div class="starter-actions">
                        <button
                          type="button"
                          ${idx === 0 ? 'id="starter-play-ep1"' : ''}
                          class="btn btn-primary"
                          data-starter-ep="${escapeHtml(slide.ep.id)}"
                        >
                          <span class="hero-cta-icon" data-hero-cta-icon="${escapeHtml(slide.ep.id)}">${icon('play', 16)}</span>
                          <span ${idx === 0 ? 'id="starter-ep1-label"' : ''} data-hero-cta-label="${escapeHtml(slide.ep.id)}">Watch EP${String(slide.ep.num).padStart(2, '0')}</span>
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
                              </button>`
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
              <div class="home-mode-toggle" role="group" aria-label="Watch mode">
                <button type="button" class="home-mode-btn is-active" data-home-study-mode="reading" aria-pressed="true" title="Subtitles on with low-stress phrase checks">Reading</button>
                <button type="button" class="home-mode-btn" data-home-study-mode="listening" aria-pressed="false" title="Subtitles off first, scene context check, then replay with CC">Listening</button>
              </div>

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

        <section id="phrase-spotlight" class="phrase-spotlight" aria-label="Phrase spotlight" tabindex="-1" hidden>
          <div class="section-header">
            <h2 class="section-title">Phrase of the Moment</h2>
            <div class="slider-controls-group">
              <span id="phrase-spotlight-index" class="slider-index">01 / 01</span>
              <div class="slider-arrow-pair">
                <button type="button" id="phrase-prev-btn" class="icon-btn slider-arrow-btn" aria-label="Previous phrase">
                  ${icon('chevron-left', 17)}
                </button>
                <button type="button" id="phrase-next-btn" class="icon-btn slider-arrow-btn" aria-label="Next phrase">
                  ${icon('chevron-right', 17)}
                </button>
              </div>
            </div>
          </div>

          <article class="spotlight-card">
            <div class="spotlight-word-col">
              <div class="spotlight-meta-row">
                <span id="spotlight-ep-badge" class="ep-folio-badge">EP 01</span>
                <span id="spotlight-time" class="slider-index">00:00</span>
              </div>
              <div id="spotlight-pinyin" class="spotlight-pinyin" hidden></div>
              <div id="spotlight-hanzi" class="spotlight-hanzi" lang="zh-CN"></div>
              <button type="button" id="spotlight-toggle-pinyin" class="btn btn-ghost btn-sm spotlight-pinyin-btn">
                ${icon('eye', 14)}
                <span id="spotlight-pinyin-label">Show pinyin</span>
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
          </article>
        </section>

        <footer class="home-colophon" aria-label="Notebook notes">
          <div class="colophon-left">
            <span class="colophon-brand">Dramaclip</span>
            <span class="colophon-sep" aria-hidden="true">/</span>
            <span class="colophon-note">Real spoken Mandarin from dramas you actually watch.</span>
          </div>
          <div class="colophon-right">
            <span>Space to pause</span>
            <span class="colophon-sep" aria-hidden="true">·</span>
            <span>&larr; / &rarr; jump 10s</span>
            <span class="colophon-sep" aria-hidden="true">·</span>
            <span>Add to Home Screen on iPad</span>
          </div>
        </footer>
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

        <div class="drawer-mode-bar">
          <span class="drawer-mode-label">Study mode</span>
          <div class="home-mode-toggle" role="group" aria-label="Study mode for Love Story in the 1970s">
            <button type="button" class="home-mode-btn is-active" data-home-study-mode="reading" aria-pressed="true">Reading</button>
            <button type="button" class="home-mode-btn" data-home-study-mode="listening" aria-pressed="false">Listening</button>
          </div>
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
          <span class="muted-small">Want to keep going after episode ${STARTER_SERIES.episodes.length}? Copy any link from the playlist and paste it with <strong>Add new series</strong> in the header.</span>
          <a
            class="starter-playlist-link"
            href="${escapeHtml(STARTER_SERIES.morePlaylistUrl)}"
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
  const homeModeBtns = [...container.querySelectorAll('[data-home-study-mode]')];
  let activeChooserModal = null;

  const starterSection = container.querySelector('.starter-section');
  const starterEp1Label = container.querySelector('#starter-ep1-label');
  const addAllBtn = container.querySelector('#starter-add-all');
  const drawerEl = container.querySelector('#starter-episode-drawer');
  const drawerBackdrop = container.querySelector('#episode-drawer-backdrop');
  const drawerCloseBtn = container.querySelector('#episode-drawer-close');
  const episodeListEl = container.querySelector('#starter-episode-list');

  const spotlightSection = container.querySelector('#phrase-spotlight');
  const spotlightIndexEl = container.querySelector('#phrase-spotlight-index');
  const spotlightPrevBtn = container.querySelector('#phrase-prev-btn');
  const spotlightNextBtn = container.querySelector('#phrase-next-btn');
  const spotlightNextInline = container.querySelector('#spotlight-next-inline');
  const spotlightBadgeEl = container.querySelector('#spotlight-ep-badge');
  const spotlightTimeEl = container.querySelector('#spotlight-time');
  const spotlightPinyinEl = container.querySelector('#spotlight-pinyin');
  const spotlightPinyinBtn = container.querySelector('#spotlight-toggle-pinyin');
  const spotlightPinyinLabel = container.querySelector('#spotlight-pinyin-label');
  const spotlightHanziEl = container.querySelector('#spotlight-hanzi');
  const spotlightMeaningEl = container.querySelector('#spotlight-meaning');
  const spotlightSentenceEl = container.querySelector('#spotlight-sentence');
  const spotlightTipWrap = container.querySelector('#spotlight-tip');
  const spotlightTipText = container.querySelector('#spotlight-tip-text');
  const spotlightWatchBtn = container.querySelector('#spotlight-watch-btn');

  function highlightPhraseInLine(sentence, word) {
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

  function renderSpotlight() {
    if (!samplePhrases.length) {
      spotlightSection.hidden = true;
      return;
    }
    spotlightSection.hidden = false;
    const item = samplePhrases[phraseIndex];
    const pad = (n) => String(n).padStart(2, '0');
    spotlightIndexEl.textContent = `${pad(phraseIndex + 1)} / ${pad(samplePhrases.length)}`;
    spotlightBadgeEl.textContent = `EP ${pad(item.epNum)}`;
    spotlightTimeEl.textContent = formatTime(getSpotlightStartTime(item));
    spotlightHanziEl.textContent = item.hanzi;
    spotlightPinyinEl.textContent = item.pinyin || '';
    spotlightPinyinEl.hidden = !phrasePinyinShown || !item.pinyin;
    spotlightPinyinLabel.textContent = phrasePinyinShown ? 'Hide pinyin' : 'Show pinyin';
    spotlightMeaningEl.textContent = item.meaning || '';
    spotlightSentenceEl.innerHTML = item.sentence
      ? highlightPhraseInLine(item.sentence, item.hanzi)
      : '';
    if (item.note) {
      spotlightTipText.textContent = item.note;
      spotlightTipWrap.hidden = false;
    } else {
      spotlightTipWrap.hidden = true;
    }
  }

  function stepSpotlight(delta) {
    if (!samplePhrases.length) return;
    phraseIndex = (phraseIndex + delta + samplePhrases.length) % samplePhrases.length;
    phrasePinyinShown = false;
    renderSpotlight();
  }

  function handleSpotlightKeydown(e) {
    if (!samplePhrases.length) return;
    const tag = e.target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.target?.isContentEditable) {
      return;
    }
    if (e.altKey || e.ctrlKey || e.metaKey || e.isComposing) return;
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      stepSpotlight(-1);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      stepSpotlight(1);
    }
  }

  spotlightSection?.addEventListener('keydown', handleSpotlightKeydown);
  spotlightPrevBtn?.addEventListener('click', () => stepSpotlight(-1));
  spotlightNextBtn?.addEventListener('click', () => stepSpotlight(1));
  spotlightNextInline?.addEventListener('click', () => stepSpotlight(1));
  spotlightPinyinBtn?.addEventListener('click', () => {
    phrasePinyinShown = !phrasePinyinShown;
    renderSpotlight();
  });
  spotlightWatchBtn?.addEventListener('click', async () => {
    const item = samplePhrases[phraseIndex];
    if (!item?.videoId) return;
    const t = getSpotlightStartTime(item);
    spotlightWatchBtn.disabled = true;
    try {
      if (seedPromise) {
        await raceWithTimeout(seedPromise, 1500);
        if (destroyed) return;
      }
      if (!videos.some((v) => v.id === item.videoId)) {
        const ep = starterIndexMap.get(item.videoId);
        if (ep) {
          await saveVideo({
            id: ep.id,
            title: `${ep.title} · ${ep.subtitle}`,
            thumbnailUrl: `https://img.youtube.com/vi/${ep.id}/hqdefault.jpg`,
          });
          await hydrateStarterEpisode(ep.id);
          if (destroyed) return;
        }
      }
      onNavigate?.(`#/video/${encodeURIComponent(item.videoId)}?t=${t}`);
    } finally {
      if (!destroyed) spotlightWatchBtn.disabled = false;
    }
  });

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

  let releaseDrawerFocus = null;
  function setDrawerOpen(open) {
    if (drawerOpen === Boolean(open)) return;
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
      releaseDrawerFocus = holdFocus(drawerEl);
    } else {
      drawerEl.classList.remove('is-open');
      releaseDrawerFocus?.();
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

  function syncHomeStudyModeUI() {
    homeModeBtns.forEach((btn) => {
      const active = btn.dataset.homeStudyMode === studyMode;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
  }

  function updateStarterStates() {
    const videoMap = new Map(videos.map((v) => [v.id, v]));
    const savedIds = new Set(videoMap.keys());
    const isListening = studyMode === 'listening';
    const ctaIconHtml = icon(isListening ? 'headphones' : 'play', 16);

    starterSection.querySelectorAll('[data-hero-cta-icon]').forEach((iconEl) => {
      iconEl.innerHTML = ctaIconHtml;
    });

    starterSection.querySelectorAll('[data-hero-cta-label]').forEach((labelEl) => {
      const id = labelEl.dataset.heroCtaLabel;
      const ep = starterIndexMap.get(id);
      if (!ep) return;
      const saved = videoMap.get(id);
      const epTag = `EP${String(ep.num).padStart(2, '0')}`;
      if (saved && saved.lastPosition >= 15) {
        labelEl.textContent = isListening
          ? `Listen · ${formatTime(saved.lastPosition)}`
          : `Continue · ${formatTime(saved.lastPosition)}`;
      } else {
        labelEl.textContent = isListening ? `Listen ${epTag}` : `Watch ${epTag}`;
      }
    });

    if (starterEp1Label && !starterEp1Label.dataset.heroCtaLabel) {
      const ep1 = videoMap.get(firstEpisode.id);
      if (ep1 && ep1.lastPosition >= 15) {
        starterEp1Label.textContent = isListening
          ? `Listen · ${formatTime(ep1.lastPosition)}`
          : `Continue · ${formatTime(ep1.lastPosition)}`;
      } else {
        starterEp1Label.textContent = isListening ? 'Listen EP01' : 'Watch EP01';
      }
    }
    starterSection.querySelectorAll('[data-hero-meta]').forEach((metaEl) => {
      const id = metaEl.dataset.heroMeta;
      const ep = starterIndexMap.get(id);
      if (!ep) return;
      const base = ep.duration || 'Full episode';
      const count = videoMap.get(id)?.clipCount || preAnalyzedCounts.get(id) || 0;
      if (count > 0) {
        metaEl.textContent = `${base} · ${formatPhraseReadyCount(count)}`;
      } else if (preAnalyzedIds.has(id)) {
        metaEl.textContent = `${base} · Phrases ready`;
      } else {
        metaEl.textContent = `${base} · Spoken drama`;
      }
    });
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
        const count = videoMap.get(id)?.clipCount || preAnalyzedCounts.get(id) || 0;
        if (count > 0) {
          meta.textContent = `${base} · ${formatPhraseReadyCount(count)}`;
        } else if (preAnalyzedIds.has(id)) {
          meta.textContent = `${base} · Phrases ready`;
        } else {
          meta.textContent = base;
        }
      }
      if (!btn) return;
      if (savedIds.has(id)) {
        btn.innerHTML = `${icon('play', 14)}<span>Open</span>`;
        btn.setAttribute('aria-label', `Open episode ${ep?.num}`);
      } else {
        btn.innerHTML = `${icon('plus', 14)}<span>Add</span>`;
        btn.setAttribute('aria-label', `Add episode ${ep?.num}`);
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
      updateStarterStates();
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
          primaryStatus = 'Transcript ready, tap to pick phrases';
          secondaryStatus = resumeLabel || '';
        } else {
          primaryStatus = 'Needs subtitles';
          secondaryStatus = resumeLabel || '';
        }

        const resumePct =
          video.lastPosition >= 15 && video.duration > 30
            ? Math.min(100, Math.max(3, Math.round((video.lastPosition / video.duration) * 100)))
            : 0;
        const isReady = video.clipCount > 0;
        const displayTitle = String(video.title || '').replace(/\s*—\s*/g, ' · ');
        return `
          <article class="video-item" data-video-id="${escapeHtml(video.id)}">
            <button type="button" class="video-card-open" data-action="open" data-video-id="${escapeHtml(video.id)}">
              <div class="video-thumb-wrap">
                <img
                  class="video-thumb"
                  src="${escapeHtml(video.thumbnailUrl || `https://img.youtube.com/vi/${video.id}/hqdefault.jpg`)}"
                  alt="${escapeHtml(displayTitle)}"
                  loading="lazy"
                />
                ${
                  resumePct > 0
                    ? `<div class="video-resume-track" aria-hidden="true"><div class="video-resume-fill" style="width:${resumePct}%"></div></div>`
                    : ''
                }
              </div>
              <div class="video-item-body">
                ${folioBadge}
                <h3 class="video-item-title">${escapeHtml(displayTitle)}</h3>
                <div class="video-item-meta">
                  <span class="video-clip-count">${escapeHtml(primaryStatus)}</span>
                  ${
                    secondaryStatus
                      ? `<span class="video-status-line ${isReady ? 'video-status-ready' : ''}">${escapeHtml(secondaryStatus)}</span>`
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
                aria-label="Pick phrases for ${escapeHtml(displayTitle)}"
                title="Pick phrases"
              >
                ${icon('sliders', 16)}
              </button>
              <button
                type="button"
                class="icon-btn icon-btn-danger"
                data-action="delete"
                data-video-id="${escapeHtml(video.id)}"
                aria-label="Remove ${escapeHtml(displayTitle)} from library"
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

  async function loadSpotlightPhrases() {
    try {
      const data = await fetchPreAnalyzedStarter();
      if (destroyed || !data?.episodes) return;
      syncPreAnalyzedMeta(data);
      updateStarterStates();

      const curated = [];
      const others = [];
      for (const ep of STARTER_SERIES.episodes) {
        const epData = data.episodes[ep.id];
        if (!epData?.stops?.length) continue;
        for (const s of epData.stops) {
          const entry = {
            videoId: ep.id,
            epNum: ep.num,
            hanzi: s.hanzi,
            pinyin: s.pinyin,
            meaning: s.meaning,
            sentence: s.sentence,
            note: s.note || '',
            timestamp: s.timestamp,
            lineStart: s.lineStart,
          };
          if (s.note) curated.push(entry);
          else others.push(entry);
        }
      }
      // Deduplicate hanzi so every spotlight card shows a fresh phrase
      const seen = new Set();
      samplePhrases = [...curated, ...others].filter((x) => {
        if (!x.hanzi || seen.has(x.hanzi)) return false;
        seen.add(x.hanzi);
        return true;
      }).slice(0, 12);
      phraseIndex = 0;
      renderSpotlight();
    } catch {
      // Optional spotlight data; fail silently
    }
  }

  async function initLibrary() {
    loadSpotlightPhrases();
    const [, savedStudyMode] = await Promise.all([
      refresh(),
      getSetting('studyMode', 'reading'),
    ]);
    if (destroyed) return;
    if (!homeModeTouched) {
      studyMode = savedStudyMode === 'listening' ? 'listening' : 'reading';
      syncHomeStudyModeUI();
      updateStarterStates();
    }
    seedPromise = ensureStarterSeriesSeeded()
      .then(async (seedResult) => {
        if (destroyed) return;
        if (seedResult.preAnalyzedIds) {
          for (const id of seedResult.preAnalyzedIds) preAnalyzedIds.add(id);
        }
        if (seedResult.phraseCounts) {
          for (const [id, count] of seedResult.phraseCounts.entries()) {
            if (count > 0) preAnalyzedCounts.set(id, count);
          }
        }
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
          syncPreAnalyzedMeta(data);
          updateStarterStates();
        }
      });
    await seedPromise;
  }

  async function openOrAddStarterEpisode(videoId) {
    const ep = starterIndexMap.get(videoId);
    if (!ep) return;

    if (seedPromise) {
      await raceWithTimeout(seedPromise, 1500);
      if (destroyed) return;
    }

    const existing = videos.find((v) => v.id === videoId);
    const hasClips = existing ? existing.clipCount > 0 : false;
    let hasPreAnalyzed = preAnalyzedIds.has(videoId);

    // Offline edge case: only treat EP01-EP03 as ready if starter data actually loaded
    if (!hasClips && !hasPreAnalyzed && ep.num <= 3) {
      const data = await raceWithTimeout(fetchPreAnalyzedStarter(), 1500, null);
      if (destroyed) return;
      if (data?.episodes) {
        syncPreAnalyzedMeta(data);
        hasPreAnalyzed = Boolean(data.episodes[videoId]);
        updateStarterStates();
      }
    }

    if (existing) {
      if (!hasClips && hasPreAnalyzed) {
        await hydrateStarterEpisode(existing.id);
        if (destroyed) return;
        setDrawerOpen(false);
        onOpenVideo(existing.id);
        return;
      }
      setDrawerOpen(false);
      if (!hasClips && !hasPreAnalyzed) {
        (onAnalyzeVideo || onOpenVideo)(existing.id);
      } else {
        onOpenVideo(existing.id);
      }
      return;
    }

    const saved = await saveVideo({
      id: ep.id,
      title: `${ep.title} · ${ep.subtitle}`,
      thumbnailUrl: `https://img.youtube.com/vi/${ep.id}/hqdefault.jpg`,
    });
    if (hasPreAnalyzed) {
      await hydrateStarterEpisode(saved.id);
    }
    await refresh();
    if (destroyed) return;
    setDrawerOpen(false);
    if (hasPreAnalyzed) {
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

  homeModeBtns.forEach((btn) => {
    btn.addEventListener('click', async () => {
      const next = btn.dataset.homeStudyMode === 'listening' ? 'listening' : 'reading';
      if (next === studyMode) return;
      homeModeTouched = true;
      studyMode = next;
      syncHomeStudyModeUI();
      updateStarterStates();
      await setSetting('studyMode', studyMode);
    });
  });

  layoutBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      libraryLayout = btn.dataset.layout;
      gridEl.scrollLeft = 0;
      renderGrid();
    });
  });

  function closeModeChooser() {
    if (!activeChooserModal) return;
    activeChooserModal.cleanup();
    activeChooserModal = null;
  }

  function openStarterModeChooser(videoId) {
    closeModeChooser();
    const ep = starterIndexMap.get(videoId);
    const saved = videos.find((v) => v.id === videoId);
    const titleText = ep?.title || saved?.title || videoId;
    const subText = ep?.subtitle || '';

    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop mode-chooser-backdrop';
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.setAttribute('aria-labelledby', 'mode-chooser-title');

    backdrop.innerHTML = `
      <div class="paper-sheet mode-chooser-sheet">
        <div class="quiz-header">
          <div class="quiz-header-left">
            <h2 id="mode-chooser-title" class="flashcard-kicker">Choose how to watch</h2>
          </div>
          <button type="button" id="mode-chooser-close" class="icon-btn" aria-label="Close">
            ${icon('x', 17)}
          </button>
        </div>

        <div class="mode-chooser-ep">
          <div class="mode-chooser-ep-title">${escapeHtml(titleText)}</div>
          ${subText ? `<div class="mode-chooser-ep-sub" lang="zh-CN">${escapeHtml(subText)}</div>` : ''}
        </div>

        <div class="mode-chooser-grid">
          <button type="button" class="mode-chooser-card ${studyMode === 'reading' ? 'is-recommended' : ''}" data-pick-mode="reading">
            <div class="mode-chooser-card-head">
              <span class="mode-chooser-card-title">${icon('book-open', 18)} <span>Reading</span></span>
              ${studyMode === 'reading' ? '<span class="tag tag-accent">Current</span>' : ''}
            </div>
            <p class="mode-chooser-card-desc">Subtitles on. Low-stress phrase cards with pinyin and meanings.</p>
            <span class="mode-chooser-card-cta">Start Reading ${icon('arrow-right', 15)}</span>
          </button>

          <button type="button" class="mode-chooser-card ${studyMode === 'listening' ? 'is-recommended' : ''}" data-pick-mode="listening">
            <div class="mode-chooser-card-head">
              <span class="mode-chooser-card-title">${icon('headphones', 18)} <span>Listening</span></span>
              ${studyMode === 'listening' ? '<span class="tag tag-accent">Current</span>' : ''}
            </div>
            <p class="mode-chooser-card-desc">Subtitles off first. Guess what happened in the scene, then replay with CC.</p>
            <span class="mode-chooser-card-cta">Start Listening ${icon('arrow-right', 15)}</span>
          </button>
        </div>
      </div>
    `;

    let closed = false;
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation(); // one Escape closes one layer, not the drawer underneath too
        closeModeChooser();
      }
    };
    const cleanup = () => {
      if (closed) return;
      closed = true;
      document.removeEventListener('keydown', onKey);
      document.body.classList.remove('modal-open');
      backdrop.remove();
      releaseFocus();
    };

    backdrop.addEventListener('click', async (e) => {
      if (e.target === backdrop || e.target.closest('#mode-chooser-close')) {
        closeModeChooser();
        return;
      }
      const pickBtn = e.target.closest('[data-pick-mode]');
      if (!pickBtn) return;
      const picked = pickBtn.dataset.pickMode === 'listening' ? 'listening' : 'reading';
      pickBtn.disabled = true;
      homeModeTouched = true;
      studyMode = picked;
      syncHomeStudyModeUI();
      updateStarterStates();
      await setSetting('studyMode', studyMode);
      if (destroyed || closed) return;
      closeModeChooser();
      if (ep) {
        await openOrAddStarterEpisode(videoId);
      } else {
        onOpenVideo(videoId);
      }
    });

    document.addEventListener('keydown', onKey);
    document.body.classList.add('modal-open');
    document.body.appendChild(backdrop);
    const releaseFocus = holdFocus(backdrop);
    activeChooserModal = { cleanup };
  }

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
      const videoId = openBtn.dataset.videoId;
      if (starterIndexMap.has(videoId)) {
        openStarterModeChooser(videoId);
      } else {
        onOpenVideo(videoId);
      }
    }
  });

  starterSection.addEventListener('click', (e) => {
    if (e.target.closest('[data-open-drawer="episodes"]')) {
      setDrawerOpen(true);
      return;
    }
    if (e.target.closest('[data-home-study-mode]')) return;
    const epBtn = e.target.closest('[data-starter-ep]');
    if (!epBtn) return;
    openStarterModeChooser(epBtn.dataset.starterEp);
  });

  drawerEl.addEventListener('click', (e) => {
    if (e.target.closest('[data-home-study-mode]')) return;
    const epBtn = e.target.closest('[data-starter-ep]');
    if (!epBtn) return;
    openStarterModeChooser(epBtn.dataset.starterEp);
  });

  addAllBtn?.addEventListener('click', async () => {
    addAllBtn.disabled = true;
    try {
      await addAllStarterEpisodes();
      if (!samplePhrases.length) {
        await loadSpotlightPhrases();
      }
      await refresh();
    } finally {
      if (!destroyed) addAllBtn.disabled = false;
    }
  });

  updateHeroUI(0, false);
  initLibrary();

  return {
    destroy() {
      destroyed = true;
      window.removeEventListener('keydown', handleKeydown);
      spotlightSection?.removeEventListener('keydown', handleSpotlightKeydown);
      if (heroScrollTick) window.clearTimeout(heroScrollTick);
      if (shelfScrollTick) window.clearTimeout(shelfScrollTick);
      for (const timerId of activeTimers) {
        window.clearTimeout(timerId);
      }
      activeTimers.clear();
      closeModeChooser();
      document.body.classList.remove('drawer-open');
      navCtrl.destroy();
    },
  };
}
