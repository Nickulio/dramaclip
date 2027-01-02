import { renderAppHeader } from '../components/appNav.js';
import { COLOPHON, countPhrases, isFinished, isStarted, renderEpisodeCard, renderFacts } from '../components/episodeCard.js';
import { openModeChooser } from '../components/modeChooser.js';
import { mountSpotlight, renderArrows } from '../components/phraseSpotlight.js';
import { deleteVideo, getSetting, listVideosWithClipCounts } from '../db.js';
import { describeDifficulty } from '../experience.js';
import { holdFocus } from '../focus.js';
import { glideTarget, glideTo } from '../glide.js';
import { icon } from '../icons.js';
import { getLevel } from '../level.js';
import { episodeTag, formatDay, isNew, listSeries, openEpisode, thumbnailOf } from '../series.js';
import { escapeHtml, formatTime } from '../utils.js';

const SLIDES = 3;
const DRAWER_OUT_MS = 180; // as in discover.css
const FILTERS = {
  all: { label: 'All', has: () => true },
  started: { label: 'Started', has: (video) => isStarted(video) && !isFinished(video), empty: 'Episodes you started show up here, ready to continue.' },
  new: { label: 'Not started', has: (video) => !isStarted(video) && !isFinished(video), empty: 'You started every episode of this show.' },
  done: { label: 'Watched', has: isFinished, empty: 'Episodes you watched to the end show up here.' },
};

const LAYOUT_KEY = 'dramaclip-episode-layout';
function savedLayout() {
  try {
    return localStorage.getItem(LAYOUT_KEY) === 'shelf' ? 'shelf' : 'grid';
  } catch {
    return 'grid';
  }
}

// How each show's page was left, for the way back from an episode
const places = new Map();

const pad = (n) => String(n).padStart(2, '0');
const badgeOf = ({ num }) => `EP ${pad(num)}`;
const describeLength = ({ duration }) => (duration > 0 ? formatTime(duration) : 'Full episode');
const titleOf = ({ titleEn, num }) => titleEn || `Episode ${num}`;

function renderSlide(show, episode, { isLead, level }) {
  const { num, title, titleEn, about } = episode;
  return `
    <article class="starter-card hero-slide">
      <button type="button" class="starter-thumb-btn" data-watch="${escapeHtml(episode.videoId)}" aria-label="Watch episode ${num}">
        <img
          class="starter-thumb"
          src="${escapeHtml(thumbnailOf(episode.videoId, 'maxresdefault'))}"
          data-fallback="${escapeHtml(thumbnailOf(episode.videoId))}"
          alt=""
          loading="${isLead ? 'eager' : 'lazy'}"
        />
      </button>
      <div class="starter-body">
        <div class="starter-kicker-row">
          ${titleEn ? `<span class="tag">Episode ${num}</span>` : ''}
          <span class="muted-small">${escapeHtml(describeLength(episode))}</span>
        </div>
        <h3 class="starter-title">${escapeHtml(titleOf(episode))}</h3>
        ${title ? `<p class="video-item-subtitle" lang="zh-CN">${escapeHtml(title)}</p>` : ''}
        ${about ? `<p class="starter-note">${escapeHtml(about)}</p>` : ''}
        ${renderFacts({ level, difficulty: episode.difficulty || show.difficulty })}
        <div class="starter-actions">
          <button type="button" class="btn ${isLead ? 'btn-primary' : 'btn-secondary'}" data-watch="${escapeHtml(episode.videoId)}">
            ${icon('play', 16)}
            <span data-watch-label="${escapeHtml(episode.videoId)}">Watch ${episodeTag(episode)}</span>
          </button>
        </div>
      </div>
    </article>
  `;
}

