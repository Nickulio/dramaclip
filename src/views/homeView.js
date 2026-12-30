import { renderAppHeader } from '../components/appNav.js';
import { COLOPHON, isStarted, renderEpisodeCard } from '../components/episodeCard.js';
import { openModeChooser } from '../components/modeChooser.js';
import { deleteVideo, listVideosWithClipCounts } from '../db.js';
import { CAN_READ } from '../edition.js';
import { icon } from '../icons.js';
import { episodeTag, findEpisode, isNew, listSeries, openEpisode, pageOfSeries, thumbnailOf } from '../series.js';
import { escapeHtml, formatTime } from '../utils.js';

const countEpisodes = (count) => (count === 1 ? '1 episode' : `${count} episodes`);

/** The start of the app: pick a show. Its episodes are on a page of their own, see showView. */
export function renderHomeView(container, { onNavigate, onOpenVideo, onAnalyzeVideo }) {
  let destroyed = false;
  let list = [];
  let videos = [];
  let chooser = null;
  const header = renderAppHeader('home', { onNavigate });

  container.innerHTML = `
    <div class="home-shell">
      ${header.html}
      <main class="home-main">
        <section class="library-section" aria-label="Shows">
          <div class="section-header library-header">
            <div class="library-header-left">
              <h2 class="section-title">Choose a Show</h2>
              <span id="show-count" class="muted-count"></span>
            </div>
          </div>
          <div id="show-list" class="show-list"></div>
        </section>

        <section id="own-section" class="library-section" aria-label="Your episodes" hidden>
          <div class="section-header">
            <h2 class="section-title">Your Episodes</h2>
          </div>
          <div id="own-grid" class="video-grid"></div>
        </section>
        ${COLOPHON}
      </main>
    </div>
  `;

  const navCtrl = header.bind(container);
  const countEl = container.querySelector('#show-count');
  const showListEl = container.querySelector('#show-list');
  const ownSection = container.querySelector('#own-section');
  const ownGrid = container.querySelector('#own-grid');

  /** The episode of this show that was watched last and is not over yet. */
  function findUnfinished(series) {
    const started = videos
      .map((video) => ({ video, episode: series.episodes.find((ep) => ep.videoId === video.id) }))
      .filter(({ video, episode }) => episode && isStarted(video) && !(video.lastPosition > episode.duration - 60));
    return started.sort((a, b) => (b.video.updatedAt || 0) - (a.video.updatedAt || 0))[0] || null;
  }

  const describeProgress = ({ video, episode }) => `Continue ${episodeTag(episode)} · ${formatTime(video.lastPosition)}`;

  function renderLeadShow(series) {
    const { name, hanzi, cast, note, episodes } = series;
    const [{ videoId }] = episodes;
    const unfinished = findUnfinished(series);
    const page = escapeHtml(pageOfSeries(series));
    return `
      <article class="starter-card show-lead">
        <button type="button" class="starter-thumb-btn" data-page="${page}" aria-label="Open ${escapeHtml(name)}">
          <img
            class="starter-thumb"
            src="${escapeHtml(thumbnailOf(videoId, 'maxresdefault'))}"
            onerror="this.onerror=null;this.src='${escapeHtml(thumbnailOf(videoId))}';"
            alt=""
          />
        </button>
        <div class="starter-body">
          <div class="starter-kicker-row">
            ${isNew(series) ? '<span class="tag tag-accent">New episodes</span>' : ''}
            <span class="muted-small">${escapeHtml([countEpisodes(episodes.length), cast].filter(Boolean).join(' · '))}</span>
          </div>
          <h3 class="starter-hanzi" ${hanzi ? 'lang="zh-CN"' : ''}>${escapeHtml(hanzi || name)}</h3>
          ${hanzi ? `<p class="starter-english">${escapeHtml(name)}</p>` : ''}
          ${note ? `<p class="starter-note">${escapeHtml(note)}</p>` : ''}
          <div class="starter-actions">
            <button type="button" class="btn btn-primary" data-page="${page}">
              <span>Choose an episode</span>
              ${icon('arrow-right', 16)}
            </button>
            ${
              unfinished
                ? `<button type="button" class="btn btn-secondary" data-continue="${escapeHtml(unfinished.video.id)}">
                    ${icon('play', 15)}
                    <span>${escapeHtml(describeProgress(unfinished))}</span>
                  </button>`
                : ''
            }
          </div>
        </div>
      </article>
    `;
  }

  function renderShow(series) {
    const { name, hanzi, episodes } = series;
    const unfinished = findUnfinished(series);
    return `
      <article class="video-item">
        <button type="button" class="video-card-open" data-page="${escapeHtml(pageOfSeries(series))}">
          <div class="video-thumb-wrap">
            <img class="video-thumb" src="${escapeHtml(thumbnailOf(episodes[0].videoId))}" alt="" loading="lazy" />
          </div>
          <div class="video-item-body">
            <h3 class="show-hanzi" ${hanzi ? 'lang="zh-CN"' : ''}>${escapeHtml(hanzi || name)}</h3>
            ${hanzi ? `<p class="show-name">${escapeHtml(name)}</p>` : ''}
            <p class="show-meta">
              ${isNew(series) ? '<span class="tag tag-accent">New</span>' : ''}
              <span>${escapeHtml(unfinished ? describeProgress(unfinished) : countEpisodes(episodes.length))}</span>
            </p>
          </div>
        </button>
      </article>
    `;
  }

  /** Episodes that are not part of a show: added by the learner, before or in the owner's own copy. */
  function renderOwn() {
    const own = videos.filter(
      (v) => !findEpisode(list, v.id) && (CAN_READ || v.hasTranscript || v.clipCount > 0 || isStarted(v))
    );
    ownSection.hidden = own.length === 0;
    ownGrid.innerHTML = own
      .map((v) =>
        renderEpisodeCard(
          {
            ...v,
            title: String(v.title || '').replace(/\s*—\s*/g, ' · '),
            about: v.clipCount > 0 ? '' : v.hasTranscript ? 'Subtitles ready, pick phrases' : 'No subtitles yet',
          },
          { isSaved: true }
        )
      )
      .join('');
  }

  async function refresh() {
    [list, videos] = await Promise.all([listSeries(), listVideosWithClipCounts()]);
    if (destroyed) return;
    const [lead, ...others] = list;
    countEl.textContent = list.length === 1 ? '1 show' : `${list.length} shows`;
    showListEl.innerHTML = lead
      ? `${renderLeadShow(lead)}${others.length > 0 ? `<div class="video-grid">${others.map(renderShow).join('')}</div>` : ''}`
      : `<div class="empty-state">
          <div class="empty-hanzi" lang="zh-CN">开始看剧</div>
          <p class="empty-title">The shows could not be loaded</p>
          <p class="empty-desc">Check your connection and open Dramaclip again.</p>
        </div>`;
    renderOwn();
    navCtrl.refreshDue();
  }

  async function watch(videoId) {
    const found = findEpisode(list, videoId);
    chooser?.close();
    chooser = await openModeChooser({
      title: found ? `${found.series.name} · ${episodeTag(found.episode)}` : videos.find((v) => v.id === videoId)?.title || '',
      subtitle: found?.episode.title,
      onPick: async (isOpen) => {
        if (found) await openEpisode(found);
        if (!destroyed && isOpen()) onOpenVideo(videoId);
      },
    });
  }

  showListEl.addEventListener('click', (e) => {
    const continueBtn = e.target.closest('[data-continue]');
    if (continueBtn) watch(continueBtn.dataset.continue);
    else {
      const page = e.target.closest('[data-page]')?.dataset.page;
      if (page) onNavigate(page);
    }
  });

  ownGrid.addEventListener('click', async (e) => {
    const action = e.target.closest('[data-action]')?.dataset.action;
    if (!action) return;
    const { videoId } = e.target.closest('[data-video-id]').dataset;
    if (action === 'open') watch(videoId);
    if (action === 'analyze') onAnalyzeVideo(videoId);
    if (action === 'delete') {
      const { title } = videos.find((v) => v.id === videoId);
      if (!window.confirm(`Remove "${title}" and its saved phrases from your notebook?`)) return;
      await deleteVideo(videoId);
      await refresh();
    }
  });

  refresh();

  return {
    destroy() {
      destroyed = true;
      chooser?.close();
      navCtrl.destroy();
    },
  };
}
