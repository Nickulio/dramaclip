import './styles.css';
import './styles/watch.css';
import './styles/learn.css';
import './styles/discover.css';
import { resetUserProgressForFreshStart } from './db.js';
import { pageOfEpisode } from './series.js';
import { initTheme } from './theme.js';
import { renderAnalyzeView } from './views/analyzeView.js';
import { renderHomeView } from './views/homeView.js';
import { renderPlayerView } from './views/playerView.js';
import { renderReviewView } from './views/reviewView.js';
import { renderSettingsView } from './views/settingsView.js';
import { renderShowView } from './views/showView.js';

const CLIENT_EPOCH_KEY = 'dramaclip-client-epoch';
const CURRENT_CLIENT_EPOCH = 'fresh_start_2026_12_28_v1';

const appRoot = document.getElementById('app');
// Not every episode has every picture. Then the next one on its list takes the place. For a missing picture YouTube
// answers with a small grey one (120 px wide), which counts as loaded
function tryNextPicture({ target }) {
  const [next, ...others] = (target.dataset?.fallback || '').split(' ');
  if (!next) return;
  target.dataset.fallback = others.join(' ');
  target.src = next;
}
appRoot.addEventListener('error', tryNextPicture, true);
appRoot.addEventListener(
  'load',
  (event) => {
    if (event.target.naturalWidth === 120) tryNextPicture(event);
  },
  true
);
let activeView = null;
let newVersionReady = false;
let wasInEpisode = false;
// Each page decides where it starts. The browser would put the scroll position of one page on another.
window.history.scrollRestoration = 'manual';

/** `startAt` opens the episode at another moment than its address says. */
function mountRoute({ startAt = null } = {}) {
  if (newVersionReady) {
    window.location.reload();
    return;
  }
  if (activeView) {
    activeView.destroy?.();
    activeView = null;
  }
  window.scrollTo({ top: 0, behavior: 'instant' });
  const isReturning = wasInEpisode;
  wasInEpisode = /^#\/video\//.test(window.location.hash);

  const rawHash = window.location.hash || '#/';
  const [hashPath, hashQuery = ''] = rawHash.split('?');
  const params = new URLSearchParams(hashQuery);

  const analyzeMatch = hashPath.match(/^#\/video\/([a-zA-Z0-9_-]{11})\/analyze$/);
  const showMatch = hashPath.match(/^#\/show\/([^/]+)$/);
  const videoMatch = hashPath.match(/^#\/video\/([a-zA-Z0-9_-]{11})$/);

  if (analyzeMatch) {
    const videoId = analyzeMatch[1];
    activeView = renderAnalyzeView(appRoot, {
      videoId,
      onBack: () => navigate(pageOfEpisode(videoId)),
      onStartWatching: (id) => navigate(`#/video/${id}`),
    });
  } else if (videoMatch) {
    const videoId = videoMatch[1];
    const tParam = params.get('t');
    const initialTime = tParam !== null && tParam !== '' ? Number(tParam) : null;
    activeView = renderPlayerView(appRoot, {
      videoId,
      initialTime: startAt ?? (Number.isFinite(initialTime) ? initialTime : null),
      onRetry: (time) => mountRoute({ startAt: time }),
      onBack: () => navigate(pageOfEpisode(videoId)),
      onAnalyze: () => navigate(`#/video/${videoId}/analyze`),
    });
  } else if (hashPath === '#/review') {
    activeView = renderReviewView(appRoot, {
      onNavigate: navigate,
      onWatchMoment: (videoId, seconds) => {
        const t = Math.max(0, Math.floor(Number(seconds) || 0));
        navigate(`#/video/${videoId}?t=${t}`);
      },
    });
  } else if (hashPath === '#/settings') {
    activeView = renderSettingsView(appRoot, {
      onNavigate: navigate,
    });
  } else {
    const actions = {
      onNavigate: navigate,
      onOpenVideo: (videoId) => navigate(`#/video/${videoId}`),
      onAnalyzeVideo: (videoId) => navigate(`#/video/${videoId}/analyze`),
    };
    activeView = showMatch
      ? renderShowView(appRoot, { showId: decodeURIComponent(showMatch[1]), isReturning, ...actions })
      : renderHomeView(appRoot, actions);
  }
}

function navigate(hash) {
  if (window.location.hash === hash) {
    mountRoute();
  } else {
    window.location.hash = hash;
  }
}

window.addEventListener('hashchange', () => mountRoute());

async function boot() {
  let needsFreshReset = false;
  try {
    needsFreshReset = localStorage.getItem(CLIENT_EPOCH_KEY) !== CURRENT_CLIENT_EPOCH;
  } catch {
    needsFreshReset = false;
  }

  if (needsFreshReset) {
    try {
      await Promise.race([
        resetUserProgressForFreshStart(),
        new Promise((resolve) => window.setTimeout(resolve, 2500)),
      ]);
      localStorage.setItem(CLIENT_EPOCH_KEY, CURRENT_CLIENT_EPOCH);
    } catch {
      // Non-fatal; continue mounting
    }
  }

  // Theme first: views read it while they render, and its cached value applies synchronously.
  // Neither call waits, so a slow or blocked IndexedDB connection can never leave a blank page.
  initTheme();
  mountRoute();
}

boot();

// A Home Screen app can stay in memory for days. When it comes back to the front, look for a newer
// build and load it at the next screen change, never in the middle of an episode or a quiz.
document.addEventListener('visibilitychange', async () => {
  if (document.hidden || !import.meta.env.PROD) return;
  try {
    const resp = await fetch('/index.html', { cache: 'no-store' });
    if (resp.ok) newVersionReady = !(await resp.text()).includes(new URL(import.meta.url).pathname);
  } catch {
    // Offline: keep using the version that is open
  }
});

// Register Service Worker only in production builds; in local dev, unregister stale SWs so Vite HMR is never shadowed
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    if (import.meta.env.PROD) {
      navigator.serviceWorker.register('/sw.js').catch(() => {
        // Service worker registration may fail on non-HTTPS non-localhost origins
      });
    } else {
      navigator.serviceWorker.getRegistrations().then((regs) => {
        for (const reg of regs) reg.unregister();
      }).catch(() => {});
      if ('caches' in window) {
        caches.keys().then((keys) => {
          for (const k of keys) caches.delete(k);
        }).catch(() => {});
      }
    }
  });
}
