import { renderAppHeader } from '../components/appNav.js';
import {
  deleteVideo,
  listVideosWithClipCounts,
  saveVideo,
} from '../db.js';
import { icon } from '../icons.js';
import { STARTER_SERIES } from '../starter.js';
import {
  escapeHtml,
  extractYouTubeId,
  fetchYouTubeTitle,
  formatTime,
} from '../utils.js';

export function renderHomeView(container, { onNavigate, onOpenVideo, onAnalyzeVideo }) {
  let videos = [];
  let isAdding = false;
  let episodesOpen = false;

  const header = renderAppHeader('home', { onNavigate });
  const firstEpisode = STARTER_SERIES.episodes[0];

  container.innerHTML = `
    <div class="home-shell">
      ${header.html}

      <main class="home-main">
        <section class="add-video-bar" aria-label="Add YouTube video">
          <form id="add-video-form" class="add-video-form" novalidate>
            <label class="add-video-label" for="yt-url-input">Add a YouTube episode or clip</label>
            <div class="add-video-inputs">
              <input
                id="yt-url-input"
                name="url"
                type="text"
                class="text-input input-lg"
                placeholder="Paste a YouTube URL or 11-character video ID"
                autocomplete="off"
                autocorrect="off"
                autocapitalize="off"
                spellcheck="false"
                enterkeyhint="go"
              />
              <button type="submit" id="add-video-btn" class="btn btn-primary btn-lg">
                ${icon('plus', 18)}
                <span>Add &amp; Analyze</span>
              </button>
            </div>
            <p id="add-video-error" class="form-error" role="alert" hidden></p>
          </form>
        </section>

        <section class="library-section" aria-label="Saved videos">
          <div class="section-header">
            <h2 class="section-title">Library</h2>
            <span id="library-count" class="muted-count"></span>
          </div>
          <div id="video-grid" class="video-grid"></div>
        </section>

        <section class="starter-section" aria-label="Starter recommendation">
          <div class="section-header">
            <h2 class="section-title">Starter Recommendation</h2>
            <span class="muted-count">${STARTER_SERIES.totalEpisodes}-episode playlist</span>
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
                      <span class="starter-ep-meta">${ep.duration ? escapeHtml(ep.duration) : 'Full episode'}</span>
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
              <span class="muted-small">Episodes 16–${STARTER_SERIES.totalEpisodes} are on the YouTube playlist — copy any episode URL and paste it above.</span>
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
      </main>
    </div>
  `;

  const navCtrl = header.bind(container);

  const form = container.querySelector('#add-video-form');
  const urlInput = container.querySelector('#yt-url-input');
  const addBtn = container.querySelector('#add-video-btn');
  const errorEl = container.querySelector('#add-video-error');
  const gridEl = container.querySelector('#video-grid');
  const countEl = container.querySelector('#library-count');
  const starterSection = container.querySelector('.starter-section');
  const starterEp1Label = container.querySelector('#starter-ep1-label');
  const toggleEpsBtn = container.querySelector('#starter-toggle-eps');
  const episodeListEl = container.querySelector('#starter-episode-list');

  function showError(msg) {
    if (!msg) {
      errorEl.hidden = true;
      errorEl.textContent = '';
    } else {
      errorEl.hidden = false;
      errorEl.textContent = msg;
    }
  }

  function updateStarterStates() {
    const savedIds = new Set(videos.map((v) => v.id));
    if (starterEp1Label) {
      starterEp1Label.textContent = savedIds.has(firstEpisode.id)
        ? 'Open Episode 1'
        : 'Try Episode 1';
    }
    episodeListEl.querySelectorAll('.starter-ep-row').forEach((row) => {
      const id = row.dataset.epId;
      const btn = row.querySelector('.starter-ep-btn');
      if (!btn) return;
      if (savedIds.has(id)) {
        btn.innerHTML = `${icon('play', 14)}<span>Open</span>`;
      } else {
        btn.innerHTML = `${icon('plus', 14)}<span>Add</span>`;
      }
    });
  }

  function renderGrid() {
    countEl.textContent =
      videos.length === 1 ? '1 video' : `${videos.length} videos`;

    if (videos.length === 0) {
      gridEl.innerHTML = `
        <div class="empty-state">
          <div class="empty-hanzi" lang="zh-CN">开始看剧</div>
          <p class="empty-title">Your notebook is empty</p>
          <p class="empty-desc">
            Paste any YouTube cdrama link above, or start right away with the recommended series below.
          </p>
        </div>
      `;
    } else {
      gridEl.innerHTML = videos
        .map((video) => {
          const stopLabel =
            video.clipCount === 1 ? '1 stop' : `${video.clipCount} stops`;
          const subLabel = !video.hasTranscript
            ? 'No subtitles'
            : video.transcriptSource === 'gemini-ocr'
              ? 'Burned-in subs'
              : 'Subtitles cached';
          const resumeLabel =
            video.lastPosition >= 15 ? `Resume ${formatTime(video.lastPosition)}` : null;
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
                  <h3 class="video-item-title">${escapeHtml(video.title)}</h3>
                  <div class="video-item-meta">
                    <span class="video-clip-count">${escapeHtml(stopLabel)}</span>
                    <span aria-hidden="true">·</span>
                    <span>${escapeHtml(resumeLabel || subLabel)}</span>
                  </div>
                </div>
              </button>
              <div class="video-item-actions">
                <button
                  type="button"
                  class="icon-btn"
                  data-action="analyze"
                  data-video-id="${escapeHtml(video.id)}"
                  aria-label="Analyze or edit word list for ${escapeHtml(video.title)}"
                  title="Analyze / preview words"
                >
                  ${icon('sliders', 16)}
                </button>
                <button
                  type="button"
                  class="icon-btn icon-btn-danger"
                  data-action="delete"
                  data-video-id="${escapeHtml(video.id)}"
                  aria-label="Remove ${escapeHtml(video.title)}"
                  title="Delete video"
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
    renderGrid();
    navCtrl.refreshDue();
  }

  async function openOrAddStarterEpisode(videoId) {
    const ep = STARTER_SERIES.episodes.find((e) => e.id === videoId);
    if (!ep) return;
    const existing = videos.find((v) => v.id === videoId);
    if (existing) {
      onOpenVideo(existing.id);
      return;
    }

    const saved = await saveVideo({
      id: ep.id,
      title: `${ep.title} — ${ep.subtitle}`,
      thumbnailUrl: `https://img.youtube.com/vi/${ep.id}/hqdefault.jpg`,
    });
    await refresh();
    (onAnalyzeVideo || onOpenVideo)(saved.id);
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (isAdding) return;

    const raw = urlInput.value.trim();
    const videoId = extractYouTubeId(raw);
    if (!videoId) {
      if (raw.includes('playlist?list=') || raw.includes('list=PL')) {
        showError('Paste an individual episode URL from that playlist (single YouTube video link or 11-character ID).');
      } else {
        showError('Please paste a valid YouTube link or 11-character video ID.');
      }
      urlInput.focus();
      return;
    }

    showError('');
    isAdding = true;
    addBtn.disabled = true;
    addBtn.innerHTML = '<span>Adding…</span>';

    try {
      const fetchedTitle = await fetchYouTubeTitle(videoId);
      const saved = await saveVideo({
        id: videoId,
        title: fetchedTitle || `YouTube Video (${videoId})`,
        thumbnailUrl: `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`,
      });
      urlInput.value = '';
      await refresh();
      (onAnalyzeVideo || onOpenVideo)(saved.id);
    } catch (err) {
      showError(err?.message || 'Could not save video. Please try again.');
    } finally {
      isAdding = false;
      addBtn.disabled = false;
      addBtn.innerHTML = `${icon('plus', 18)}<span>Add &amp; Analyze</span>`;
    }
  });

  gridEl.addEventListener('click', async (e) => {
    const deleteBtn = e.target.closest('[data-action="delete"]');
    if (deleteBtn) {
      e.stopPropagation();
      const videoId = deleteBtn.dataset.videoId;
      const target = videos.find((v) => v.id === videoId);
      const confirmed = window.confirm(
        `Remove "${target?.title || videoId}" and all of its clips?`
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

  refresh();

  return {
    destroy() {
      navCtrl.destroy();
    },
  };
}