/** What the show is, in as few lines as it takes. */
function renderAbout(show, level) {
  const { name, hanzi, cast, note, genres, difficulty, contentNote, playlistUrl } = show;
  return `
    <section class="show-about" aria-label="About this show">
      <div class="starter-kicker-row">
        ${isNew(show) ? `<span class="tag tag-accent">New ${formatDay(show.updatedAt)}</span>` : ''}
        <span class="muted-small">${escapeHtml(cast || '')}</span>
        ${
          playlistUrl
            ? `<a class="starter-inline-link" href="${escapeHtml(playlistUrl)}" target="_blank" rel="noopener noreferrer">
                <span>Playlist</span>
                ${icon('external-link', 13)}
              </a>`
            : ''
        }
      </div>
      <h1 class="show-about-name">${escapeHtml(name)} ${hanzi ? `<span class="show-about-hanzi" lang="zh-CN">${escapeHtml(hanzi)}</span>` : ''}</h1>
      ${note ? `<p class="starter-note">${escapeHtml(note)}</p>` : ''}
      <div class="show-about-facts">
        ${renderFacts({ level, difficulty, genres })}
        ${contentNote ? `<span class="content-note">${escapeHtml(contentNote)}</span>` : ''}
      </div>
    </section>`;
}

function renderPage(show, { firstSlide, isBegun, level }) {
  const slides = show.episodes.slice(firstSlide, firstSlide + SLIDES);
  return `
    <div class="show-back-row">
      <button type="button" class="btn btn-ghost btn-sm" data-page="#/">
        ${icon('arrow-left', 15)}
        <span>All shows</span>
      </button>
      <button type="button" class="btn btn-ghost btn-sm" data-open-drawer aria-expanded="false" aria-controls="episode-drawer">
        <span>${show.episodes.length === 1 ? '1 episode' : `All ${show.episodes.length} episodes`}</span>
        ${icon('chevron-right', 15)}
      </button>
    </div>

    ${renderAbout(show, level)}

    <section class="starter-section starter-section-top" aria-label="Featured episodes">
      <div class="section-header">
        <h2 class="section-title">${isBegun ? 'Watch Next' : 'Start Here'}</h2>
        <div class="slider-controls-group" ${slides.length < 2 ? 'hidden' : ''}>
          <span id="hero-slide-index" class="slider-index"></span>
          ${renderArrows('hero', 'featured episode')}
        </div>
      </div>
      <div class="hero-slider-viewport">
        <div id="hero-slider-track" class="hero-slider-track">
          ${slides.map((episode, i) => renderSlide(show, episode, { isLead: i === 0, level })).join('')}
        </div>
        <div class="hero-progress-bar" role="tablist" aria-label="Choose featured slide" ${slides.length < 2 ? 'hidden' : ''}>
          ${slides
            .map(
              (episode, i) =>
                `<button type="button" class="hero-progress-seg" role="tab" aria-label="Slide ${i + 1}: Episode ${episode.num}" data-hero-goto="${i}"></button>`
            )
            .join('')}
        </div>
      </div>
    </section>

    <section class="library-section" aria-label="Episodes">
      <div class="section-header library-header">
        <div class="library-header-left">
          <h2 class="section-title">Episodes</h2>
          <span id="library-count" class="muted-count"></span>
        </div>
        <div class="library-controls">
          <div class="filter-tabs" role="tablist" aria-label="Filter episodes">
            ${Object.entries(FILTERS)
              .map(([id, { label }]) => `<button type="button" class="filter-tab" data-filter="${id}" role="tab">${label}</button>`)
              .join('')}
          </div>
          <div class="layout-switch" role="group" aria-label="How to show the episodes">
            <button type="button" class="icon-btn layout-switch-btn" data-layout="shelf" aria-label="Horizontal shelf view" title="Shelf slider">
              ${icon('gallery-horizontal', 16)}
            </button>
            <button type="button" class="icon-btn layout-switch-btn" data-layout="grid" aria-label="Grid view" title="Full grid">
              ${icon('layout-grid', 16)}
            </button>
          </div>
          <div id="shelf-arrow-group" class="slider-controls-group">
            <span id="shelf-range-label" class="slider-index"></span>
            ${renderArrows('shelf', 'episodes')}
          </div>
        </div>
      </div>
      <div id="video-grid" class="video-shelf"></div>
    </section>

    <section id="phrase-spotlight" class="phrase-spotlight" aria-label="Phrase spotlight" tabindex="-1" hidden></section>
  `;
}

