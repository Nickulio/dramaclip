import { icon } from '../icons.js';
import { thumbnailOf } from '../series.js';
import { escapeHtml, formatTime } from '../utils.js';

const STARTED_SECONDS = 15;

export const isStarted = (video) => video.lastPosition >= STARTED_SECONDS;
/** Watched to the end, and not begun again since. */
export const isFinished = (video) => Boolean(video.finishedAt) && !(isStarted(video) && video.lastPosition < video.duration - 120);
export const countPhrases = (count) => (count === 1 ? '1 phrase' : `${count} phrases`);

/**
 * A card on a shelf or in a grid. `video` holds { id, title, badge, clipCount, lastPosition, duration, about },
 * and `isSaved` says whether there is anything on this device to change or remove.
 */
export function renderEpisodeCard(video, { isSaved }) {
  const { id, title, subtitle = '', badge = '', clipCount, lastPosition = 0, duration = 0, about } = video;
  const isOver = isFinished(video);
  const resumePercent = isOver
    ? 100
    : isStarted(video) && duration > 30 ? Math.min(100, Math.max(3, Math.round((lastPosition / duration) * 100))) : 0;
  const status = isOver ? 'Watched' : isStarted(video) ? `Resume ${formatTime(lastPosition)}` : '';
  const facts = about || [duration > 0 ? formatTime(duration) : '', countPhrases(clipCount)].filter(Boolean).join(' · ');
  return `
    <article class="video-item" data-video-id="${escapeHtml(id)}">
      <button type="button" class="video-card-open" data-action="open">
        <div class="video-thumb-wrap">
          <img class="video-thumb" src="${escapeHtml(thumbnailOf(id))}" alt="" loading="lazy" />
          ${
            resumePercent > 0
              ? `<div class="video-resume-track" aria-hidden="true"><div class="video-resume-fill" style="width:${resumePercent}%"></div></div>`
              : ''
          }
        </div>
        <div class="video-item-body">
          ${badge ? `<span class="ep-folio-badge">${escapeHtml(badge)}</span>` : ''}
          <h3 class="video-item-title">${escapeHtml(title)}</h3>
          ${subtitle ? `<p class="video-item-subtitle" lang="zh-CN">${escapeHtml(subtitle)}</p>` : ''}
          <div class="video-item-meta">
            <span class="video-clip-count">${escapeHtml(facts)}</span>
            ${status ? `<span class="video-status-line ${clipCount > 0 ? 'video-status-ready' : ''}">${isOver ? icon('check', 14) : ''}${escapeHtml(status)}</span>` : ''}
          </div>
        </div>
      </button>
      ${
        isSaved
          ? `<div class="video-item-actions">
              <button type="button" class="icon-btn" data-action="analyze" aria-label="Pick phrases for ${escapeHtml(title)}" title="Pick phrases">
                ${icon('sliders', 16)}
              </button>
              <button type="button" class="icon-btn icon-btn-danger" data-action="delete" aria-label="Remove ${escapeHtml(title)} from this device" title="Remove from this device">
                ${icon('trash', 16)}
              </button>
            </div>`
          : ''
      }
    </article>
  `;
}

export const COLOPHON = `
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
      <span>R replays a line</span>
      <span class="colophon-sep" aria-hidden="true">·</span>
      <span>Add to Home Screen on iPad</span>
    </div>
  </footer>
`;
