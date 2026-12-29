let ytApiPromise = null;

/**
 * Load the YouTube IFrame Player API script once and resolve with window.YT.
 */
export function loadYouTubeAPI() {
  if (window.YT && window.YT.Player) {
    return Promise.resolve(window.YT);
  }
  if (ytApiPromise) return ytApiPromise;

  ytApiPromise = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      ytApiPromise = null;
      reject(new Error('Timed out loading YouTube IFrame API'));
    }, 12000);

    const prevReady = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      clearTimeout(timeout);
      if (typeof prevReady === 'function') prevReady();
      resolve(window.YT);
    };

    if (!document.querySelector('script[src*="youtube.com/iframe_api"]')) {
      const tag = document.createElement('script');
      tag.src = 'https://www.youtube.com/iframe_api';
      tag.async = true;
      tag.onerror = () => {
        clearTimeout(timeout);
        ytApiPromise = null;
        reject(new Error('Failed to load YouTube IFrame API script'));
      };
      document.head.appendChild(tag);
    }
  });

  return ytApiPromise;
}

export const YT_STATE = {
  UNSTARTED: -1,
  ENDED: 0,
  PLAYING: 1,
  PAUSED: 2,
  BUFFERING: 3,
  CUED: 5,
};

function clampPlaybackRate(rate, fallback = 1) {
  if (rate == null || rate === '' || typeof rate === 'boolean') return fallback;
  const n = Number(rate);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.max(0.5, Math.min(2.0, n));
}

/**
 * Mount a YouTube IFrame Player with iPad-friendly playsinline config.
 */
