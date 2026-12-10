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

/**
 * Mount a YouTube IFrame Player with iPad-friendly playsinline config.
 */
export async function createYouTubeController(elementId, videoId, callbacks = {}) {
  const YT = await loadYouTubeAPI();

  let player = null;
  let ready = false;

  await new Promise((resolve, reject) => {
    try {
      player = new YT.Player(elementId, {
        videoId,
        width: '100%',
        height: '100%',
        playerVars: {
          playsinline: 1,
          fs: 0,
          cc_load_policy: 0,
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
            // Suppress YouTube's built-in CC overlay (e.g. English CC) so it doesn't clutter the video
            try {
              event.target.unloadModule?.('captions');
              event.target.unloadModule?.('cc');
            } catch {
              // Ignore if captions module is not loaded
            }
            callbacks.onReady?.(event);
            resolve();
          },
          onApiChange: (event) => {
            try {
              event.target.unloadModule?.('captions');
              event.target.unloadModule?.('cc');
            } catch {
              // Ignore
            }
          },
          onStateChange: (event) => {
            if (event.data === YT_STATE.PLAYING) {
              try {
                event.target.unloadModule?.('captions');
                event.target.unloadModule?.('cc');
              } catch {
                // Ignore
              }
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
      const t = player.getCurrentTime();
      return Number.isFinite(t) ? t : 0;
    },
    getDuration() {
      if (!ready || !player?.getDuration) return 0;
      const d = player.getDuration();
      return Number.isFinite(d) ? d : 0;
    },
    getPlayerState() {
      if (!ready || !player?.getPlayerState) return YT_STATE.UNSTARTED;
      return player.getPlayerState();
    },
    isPlaying() {
      return this.getPlayerState() === YT_STATE.PLAYING;
    },
    play() {
      if (ready && player?.playVideo) player.playVideo();
    },
    pause() {
      if (ready && player?.pauseVideo) player.pauseVideo();
    },
    seekTo(seconds, allowSeekAhead = true) {
      if (ready && player?.seekTo) {
        player.seekTo(Math.max(0, Number(seconds) || 0), allowSeekAhead);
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
