/** public/data/series/index.json: what the app knows about every series before an episode is opened. */
import { createHash } from 'node:crypto';

const SAMPLES = 12; // phrases to show on the page of a series

/** A few phrases from all over the season. The ones with a usage tip are the nicest to show. */
function pickSamples(episodes) {
  const seen = new Set();
  const perEpisode = episodes.map(({ videoId, num, stops }) =>
    [...stops]
      .sort((a, b) => Boolean(b.note) - Boolean(a.note))
      .map(({ hanzi, pinyin, meaning, sentence, note, timestamp, lineStart }) => ({
        videoId,
        epNum: num,
        hanzi,
        pinyin,
        meaning,
        sentence,
        note: note || '',
        timestamp,
        lineStart,
      }))
  );
  const inTurns = Array.from({ length: 30 }, (_, i) => perEpisode.map((stops) => stops[i])).flat();
  return inTurns.filter((stop) => stop && !seen.has(stop.hanzi) && seen.add(stop.hanzi)).slice(0, SAMPLES);
}

/** Changes with anything in the episode, so devices that have it already know to get it again. */
const editionOf = ({ lines, stops, english, timingVersion }) =>
  createHash('sha1').update(JSON.stringify([lines, stops, english || [], timingVersion])).digest('hex').slice(0, 8);

/** The catalog with this season in it, or in the place of an earlier version of it. */
export function addToCatalog(catalog, plan, episodes, now = new Date().toISOString()) {
  const others = (catalog?.series || []).filter(({ id }) => id !== plan.id);
  const before = catalog?.series.find(({ id }) => id === plan.id);
  const hasNews = !before || episodes.length > before.episodes.length;
  const { id, name, hanzi, cast, note, genres, contentNote, difficulty, playlistUrl } = plan;
  const entry = {
    id,
    name,
    hanzi,
    cast,
    note,
    genres,
    contentNote,
    difficulty,
    playlistUrl,
    addedAt: before?.addedAt || now,
    updatedAt: hasNews ? now : before.updatedAt,
    episodes: episodes.map((episode) => ({
      videoId: episode.videoId,
      num: episode.num,
      title: episode.title,
      titleEn: episode.titleEn,
      about: episode.about,
      difficulty: episode.difficulty,
      duration: episode.duration,
      phraseCount: episode.stops.length,
      edition: editionOf(episode),
    })),
    phrases: pickSamples(episodes),
  };
  return { series: [entry, ...others] };
}
