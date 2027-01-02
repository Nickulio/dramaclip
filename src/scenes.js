/** Other scenes that say the same phrase, from public/data/scenes.json. Nobody misses them when it is not there. */
import { episodeTag, findEpisode, listSeries } from './series.js';

const SAME_SCENE_SECONDS = 15;
let scenes = null; // a promise, once somebody asked

async function download() {
  const resp = await fetch('/data/scenes.json', { signal: AbortSignal.timeout(20000) });
  return resp.ok ? resp.json() : {};
}

/** [{ videoId, start, line, english, label }], without the scene that the card itself is from. */
export async function scenesWith({ hanzi, videoId, lineStart, timestamp }) {
  scenes ||= download().catch(() => {
    scenes = null;
    return {};
  });
  const [all, series] = await Promise.all([scenes, listSeries()]);
  const here = lineStart ?? timestamp ?? 0;
  return (all[hanzi] || [])
    .filter(([id, start]) => id !== videoId || Math.abs(start - here) > SAME_SCENE_SECONDS)
    .map(([id, start, line, english]) => {
      const found = findEpisode(series, id); // only an episode of the library can be opened
      return found && { videoId: id, start, line, english, label: `${found.series.name} · ${episodeTag(found.episode)}` };
    })
    .filter(Boolean);
}
