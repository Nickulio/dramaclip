import { renderAppHeader } from '../components/appNav.js';
import { COLOPHON, isFinished, isStarted, renderEpisodeCard, renderFacts } from '../components/episodeCard.js';
import { openModeChooser } from '../components/modeChooser.js';
import { mountSpotlight } from '../components/phraseSpotlight.js';
import { showToast } from '../components/toast.js';
import { deleteVideo, getSetting, listVideosWithClipCounts, setSetting } from '../db.js';
import { CAN_READ } from '../edition.js';
import { applyExperience, EXPERIENCES, HSK_EXPLAINED, recommend } from '../experience.js';
import { icon } from '../icons.js';
import { getLevel, reachOf } from '../level.js';
import { episodeTag, findEpisode, formatDay, isNew, listSeries, openEpisode, pageOfSeries, thumbnailOf } from '../series.js';
import { DEFAULT_GOAL, describeGoal, GOALS, readSummary } from '../studyLog.js';
import { escapeHtml, formatTime } from '../utils.js';

const FILTERS_FROM = 5; // shows. Fewer fit on one screen anyway
const countEpisodes = (count) => (count === 1 ? '1 episode' : `${count} episodes`);

/** The start of the app: pick a show. Its episodes are on a page of their own, see showView. */
export function renderHomeView(container, { onNavigate, onOpenVideo, onAnalyzeVideo }) {
  let destroyed = false;
  let list = [];
  let videos = [];
  let level = 0;
  let chooser = null;
  let spotlight = null;
  const wanted = { genre: '', difficulty: '' };
  const header = renderAppHeader('home', { onNavigate });

  container.innerHTML = `
    <div class="home-shell">
      ${header.html}
      <main class="home-main">
        <section id="intro" class="intro" aria-labelledby="intro-title" hidden></section>

        <section id="continue-section" class="library-section" aria-labelledby="continue-title" hidden>
          <div class="section-header">
            <h2 id="continue-title" class="section-title" tabindex="-1"></h2>
          </div>
          <div id="continue-list" class="continue-list"></div>
        </section>

        <section class="library-section" aria-label="Shows">
          <div class="section-header library-header">
            <div class="library-header-left">
              <h2 class="section-title">Choose a Show</h2>
              <span id="show-count" class="muted-count"></span>
            </div>
            <div id="show-filters" class="show-filters" hidden></div>
          </div>
          <div id="show-list" class="show-list"></div>
        </section>

        <section id="phrase-spotlight" class="phrase-spotlight" aria-label="Phrase spotlight" hidden></section>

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
  const filtersEl = container.querySelector('#show-filters');
  const showListEl = container.querySelector('#show-list');
  const introEl = container.querySelector('#intro');
  const continueSection = container.querySelector('#continue-section');
  const continueTitle = container.querySelector('#continue-title');
  const spotlightEl = container.querySelector('#phrase-spotlight');
  const ownSection = container.querySelector('#own-section');
  const ownGrid = container.querySelector('#own-grid');

  // --- First visit ---

  function renderIntro() {
    introEl.innerHTML = `
      <h1 id="intro-title" class="intro-title">Learn Mandarin from real Chinese dramas</h1>
      <p class="intro-lead">You watch with subtitles you can read, and now and then it pauses on a phrase people really say.</p>
      <h2 id="intro-question" class="intro-question">How much Mandarin do you know?</h2>
      <div class="intro-choices" role="group" aria-labelledby="intro-question">
        ${EXPERIENCES.map(
          ({ id, label, about }) => `
          <button type="button" class="intro-choice" data-experience="${id}">
            <span class="intro-choice-label">${label}</span>
            <span class="muted-small">${about}</span>
          </button>`
        ).join('')}
      </div>
      <div class="intro-foot">
        <p class="muted-small">
          New here? <strong>Pinyin</strong> is Mandarin in letters you can read: <span lang="zh-CN">你好</span> is <span class="intro-pinyin">nǐ hǎo</span>, hello. You see it on the video.
        </p>
        <button type="button" class="btn btn-ghost btn-sm" data-skip-intro>Skip</button>
      </div>`;
    introEl.hidden = false;
  }

  introEl.addEventListener('click', async (e) => {
    const id = e.target.closest('[data-experience]')?.dataset.experience;
    if (!id && !e.target.closest('[data-skip-intro]')) return;
    introEl.querySelectorAll('button').forEach((btn) => (btn.disabled = true));
    try {
      if (id) await applyExperience(id);
      await setSetting('introDone', true);
    } catch {
      showToast('That could not be saved on this device. You can still watch.');
    }
    if (destroyed) return;
    introEl.hidden = true;
    await refresh({ hasAnswered: Boolean(id) });
    if (destroyed) return;
    window.scrollTo({ top: 0, behavior: 'instant' });
    continueTitle.focus({ preventScroll: true });
  });

  // --- Where to go on, or where to start ---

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

  /** The first one is wide and says what the episode is about. */
  function renderContinue({ series, episode, video, why }, isLead) {
    const isBegun = Boolean(video) && isStarted(video);
    const percent = isBegun ? Math.max(3, Math.round((video.lastPosition / (video.duration || episode.duration)) * 100)) : 0;
    const place = isBegun
      ? `${formatTime(video.lastPosition)} of ${formatTime(video.duration || episode.duration)}`
      : why ? formatTime(episode.duration) : 'next up';
    const about = episode.about || series.note;
    return `
      <button type="button" class="continue-card ${isLead ? 'is-lead' : ''}" data-${why ? 'start' : 'continue'}="${escapeHtml(episode.videoId)}" aria-label="${escapeHtml(`${isBegun ? 'Continue' : 'Watch'} ${series.name}, episode ${episode.num}`)}">
        <span class="video-thumb-wrap">
          <img class="video-thumb" src="${escapeHtml(thumbnailOf(episode.videoId))}" data-fallback="${escapeHtml(thumbnailOf(episode.videoId, 'mqdefault'))}" alt="" />
          ${percent ? `<span class="video-resume-track" aria-hidden="true"><span class="video-resume-fill" style="width:${percent}%"></span></span>` : ''}
        </span>
        <span class="continue-body">
          <span class="continue-title">${escapeHtml(series.name)}</span>
          <span class="muted-small">Episode ${episode.num} · ${place}</span>
          ${isLead && episode.titleEn ? `<span class="continue-episode">${escapeHtml(episode.titleEn)}</span>` : ''}
          ${isLead && about ? `<span class="continue-about">${escapeHtml(about)}</span>` : ''}
          ${isLead ? renderFacts({ level, difficulty: episode.difficulty || series.difficulty }) : ''}
          ${why ? `<span class="continue-why">${escapeHtml(why)}</span>` : ''}
          <span class="btn ${isLead ? 'btn-primary' : 'btn-secondary'} btn-sm">${icon('play', 14)}<span>${why ? 'Start watching' : isBegun ? 'Continue' : 'Watch'}</span></span>
        </span>
      </button>`;
  }

  async function renderGoal() {
    const goalEl = container.querySelector('#daily-goal');
    if (!goalEl) return;
    const [goal, { week }] = await Promise.all([getSetting('dailyGoalMinutes', DEFAULT_GOAL), readSummary()]);
    if (destroyed) return;
    const { percent, progress, message } = describeGoal(week.at(-1).seconds, goal);
    goalEl.innerHTML = `
      <h3 class="goal-title">Today</h3>
      <p class="goal-progress">${progress}</p>
      <div class="goal-track" role="progressbar" aria-label="Watched today" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percent}">
        <span style="width:${percent}%"></span>
      </div>
      <p class="muted-small">${message}</p>
      <div class="goal-choice">
        <span class="muted-small" id="goal-label">Minutes a day</span>
        <div class="cc-pos-group" role="group" aria-labelledby="goal-label">
          ${GOALS.map((minutes) => `<button type="button" class="cc-pos-btn ${minutes === goal ? 'is-active' : ''}" data-goal="${minutes}" aria-pressed="${minutes === goal}">${minutes}</button>`).join('')}
        </div>
      </div>`;
  }

  function renderStart(hasAnswered) {
    const continues = findContinues();
    const seen = new Set(videos.filter((video) => isStarted(video) || video.finishedAt).map(({ id }) => id));
    const fresh = list.filter(({ episodes }) => !episodes.some(({ videoId }) => seen.has(videoId)));
    const start = continues.length === 0 && recommend(fresh, level);
    const items = start ? [start] : continues;
    const isGoalShown = seen.size > 0;
    continueSection.hidden = items.length === 0 && !isGoalShown;
    continueTitle.textContent = start ? (seen.size > 0 ? 'Watch Next' : 'Start Here') : 'Continue Watching';
    container.querySelector('#continue-list').innerHTML = `
      ${items[0] ? renderContinue(items[0], true) : ''}
      ${isGoalShown ? '<aside id="daily-goal" class="goal-card" aria-label="Your goal for today"></aside>' : ''}
      ${items.slice(1).map((item) => renderContinue(item, false)).join('')}
      ${hasAnswered && level ? `<p class="muted-small continue-note">Quizzes now fit HSK ${level}${level < 6 ? ` to ${Math.min(6, level + reachOf(level))}` : ''}. ${HSK_EXPLAINED} You can change this in Stats &amp; Settings.</p>` : ''}`;
    renderGoal();
  }

  // --- Shows ---

  function renderShow(series) {
    const { name, hanzi, cast, note, episodes, genres, difficulty, contentNote } = series;
    const [{ videoId }] = episodes;
    const pictures = ['maxresdefault', 'hqdefault', 'mqdefault'].map((size) => thumbnailOf(videoId, size));
    return `
      <article class="show-card">
        <button type="button" class="show-card-open" data-page="${escapeHtml(pageOfSeries(series))}">
          <span class="video-thumb-wrap">
            <img class="video-thumb" src="${escapeHtml(pictures[0])}" data-fallback="${escapeHtml(pictures.slice(1).join(' '))}" alt="" />
          </span>
          <span class="show-card-body">
            <span class="starter-kicker-row">
              ${isNew(series) ? `<span class="tag tag-accent">New ${formatDay(series.updatedAt)}</span>` : ''}
              <span class="muted-small">${escapeHtml([countEpisodes(episodes.length), cast].filter(Boolean).join(' · '))}</span>
            </span>
            <span class="show-card-name">${escapeHtml(name)}</span>
            ${hanzi ? `<span class="show-card-hanzi" lang="zh-CN">${escapeHtml(hanzi)}</span>` : ''}
            ${note ? `<span class="show-card-note">${escapeHtml(note)}</span>` : ''}
            ${renderFacts({ level, difficulty, genres })}
            ${contentNote ? `<span class="content-note">${escapeHtml(contentNote)}</span>` : ''}
            <span class="show-card-cta">See episodes ${icon('arrow-right', 15)}</span>
          </span>
        </button>
      </article>`;
  }

  function renderShows() {
    const shown = list.filter(
      ({ genres = [], difficulty }) =>
        (!wanted.genre || genres.includes(wanted.genre)) && (!wanted.difficulty || difficulty === wanted.difficulty)
    );
    const total = list.length === 1 ? '1 show' : `${list.length} shows`;
    countEl.textContent = shown.length === list.length ? total : `${shown.length} of ${total}`;
    showListEl.innerHTML =
      shown.length > 0
        ? shown.map(renderShow).join('')
        : `<div class="empty-state">
          <div class="empty-hanzi" lang="zh-CN">开始看剧</div>
          <p class="empty-title">${list.length > 0 ? 'No show is like that yet' : 'The shows could not be loaded'}</p>
          <p class="empty-desc">${list.length > 0 ? 'Choose another genre or difficulty.' : 'Check your connection and open Dramaclip again.'}</p>
        </div>`;
  }

  function renderFilters() {
    if (filtersEl.childElementCount > 0) return; // what was picked stays
    const genres = [...new Set(list.flatMap((series) => series.genres || []))].sort();
    const difficulties = ['Easier', 'Medium', 'Harder'].filter((name) => list.some(({ difficulty }) => difficulty === name));
    const select = (key, label, all, names) =>
      names.length > 1
        ? `<select class="text-input deck-select" data-show-filter="${key}" aria-label="${label}">
            <option value="">${all}</option>
            ${names.map((name) => `<option>${escapeHtml(name)}</option>`).join('')}
          </select>`
        : '';
    filtersEl.hidden = list.length < FILTERS_FROM;
    filtersEl.innerHTML =
      select('genre', 'Genre', 'Every genre', genres) + select('difficulty', 'Difficulty', 'Every difficulty', difficulties);
  }

  // --- Phrase of the moment ---

  async function renderSpotlight() {
    if (spotlight) return;
    const perShow = list.map((series) => (series.phrases || []).map((phrase) => ({ ...phrase, showName: series.name })));
    const longest = Math.max(0, ...perShow.map((phrases) => phrases.length));
    const phrases = Array.from({ length: longest }, (_, i) => perShow.map((all) => all[i])).flat().filter(Boolean);
    if (phrases.length === 0) return;
    spotlight = mountSpotlight(spotlightEl, {
      phrases,
      start: Math.floor(Math.random() * phrases.length),
      onWatch: async ({ videoId, lineStart }) => {
        // Without a connection the player says what is wrong
        await openEpisode(findEpisode(list, videoId)).catch(() => {});
        if (!destroyed) onNavigate(`#/video/${encodeURIComponent(videoId)}?t=${Math.floor(lineStart)}`);
      },
    });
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
            facts: v.clipCount > 0 ? '' : v.hasTranscript ? 'Subtitles ready, pick phrases' : 'No subtitles yet',
          },
          { isSaved: true }
        )
      )
      .join('');
  }

  async function refresh({ hasAnswered = false } = {}) {
    let isIntroDone;
    [list, videos, level, isIntroDone] = await Promise.all([
      listSeries(),
      listVideosWithClipCounts(),
      getLevel(),
      getSetting('introDone', false),
    ]);
    if (destroyed) return;
    renderFilters();
    renderShows();
    renderOwn();
    // The rest can wait until the question is out of the way
    if (list.length > 0 && videos.length === 0 && !isIntroDone && !hasAnswered) {
      renderIntro();
    } else {
      renderStart(hasAnswered);
      renderSpotlight();
    }
    navCtrl.refreshDue();
  }

  async function watch(videoId) {
    const found = findEpisode(list, videoId);
    chooser?.close();
    chooser = await openModeChooser({
      title: found ? `${found.series.name} · ${episodeTag(found.episode)}` : videos.find((v) => v.id === videoId)?.title || '',
      subtitle: found?.episode.titleEn,
      onPick: async (isOpen) => {
        if (found) await openEpisode(found);
        if (!destroyed && isOpen()) onOpenVideo(videoId);
      },
    });
  }

  /** Right into the first episode. How to watch came with the answer, and can be changed while watching. */
  async function startWatching(card) {
    const label = card.querySelector('.btn span');
    card.disabled = true;
    label.textContent = 'Getting the episode…';
    try {
      await openEpisode(findEpisode(list, card.dataset.start));
      if (!destroyed) onOpenVideo(card.dataset.start);
    } catch {
      showToast("Couldn't get this episode. Check your connection and try again.");
      card.disabled = false;
      label.textContent = 'Start watching';
    }
  }

  showListEl.addEventListener('click', (e) => {
    const page = e.target.closest('[data-page]')?.dataset.page;
    if (page) onNavigate(page);
  });

  filtersEl.addEventListener('change', ({ target }) => {
    wanted[target.dataset.showFilter] = target.value;
    renderShows();
  });

  continueSection.addEventListener('click', async (e) => {
    const goal = e.target.closest('[data-goal]')?.dataset.goal;
    if (goal) {
      await setSetting('dailyGoalMinutes', Number(goal)).catch(() => showToast('That could not be saved on this device.'));
      await renderGoal();
      container.querySelector(`[data-goal="${goal}"]`)?.focus();
      return;
    }
    const start = e.target.closest('[data-start]');
    if (start) startWatching(start);
    const card = e.target.closest('[data-continue]');
    if (card) watch(card.dataset.continue);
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