export async function createYouTubeController(elementId, videoId, callbacks = {}) {
  const YT = await loadYouTubeAPI();

  let player = null;
  let ready = false;
  let desiredCaptions = callbacks.initialEnglishCC !== false;
  let desiredVolume = Math.max(0, Math.min(100, Number(callbacks.initialVolume ?? 100)));
  let desiredMuted = Boolean(callbacks.initialMuted);
  let desiredPlaybackRate = clampPlaybackRate(callbacks.initialPlaybackRate, 1);
  let preferredLang = 'en';

  function applyPlaybackRatePreference(target = player) {
    if (!target || typeof target.setPlaybackRate !== 'function') return;
    try {
      const current = target.getPlaybackRate?.();
      if (Number.isFinite(current) && Math.abs(current - desiredPlaybackRate) < 0.01) {
        return;
      }
      target.setPlaybackRate(desiredPlaybackRate);
    } catch {
      // YouTube player may not expose playback rate control yet
    }
  }

  function applyCaptionsPreference(target = player) {
    if (!target) return;
    try {
      if (!desiredCaptions) {
        try {
          if (typeof target.setOption === 'function') {
            target.setOption('captions', 'track', {});
          }
        } catch {
          // Options may not be ready yet; still attempt to unload caption modules
        }
        target.unloadModule?.('captions');
        target.unloadModule?.('cc');
        return;
      }

      target.loadModule?.('captions');
      if (typeof target.setOption !== 'function') return;

      const tracklist = target.getOption?.('captions', 'tracklist');
      if (Array.isArray(tracklist) && tracklist.length > 0) {
        const match =
          tracklist.find((t) => String(t.languageCode || '').toLowerCase() === preferredLang) ||
          tracklist.find((t) => String(t.languageCode || '').toLowerCase().startsWith(preferredLang)) ||
          tracklist.find((t) => String(t.languageCode || '').toLowerCase().startsWith('en'));
        if (match?.languageCode) {
          target.setOption('captions', 'track', { languageCode: match.languageCode });
          return;
        }
      }
      target.setOption('captions', 'track', { languageCode: preferredLang });
    } catch {
      // YouTube captions module may not be ready yet; retried on onApiChange / PLAYING
    }
  }

  await new Promise((resolve, reject) => {
    try {
      player = new YT.Player(elementId, {
        videoId,
        width: '100%',
        height: '100%',
        playerVars: {
          playsinline: 1,
          fs: 0,
          cc_load_policy: desiredCaptions ? 1 : 0,
          cc_lang_pref: preferredLang,
          rel: 0,
          modestbranding: 1,
          iv_load_policy: 3,
          enablejsapi: 1,
          origin: window.location.origin,
        },
        events: {
          onReady: (event) => {
            ready = true;
            const iframe = event.target.getIframe?.();
            if (iframe) {
              iframe.setAttribute('allow', 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture');
              iframe.setAttribute('playsinline', '1');
            }
            applyCaptionsPreference(event.target);
            applyPlaybackRatePreference(event.target);
            try {
              event.target.setVolume?.(desiredVolume);
              if (desiredMuted) event.target.mute?.();
              else event.target.unMute?.();
            } catch {
              // Non-fatal if browser blocks initial volume control
            }
            callbacks.onReady?.(event);
            resolve();
          },
          onApiChange: (event) => {
            applyCaptionsPreference(event.target);
          },
          onStateChange: (event) => {
            if (event.data === YT_STATE.PLAYING) {
              applyCaptionsPreference(event.target);
              applyPlaybackRatePreference(event.target);
            }
            callbacks.onStateChange?.(event.data, event);
          },
          onError: (event) => {
            callbacks.onError?.(event.data);
          },
        },
      });
    } catch (err) {
      reject(err);
    }
  });

  return {
    isReady: () => ready,
    getCurrentTime() {
      if (!ready || !player?.getCurrentTime) return 0;
      try {
        const t = player.getCurrentTime();
        return Number.isFinite(t) ? t : 0;
      } catch {
        return 0;
      }
    },
    getDuration() {
      if (!ready || !player?.getDuration) return 0;
      try {
        const d = player.getDuration();
        return Number.isFinite(d) ? d : 0;
      } catch {
        return 0;
      }
    },
    getPlayerState() {
      if (!ready || !player?.getPlayerState) return YT_STATE.UNSTARTED;
      try {
        return player.getPlayerState();
      } catch {
        return YT_STATE.UNSTARTED;
      }
    },
    isPlaying() {
      return this.getPlayerState() === YT_STATE.PLAYING;
    },
    play() {
      if (!ready || !player?.playVideo) return;
      try {
        player.playVideo();
      } catch {
        // Ignore transient player teardown errors
      }
    },
    pause() {
      if (!ready || !player?.pauseVideo) return;
      try {
        player.pauseVideo();
      } catch {
        // Ignore transient player teardown errors
      }
    },
    seekTo(seconds, allowSeekAhead = true) {
      if (!ready || !player?.seekTo) return;
      try {
        player.seekTo(Math.max(0, Number(seconds) || 0), allowSeekAhead);
      } catch {
        // Ignore transient player teardown errors
      }
    },
    setCaptionsEnabled(enabled, lang = 'en') {
      desiredCaptions = Boolean(enabled);
      preferredLang = lang || 'en';
      if (ready && player) {
        try {
          applyCaptionsPreference(player);
        } catch {
          // Captions module may not be ready yet; retried on onApiChange / PLAYING
        }
      }
    },
    setVolume(level) {
      desiredVolume = Math.max(0, Math.min(100, Math.round(Number(level) || 0)));
      if (ready && player) {
        try {
          player.setVolume?.(desiredVolume);
        } catch {
          // Ignore transient player error
        }
      }
    },
    setMuted(muted) {
      desiredMuted = Boolean(muted);
      if (ready && player) {
        try {
          if (desiredMuted) player.mute?.();
          else player.unMute?.();
        } catch {
          // Ignore transient player error
        }
      }
    },
    isMuted() {
      try {
        return Boolean(player?.isMuted?.());
      } catch {
        return desiredMuted;
      }
    },
    getVolume() {
      try {
        const v = player?.getVolume?.();
        return Number.isFinite(v) ? v : desiredVolume;
      } catch {
        return desiredVolume;
      }
    },
    setPlaybackRate(rate) {
      desiredPlaybackRate = clampPlaybackRate(rate, desiredPlaybackRate);
      if (ready && player) {
        try {
          player.setPlaybackRate?.(desiredPlaybackRate);
        } catch {
          // Ignore if YT player doesn't expose setPlaybackRate yet
        }
      }
    },
    getPlaybackRate() {
      if (!ready || !player?.getPlaybackRate) return desiredPlaybackRate;
      try {
        const r = player.getPlaybackRate();
        return Number.isFinite(r) ? clampPlaybackRate(r, desiredPlaybackRate) : desiredPlaybackRate;
      } catch {
        return desiredPlaybackRate;
      }
    },
    getAvailableCaptionLanguages() {
      try {
        const list = player?.getOption?.('captions', 'tracklist');
        if (!Array.isArray(list)) return [];
        return list.map((t) => t.languageCode).filter(Boolean);
      } catch {
        return [];
      }
    },
    getVideoTitle() {
      try {
        const data = player?.getVideoData?.();
        return data?.title ? String(data.title).trim() : null;
      } catch {
        return null;
      }
    },
    destroy() {
      ready = false;
      try {
        player?.destroy?.();
      } catch {
        // Ignore teardown errors
      }
      player = null;
    },
  };
}
