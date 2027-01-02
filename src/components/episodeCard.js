import { describeDifficulty, describeFit } from '../experience.js';
import { icon } from '../icons.js';
import { thumbnailOf } from '../series.js';
import { describeCount } from '../spacing.js';
import { escapeHtml, formatTime } from '../utils.js';

const STARTED_SECONDS = 15;

export const isStarted = (video) => video.lastPosition >= STARTED_SECONDS;
/** Watched to the end, and not begun again since. */
export const isFinished = (video) => Boolean(video.finishedAt) && !(isStarted(video) && video.lastPosition < video.duration - 120);

/** How it suits the learner, how hard it is and what kind of show. Empty for anything the catalogue does not say. */
export function renderFacts({ level = 0, difficulty, genres = [] }) {
  const fit = describeFit(level, difficulty);
  const facts = [describeDifficulty(difficulty), ...genres].filter(Boolean);
  if (!fit && facts.length === 0) return '';
  return `<span class="fact-row">${fit ? `<span class="tag ${fit === 'Good for you' ? 'tag-accent' : ''}">${fit}</span>` : ''}<span class="muted-small">${escapeHtml(facts.join(' · '))}</span></span>`;
}

/**
 * A card on a shelf or in a grid. `video` holds { id, title, subtitle, about, badge, clipCount, lastPosition, duration },
 * with `facts` in place of its length and phrases, and `isNext` for the one to watch now.
 * `isSaved` says whether there is anything on this device to change or remove.
 */
export function renderEpisodeCard(video, { isSaved }) {
  const { id, title, subtitle = '', about = '', badge = '', clipCount, addedCount = 0, lastPosition = 0, duration = 0, facts, isNext = false, level, difficulty } = video;
  const isOver = isFinished(video);
  const resumePercent = isOver
    ? 100
    : isStarted(video) && duration > 30 ? Math.min(100, Math.max(3, Math.round((lastPosition / duration) * 100))) : 0;
  const status = isOver ? 'Watched' : isStarted(video) ? `Resume ${formatTime(lastPosition)}` : '';
  const shownFacts = facts || [duration > 0 ? formatTime(duration) : '', describeCount(clipCount, addedCount)].filter(Boolean).join(' · ');
  return `
    <article class="video-item ${isNext ? 'is-next' : ''}" data-video-id="${escapeHtml(id)}">
      <button type="button" class="video-card-open" data-action="open">
        <div class="video-thumb-wrap">
          <img class="video-thumb" src="${escapeHtml(thumbnailOf(id))}" data-fallback="${escapeHtml(thumbnailOf(id, 'mqdefault'))}" alt="" loading="lazy" />
          ${
            resumePercent > 0
              ? `<div class="video-resume-track" aria-hidden="true"><div class="video-resume-fill" style="width:${resumePercent}%"></div></div>`
              : ''
          }
        </div>
        <div class="video-item-body">
          ${badge ? `<span class="video-badge-row"><span class="ep-folio-badge">${escapeHtml(badge)}</span>${isNext ? '<span class="tag tag-accent">Watch next</span>' : ''}</span>` : ''}
          <h3 class="video-item-title">${escapeHtml(title)}</h3>
          ${subtitle ? `<p class="video-item-subtitle" lang="zh-CN">${escapeHtml(subtitle)}</p>` : ''}
          ${about ? `<p class="video-item-about">${escapeHtml(about)}</p>` : ''}
          ${renderFacts({ level, difficulty })}
          <div class="video-item-meta">
            <span class="video-clip-count">${escapeHtml(shownFacts)}</span>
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
