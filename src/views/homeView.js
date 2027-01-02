import { renderAppHeader } from '../components/appNav.js';
import { COLOPHON, isFinished, isStarted, renderEpisodeCard } from '../components/episodeCard.js';
import { openModeChooser } from '../components/modeChooser.js';
import { deleteVideo, listVideosWithClipCounts, markTranscriptsStale, setSetting } from '../db.js';
import { CAN_READ } from '../edition.js';
import { icon } from '../icons.js';
import { getLevel, LEVELS } from '../level.js';
import { episodeTag, findEpisode, formatDay, isNew, listSeries, openEpisode, pageOfSeries, thumbnailOf } from '../series.js';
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
        <section id="intro" class="intro" aria-label="How it works" hidden></section>

        <section id="continue-section" class="library-section" aria-label="Continue watching" hidden>
          <div class="section-header">
            <h2 class="section-title">Continue Watching</h2>
          </div>
          <div id="continue-list" class="continue-list"></div>
        </section>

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
  const introEl = container.querySelector('#intro');
  const continueSection = container.querySelector('#continue-section');
  const ownSection = container.querySelector('#own-section');
  const ownGrid = container.querySelector('#own-grid');

  /** What was begun in any show, the latest first. An episode that is over gives way to the next one. */
  function findContinues() {
    const byId = new Map(videos.map((video) => [video.id, video]));
    return list
      .map((series) => {
        const last = series.episodes
          .map((episode, i) => ({ i, video: byId.get(episode.videoId) }))
          .filter(({ video }) => video && (isStarted(video) || video.finishedAt))
          .sort((a, b) => (b.video.updatedAt || 0) - (a.video.updatedAt || 0))[0];
        if (!last) return null;
        const episode = series.episodes[last.i + (isFinished(last.video) ? 1 : 0)];
        return episode && { series, episode, video: byId.get(episode.videoId), at: last.video.updatedAt || 0 };
      })
      .filter(Boolean)
      .sort((a, b) => b.at - a.at)
      .slice(0, 3);
  }

  function renderContinue({ series, episode, video }, isFirst) {
    const isBegun = Boolean(video) && isStarted(video);
    const percent = isBegun ? Math.max(3, Math.round((video.lastPosition / (video.duration || episode.duration)) * 100)) : 0;
    return `
      <button type="button" class="continue-card" data-continue="${escapeHtml(episode.videoId)}">
        <span class="video-thumb-wrap">
          <img class="video-thumb" src="${escapeHtml(thumbnailOf(episode.videoId))}" alt="" />
          ${percent ? `<span class="video-resume-track" aria-hidden="true"><span class="video-resume-fill" style="width:${percent}%"></span></span>` : ''}
        </span>
        <span class="continue-body">
          <span class="continue-title">${escapeHtml(series.name)}</span>
          <span class="muted-small">Episode ${episode.num}${isBegun ? ` · ${formatTime(video.lastPosition)} of ${formatTime(video.duration || episode.duration)}` : ' · next up'}</span>
          <span class="btn ${isFirst ? 'btn-primary' : 'btn-secondary'} btn-sm">${icon('play', 14)}<span>${isBegun ? 'Continue' : 'Watch'}</span></span>
        </span>
      </button>`;
  }

  function renderShow(series) {
    const { name, hanzi, cast, note, episodes } = series;
    const [{ videoId }] = episodes;
    return `
      <article class="show-card">
        <button type="button" class="show-card-open" data-page="${escapeHtml(pageOfSeries(series))}">
          <span class="video-thumb-wrap">
            <img
              class="video-thumb"
              src="${escapeHtml(thumbnailOf(videoId, 'maxresdefault'))}"
              data-fallback="${escapeHtml(thumbnailOf(videoId))}"
              alt=""
            />
          </span>
          <span class="show-card-body">
            <span class="starter-kicker-row">
              ${isNew(series) ? `<span class="tag tag-accent">New ${formatDay(series.updatedAt)}</span>` : ''}
              <span class="muted-small">${escapeHtml([countEpisodes(episodes.length), cast].filter(Boolean).join(' · '))}</span>
            </span>
            <span class="show-card-hanzi" ${hanzi ? 'lang="zh-CN"' : ''}>${escapeHtml(hanzi || name)}</span>
            ${hanzi ? `<span class="show-card-name">${escapeHtml(name)}</span>` : ''}
            ${note ? `<span class="show-card-note">${escapeHtml(note)}</span>` : ''}
            <span class="show-card-cta">See episodes ${icon('arrow-right', 15)}</span>
          </span>
        </button>
      </article>`;
  }

  /** For somebody who has never watched anything here. */
  function renderIntro() {
    return `
      <div class="intro-text">
        <h2 class="intro-title">Learn Mandarin from real Chinese dramas</h2>
        <ol class="intro-steps">
          <li><strong>Watch.</strong> Pick a show. Pinyin and English are already there.</li>
          <li><strong>Guess.</strong> Every few minutes it pauses on a phrase people really say.</li>
          <li><strong>Remember.</strong> What you miss comes back in Review, right before you forget it.</li>
        </ol>
      </div>
      <div class="intro-level">
        <label class="settings-label" for="intro-level-select">How much Chinese do you know?</label>
        <select id="intro-level-select" class="text-input">
          ${LEVELS.map(({ level, label }) => `<option value="${level}">${level ? label : 'Not sure, show me everything'}</option>`).join('')}
        </select>
        <p class="muted-small">Quizzes will fit that level. You can change it in Settings.</p>
      </div>`;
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
    const continues = findContinues();
    continueSection.hidden = continues.length === 0;
    container.querySelector('#continue-list').innerHTML = continues.map((item, i) => renderContinue(item, i === 0)).join('');
    const isNewcomer = list.length > 0 && !videos.some((video) => isStarted(video) || video.finishedAt);
    if (isNewcomer && introEl.hidden) {
      introEl.innerHTML = renderIntro();
      introEl.querySelector('select').value = String(await getLevel());
    }
    introEl.hidden = !isNewcomer;
    countEl.textContent = list.length === 1 ? '1 show' : `${list.length} shows`;
    showListEl.innerHTML =
      list.length > 0
        ? list.map(renderShow).join('')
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
    const page = e.target.closest('[data-page]')?.dataset.page;
    if (page) onNavigate(page);
  });

  continueSection.addEventListener('click', (e) => {
    const card = e.target.closest('[data-continue]');
    if (card) watch(card.dataset.continue);
  });

  introEl.addEventListener('change', async (e) => {
    await setSetting('hskLevel', Number(e.target.value));
    await markTranscriptsStale();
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
