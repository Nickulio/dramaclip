/** Finished series: read, timed and given their phrases beforehand by scripts/add-series.mjs. */
import { fitStops, getLevel } from './level.js';
import { spaceOut } from './pacing.js';
import {
  getKnownWordsSet,
  getSetting,
  getTranscript,
  getVideo,
  replaceAutoClipsForVideo,
  saveTranscript,
  saveVideo,
  setSetting,
  upgradeEpisodeTiming,
} from './db.js';

const CATALOG_KEY = 'seriesCatalog';
const KEEP_MS = 5 * 60 * 1000;
const NEW_DAYS = 7;
const DAY = 24 * 60 * 60 * 1000;

let catalog = null; // { at, series }, as this session last heard

export const isNew = (series) => Date.now() - Date.parse(series.updatedAt) < NEW_DAYS * DAY;
export const formatDay = (date) => new Date(date).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
export const pageOfSeries = ({ id }) => `#/show/${encodeURIComponent(id)}`;
export const thumbnailOf = (videoId, size = 'hqdefault') => `https://img.youtube.com/vi/${videoId}/${size}.jpg`;
export const episodeTag = ({ num }) => `EP${String(num).padStart(2, '0')}`;

/** Every series, the one with the latest news first. Offline it is the list from last time. */
export async function listSeries() {
  if (catalog && Date.now() - catalog.at < KEEP_MS) return catalog.series;
  try {
    const resp = await fetch('/data/series/index.json', { signal: AbortSignal.timeout(8000) });
    const { series } = await resp.json();
    series.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
    catalog = { at: Date.now(), series };
    setSetting(CATALOG_KEY, series).catch(() => {});
  } catch {
    catalog ||= { at: 0, series: await getSetting(CATALOG_KEY, []).catch(() => []) };
  }
  return catalog.series;
}

/** The episode with this video, together with the series it is in. */
export function findEpisode(list, videoId) {
  for (const series of list) {
    const episode = series.episodes.find((ep) => ep.videoId === videoId);
    if (episode) return { series, episode };
  }
  return null;
}

/** Where to go back to from an episode: the page of its series, or the start. */
export function pageOfEpisode(videoId) {
  const found = findEpisode(catalog?.series || [], videoId);
  return found ? pageOfSeries(found.series) : '#/';
}

/** `edition` changes whenever anything in the episode does. The learner's own subtitles stay as they are. */
function needsUpdate(saved, episode) {
  if (!saved?.lines?.length) return true;
  if (['upload', 'paste'].includes(saved.source)) return false;
  if (saved.isStale) return true; // the learner changed level
  return Boolean(episode.edition) && saved.edition !== episode.edition;
}

async function download(videoId) {
  const resp = await fetch(`/data/series/${videoId}.json`, { signal: AbortSignal.timeout(20000) });
  if (!resp.ok) throw new Error('This episode could not be loaded.');
  return resp.json();
}

/** Puts an episode on this device, or the latest edition of the one that is here already. */
export async function openEpisode({ series, episode }) {
  const { videoId, edition } = episode;
  const saved = await getTranscript(videoId);
  if (!needsUpdate(saved, episode)) return;

  const ready = await download(videoId).catch((err) => {
    if (saved?.lines?.length) return null; // the one from last time is fine too
    throw err;
  });
  if (!ready) return;
  const { lines, stops, timingVersion, duration } = ready;
  // The same lines with better times: review cards from this episode move along
  if (saved?.source === ready.source && (saved.timingVersion || 0) < timingVersion) {
    await upgradeEpisodeTiming(videoId, () => ({ lines, timingVersion, untimed: undefined }));
  }
  const [video, knownWords] = await Promise.all([getVideo(videoId), getKnownWordsSet()]);
  await saveVideo({
    id: videoId,
    title: `${series.name} · ${episodeTag(episode)}${episode.title ? ` · ${episode.title}` : ''}`,
    duration: video?.duration || duration || 0,
  });
  const [level, wanted, gapSeconds] = await Promise.all([getLevel(), getSetting('autoStopCount', 15), getSetting('minSpacingSeconds', 90)]);
  // Without the dictionary the episode's own phrases are fine too
  const fitting = await fitStops(stops, { lines, english: ready.english, knownWords, level, gapSeconds }).catch(() => stops);
  const unknown = spaceOut(fitting.filter((stop) => !knownWords.has(stop.hanzi)), wanted, gapSeconds);
  // The same phrase can be in many episodes, and every one of them is a stop of its own
  await replaceAutoClipsForVideo(videoId, unknown.map((stop) => ({ ...stop, id: `${videoId}-${stop.id}` })));
  // Saved last: it marks the episode as set up, so an interrupted visit simply runs again
  await saveTranscript({ ...ready, videoId, edition });
}

/** For an episode that is opened by its link. Says whether it belongs to a series. */
export async function openIfReady(videoId) {
  const found = findEpisode(await listSeries(), videoId);
  if (found) await openEpisode(found);
  return Boolean(found);
}