function renderDrawer(show) {
  const { name, hanzi, playlistUrl, episodes } = show;
  return `
    <div class="episode-drawer-head">
      <div>
        <span class="drawer-kicker">Episode Index</span>
        <h3 class="episode-drawer-title">${escapeHtml(name)}</h3>
        <p class="episode-drawer-sub">${hanzi ? `<span lang="zh-CN">${escapeHtml(hanzi)}</span> · ` : ''}${episodes.length === 1 ? '1 episode' : `${episodes.length} episodes`}</p>
      </div>
      <button type="button" id="episode-drawer-close" class="icon-btn" aria-label="Close episode list">
        ${icon('x', 18)}
      </button>
    </div>
    <div class="episode-drawer-list">
      ${episodes
        .map(
          (episode) => `
          <div class="starter-ep-row">
            <span class="starter-ep-num">${badgeOf(episode)}</span>
            <div class="starter-ep-info">
              <span class="starter-ep-title">${escapeHtml(titleOf(episode))}</span>
              ${episode.title ? `<span class="video-item-subtitle" lang="zh-CN">${escapeHtml(episode.title)}</span>` : ''}
              ${episode.about ? `<span class="starter-ep-about">${escapeHtml(episode.about)}</span>` : ''}
              <span class="starter-ep-meta">${escapeHtml([describeLength(episode), describeDifficulty(episode.difficulty)].filter(Boolean).join(' · '))}</span>
            </div>
            <button type="button" class="btn btn-secondary btn-sm starter-ep-btn" data-watch="${escapeHtml(episode.videoId)}" aria-label="Open episode ${episode.num}">
              ${icon('play', 14)}
              <span>Open</span>
            </button>
          </div>`
        )
        .join('')}
    </div>
    ${
      playlistUrl
        ? `<div class="starter-ep-footer">
            <a class="starter-playlist-link" href="${escapeHtml(playlistUrl)}" target="_blank" rel="noopener noreferrer">
              <span>Open the playlist on YouTube</span>
              ${icon('external-link', 14)}
            </a>
          </div>`
        : ''
    }
  `;
}

