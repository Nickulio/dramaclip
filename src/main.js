import './styles.css';
import { initTheme } from './theme.js';
import { renderAnalyzeView } from './views/analyzeView.js';
import { renderHomeView } from './views/homeView.js';
import { renderPlayerView } from './views/playerView.js';
import { renderReviewView } from './views/reviewView.js';
import { renderSettingsView } from './views/settingsView.js';

const appRoot = document.getElementById('app');
let activeView = null;

function mountRoute() {
  if (activeView) {
    activeView.destroy?.();
    activeView = null;
  }

  const rawHash = window.location.hash || '#/';
  const [hashPath, hashQuery = ''] = rawHash.split('?');
  const params = new URLSearchParams(hashQuery);

  const analyzeMatch = hashPath.match(/^#\/video\/([a-zA-Z0-9_-]{11})\/analyze$/);
  const videoMatch = hashPath.match(/^#\/video\/([a-zA-Z0-9_-]{11})$/);

  if (analyzeMatch) {
    const videoId = analyzeMatch[1];
    activeView = renderAnalyzeView(appRoot, {
      videoId,
      onBack: () => navigate('#/'),
      onStartWatching: (id) => navigate(`#/video/${id}`),
    });
  } else if (videoMatch) {
    const videoId = videoMatch[1];
    const tParam = params.get('t');
    const initialTime = tParam !== null && tParam !== '' ? Number(tParam) : null;
    activeView = renderPlayerView(appRoot, {
      videoId,
      initialTime: Number.isFinite(initialTime) ? initialTime : null,
      onBack: () => navigate('#/'),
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
    activeView = renderHomeView(appRoot, {
      onNavigate: navigate,
      onOpenVideo: (videoId) => navigate(`#/video/${videoId}`),
      onAnalyzeVideo: (videoId) => navigate(`#/video/${videoId}/analyze`),
    });
  }
}

function navigate(hash) {
  if (window.location.hash === hash) {
    mountRoute();
  } else {
    window.location.hash = hash;
  }
}

window.addEventListener('hashchange', mountRoute);

// Mount immediately so a slow or blocked IndexedDB connection can never leave a blank page
mountRoute();
initTheme();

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
