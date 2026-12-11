import { renderAppHeader } from '../components/appNav.js';
import {
  deleteVideo,
  listVideosWithClipCounts,
  saveVideo,
} from '../db.js';
import { icon } from '../icons.js';
import {
  escapeHtml,
  extractYouTubeId,
  fetchYouTubeTitle,
  formatTime,
} from '../utils.js';

export function renderHomeView(container, { onNavigate, onOpenVideo, onAnalyzeVideo }) {
  let videos = [];
  let isAdding = false;

  const header = renderAppHeader('home', { onNavigate });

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

  function showError(msg) {
    if (!msg) {
      errorEl.hidden = true;
      errorEl.textContent = '';
    } else {
      errorEl.hidden = false;
      errorEl.textContent = msg;
    }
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
            Paste any YouTube cdrama, interview, or Mandarin episode link above. DramaClip fetches Chinese captions, picks key words, and quizzes you as you watch.
          </p>
        </div>
      `;
      return;
    }

    gridEl.innerHTML = videos
      .map((video) => {
        const stopLabel =
          video.clipCount === 1 ? '1 stop' : `${video.clipCount} stops`;
        const subLabel = video.hasTranscript ? 'Subtitles cached' : 'No subtitles';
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

  async function refresh() {
    videos = await listVideosWithClipCounts();
    renderGrid();
    navCtrl.refreshDue();
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (isAdding) return;

    const raw = urlInput.value.trim();
    const videoId = extractYouTubeId(raw);
    if (!videoId) {
      showError('Please paste a valid YouTube link or 11-character video ID.');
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

  refresh();

  return {
    destroy() {
      navCtrl.destroy();
    },
  };
}