/** Everything about one show: its episodes, and a few phrases from it. */
export function renderShowView(container, { showId, isReturning = false, onNavigate, onOpenVideo, onAnalyzeVideo }) {
  let destroyed = false;
  let show = null;
  let videos = new Map(); // what is saved on this device, by video
  const place = (isReturning && places.get(showId)) || {};
  let filter = place.filter || 'all';
  let layout = savedLayout();
  let slide = place.slide || 0;
  let level = 0;
  let quizLimit = 15;
  let spotlight = null;
  let chooser = null;
  let releaseDrawerFocus = null;
  const header = renderAppHeader('home', { onNavigate });

  container.innerHTML = `
    <div class="home-shell">
      ${header.html}
      <main class="home-main">
        <div id="show-page"></div>
        ${COLOPHON}
      </main>
      <div id="episode-drawer-backdrop" class="drawer-backdrop" hidden></div>
      <aside id="episode-drawer" class="episode-drawer" aria-label="All episodes" aria-hidden="true" hidden></aside>
    </div>
  `;
  const navCtrl = header.bind(container);
  const find = (selector) => container.querySelector(selector);
  const findAll = (selector) => [...container.querySelectorAll(selector)];
  const drawerEl = find('#episode-drawer');
  const drawerBackdrop = find('#episode-drawer-backdrop');

  // --- Watching ---

  async function watch(videoId) {
    const episode = show.episodes.find((ep) => ep.videoId === videoId);
    chooser?.close();
    chooser = await openModeChooser({
      title: `${show.name} · ${episodeTag(episode)}`,
      subtitle: episode.title,
      onPick: async (isOpen) => {
        await openEpisode({ series: show, episode });
        if (!destroyed && isOpen()) onOpenVideo(videoId);
      },
    });
  }

  /** The episode to go on with: the one begun last, or the one after the last that was watched. */
  function findNext() {
    const seen = show.episodes
      .map((episode, i) => ({ i, video: videos.get(episode.videoId) }))
      .filter(({ video }) => video && (isStarted(video) || video.finishedAt))
      .sort((a, b) => (b.video.updatedAt || 0) - (a.video.updatedAt || 0))[0];
    if (!seen) return 0;
    return Math.min(seen.i + (isFinished(seen.video) ? 1 : 0), show.episodes.length - 1);
  }

  // --- Featured ---

  function showSlide(next, isScrolling = true) {
    const track = find('#hero-slider-track');
    const count = track.children.length;
    slide = Math.max(0, Math.min(count - 1, next));
    find('#hero-slide-index').textContent = `${pad(slide + 1)} / ${pad(count)}`;
    find('#hero-prev-btn').disabled = slide === 0;
    find('#hero-next-btn').disabled = slide === count - 1;
    // The ones out of sight are out of reach for the Tab key too
    [...track.children].forEach((el, i) => {
      el.inert = i !== slide;
    });
    findAll('[data-hero-goto]').forEach((btn, i) => {
      btn.classList.toggle('is-active', i === slide);
      btn.setAttribute('aria-selected', String(i === slide));
    });
    if (isScrolling) glideTo(track, slide * track.clientWidth);
  }

  function updateWatchLabels() {
    for (const label of findAll('[data-watch-label]')) {
      const { videoId, num } = show.episodes.find((ep) => ep.videoId === label.dataset.watchLabel);
      const saved = videos.get(videoId);
      label.textContent =
        saved && isStarted(saved) ? `Continue · ${formatTime(saved.lastPosition)}` : `Watch ${episodeTag({ num })}`;
    }
  }

  // --- Episodes ---

  /** An episode the way it is on this device, or as it would be. */
  function describeEpisode(episode, nextId) {
    const saved = videos.get(episode.videoId);
    return {
      id: episode.videoId,
      title: titleOf(episode),
      subtitle: episode.title,
      about: episode.about,
      difficulty: episode.difficulty,
      level,
      finishedAt: saved?.finishedAt || null,
      badge: badgeOf(episode),
      clipCount: saved?.clipCount || episode.phraseCount,
      // How many there will be is only known once the learner's own pacing is applied
      countLabel: saved?.hasTranscript ? '' : `up to ${countPhrases(Math.min(episode.phraseCount, quizLimit))}`,
      lastPosition: saved?.lastPosition || 0,
      duration: saved?.duration || episode.duration,
      isSaved: Boolean(saved?.hasTranscript),
      isNext: episode.videoId === nextId,
    };
  }

  function renderEpisodes() {
    const grid = find('#video-grid');
    const nextId = show.episodes[findNext()].videoId;
    const shown = show.episodes.map((episode) => describeEpisode(episode, nextId)).filter(FILTERS[filter].has);
    grid.className = layout === 'shelf' ? 'video-shelf' : 'video-grid';
    const total = show.episodes.length === 1 ? '1 episode' : `${show.episodes.length} episodes`;
    find('#library-count').textContent = filter === 'all' ? total : `${shown.length} of ${total}`;
    findAll('[data-filter]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.filter === filter);
      btn.setAttribute('aria-selected', String(btn.dataset.filter === filter));
    });
    findAll('[data-layout]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.layout === layout);
      btn.setAttribute('aria-pressed', String(btn.dataset.layout === layout));
    });
    grid.innerHTML =
      shown.length > 0
        ? shown.map((video) => renderEpisodeCard(video, video)).join('')
        : `<div class="empty-state">
            <div class="empty-hanzi" lang="zh-CN">开始看剧</div>
            <p class="empty-title">Nothing here</p>
            <p class="empty-desc">${FILTERS[filter].empty}</p>
          </div>`;
    window.requestAnimationFrame(updateShelfArrows);
  }

  const stepOf = (grid) => (grid.querySelector('.video-item')?.getBoundingClientRect().width || 330) + 18;

  function moveShelf(cards) {
    const grid = find('#video-grid');
    glideTo(grid, glideTarget(grid) + cards * stepOf(grid));
  }

  function updateShelfArrows() {
    if (destroyed) return;
    const grid = find('#video-grid');
    const total = grid.querySelectorAll('.video-item').length;
    find('#shelf-arrow-group').hidden = layout !== 'shelf' || total === 0;
    find('#shelf-prev-btn').disabled = grid.scrollLeft <= 6;
    find('#shelf-next-btn').disabled = grid.scrollLeft >= grid.scrollWidth - grid.clientWidth - 6;
    const visible = Math.max(1, Math.min(total, Math.floor((grid.clientWidth + 18) / stepOf(grid))));
    const first = Math.max(1, Math.min(total - visible + 1, Math.round(grid.scrollLeft / stepOf(grid)) + 1));
    const last = first + visible - 1;
    find('#shelf-range-label').textContent = first === last ? `${first} / ${total}` : `${first} to ${last} / ${total}`;
  }

  async function refresh() {
    videos = new Map((await listVideosWithClipCounts()).map((video) => [video.id, video]));
    if (destroyed) return;
    renderEpisodes();
    updateWatchLabels();
    navCtrl.refreshDue();
  }

  async function handleCard(action, videoId) {
    if (action === 'open') watch(videoId);
    if (action === 'analyze') onAnalyzeVideo(videoId);
    if (action === 'delete') {
      const episode = show.episodes.find((ep) => ep.videoId === videoId);
      const question = `Remove ${episodeTag(episode)} from this device? Your place in it and its saved phrases go too. You can open it again any time.`;
      if (!window.confirm(question)) return;
      await deleteVideo(videoId);
      await refresh();
    }
  }

  async function watchPhrase({ videoId, lineStart }) {
    // Without a connection the player says what is wrong
    await openEpisode({ series: show, episode: show.episodes.find((ep) => ep.videoId === videoId) }).catch(() => {});
    if (!destroyed) onNavigate(`#/video/${encodeURIComponent(videoId)}?t=${Math.floor(lineStart)}`);
  }

  // --- All episodes ---

  let isDrawerOpen = false;
  let drawerTimer = null;
  function setDrawerOpen(isOpen) {
    if (isDrawerOpen === isOpen) return;
    isDrawerOpen = isOpen;
    window.clearTimeout(drawerTimer);
    drawerEl.setAttribute('aria-hidden', String(!isOpen));
    document.body.classList.toggle('drawer-open', isOpen);
    findAll('[data-open-drawer]').forEach((btn) => btn.setAttribute('aria-expanded', String(isOpen)));
    if (isOpen) {
      drawerEl.hidden = false;
      drawerBackdrop.hidden = false;
      window.requestAnimationFrame(() => drawerEl.classList.toggle('is-open', isDrawerOpen));
      releaseDrawerFocus = holdFocus(drawerEl);
      return;
    }
    drawerEl.classList.remove('is-open');
    drawerBackdrop.hidden = true;
    releaseDrawerFocus?.();
    drawerTimer = window.setTimeout(() => {
      drawerEl.hidden = true;
    }, DRAWER_OUT_MS);
  }

  // --- Events ---

  const clicks = {
    '#hero-prev-btn': () => showSlide(slide - 1),
    '#hero-next-btn': () => showSlide(slide + 1),
    '#shelf-prev-btn': () => moveShelf(-2),
    '#shelf-next-btn': () => moveShelf(2),
    '#episode-drawer-backdrop': () => setDrawerOpen(false),
    '#episode-drawer-close': () => setDrawerOpen(false),
    '[data-open-drawer]': () => setDrawerOpen(true),
    '[data-page]': (el) => onNavigate(el.dataset.page),
    '[data-hero-goto]': (el) => showSlide(Number(el.dataset.heroGoto)),
    '[data-watch]': (el) => watch(el.dataset.watch),
    '[data-filter]': (el) => {
      filter = el.dataset.filter;
      find('#video-grid').scrollLeft = 0;
      renderEpisodes();
    },
    '[data-layout]': (el) => {
      layout = el.dataset.layout;
      try {
        localStorage.setItem(LAYOUT_KEY, layout);
      } catch {
        // Private browsing: it lasts until the page is left
      }
      find('#video-grid').scrollLeft = 0;
      renderEpisodes();
    },
    '#video-grid [data-action]': (el) => handleCard(el.dataset.action, el.closest('[data-video-id]').dataset.videoId),
  };

  function handleClick(e) {
    for (const [selector, run] of Object.entries(clicks)) {
      const el = e.target.closest(selector);
      if (el) return run(el);
    }
  }

  let scrollTimer = null;
  function handleScroll({ target }) {
    if (target.id !== 'video-grid' && target.id !== 'hero-slider-track') return;
    window.clearTimeout(scrollTimer);
    scrollTimer = window.setTimeout(() => {
      if (destroyed) return;
      if (target.id === 'video-grid') updateShelfArrows();
      else showSlide(Math.round(target.scrollLeft / target.clientWidth), false);
    }, 60);
  }

  function handleKeydown(e) {
    if (e.key === 'Escape') setDrawerOpen(false);
  }

  const shell = find('.home-shell');
  shell.addEventListener('click', handleClick);
  shell.addEventListener('scroll', handleScroll, true);
  window.addEventListener('keydown', handleKeydown);
  window.addEventListener('resize', handleResize);
  function handleResize() {
    if (show) updateShelfArrows();
  }

  async function init() {
    show = (await listSeries()).find((series) => series.id === showId) || null;
    if (destroyed) return;
    if (!show) {
      find('#show-page').innerHTML = `
        <div class="empty-state">
          <div class="empty-hanzi" lang="zh-CN">找不到</div>
          <p class="empty-title">This show could not be loaded</p>
          <p class="empty-desc">It may have moved, or you are offline.</p>
          <button type="button" class="btn btn-secondary" data-page="#/">All shows</button>
        </div>`;
      return;
    }
    const [saved, ...settings] = await Promise.all([listVideosWithClipCounts(), getLevel(), getSetting('autoStopCount', 15)]);
    if (destroyed) return;
    videos = new Map(saved.map((video) => [video.id, video]));
    [level, quizLimit] = settings;
    const isBegun = show.episodes.some(({ videoId }) => videos.has(videoId) && (isStarted(videos.get(videoId)) || videos.get(videoId).finishedAt));
    find('#show-page').innerHTML = renderPage(show, { firstSlide: findNext(), isBegun, level });
    // Somebody new to a show gets a taste of it before the list
    find('#show-page').classList.toggle('is-unseen', !show.episodes.some(({ videoId }) => videos.has(videoId)));
    drawerEl.innerHTML = renderDrawer(show);
    showSlide(slide, false);
    if (show.phrases?.length > 0) {
      spotlight = mountSpotlight(find('#phrase-spotlight'), { phrases: show.phrases, start: place.phrase, onWatch: watchPhrase });
    }
    await refresh();
    if (destroyed) return;
    jumpTo(find('#hero-slider-track'), slide * find('#hero-slider-track').clientWidth);
    jumpTo(find('#video-grid'), place.shelfLeft || 0);
    window.scrollTo({ top: place.scrollY || 0, behavior: 'instant' });
  }

  const jumpTo = (el, left) => el.scrollTo({ left, behavior: 'instant' });

  init();

  return {
    destroy() {
      if (show) {
        places.set(showId, { filter, slide, phrase: spotlight?.index(), scrollY: window.scrollY, shelfLeft: find('#video-grid').scrollLeft });
      }
      destroyed = true;
      window.clearTimeout(scrollTimer);
      window.removeEventListener('keydown', handleKeydown);
      window.removeEventListener('resize', handleResize);
      chooser?.close();
      setDrawerOpen(false);
      navCtrl.destroy();
    },
  };
}
