/** Turns the videos of a playlist into the plan of a season: which video is which episode. */

const NOT_AN_EPISODE = /trailer|teaser|preview|highlight|behind the scenes|\bBTS\b|\bOST\b|\bclip\b|预告|花絮|片花|特辑|彩蛋/i;
const SHORTEST_SECONDS = 15 * 60;

export const makeId = (name) =>
  name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-|-$/g, '');

/** A first guess at the name of the series and the number of the episode, from a title on YouTube. */
export function guessEpisode(title) {
  const text = String(title || '');
  const match =
    text.match(/\b(?:EP(?:ISODE)?|E)\s*\.?\s*0*(\d{1,3})\b/i) || text.match(/第\s*0*(\d{1,3})\s*[集话話]/);
  const pieces = (part) =>
    part
      .replace(/[【[(（]([^\]】)）]*)[\]】)）]/g, (_, inside) =>
        /[\u3400-\u9FFF]{2,}|\w{4,} \w+/.test(inside) && !/\bsub\b/i.test(inside) ? ` | ${inside} | ` : ' | '
      )
      .split(/\s*[|｜·•—:：]\s*|\s+-\s+/)
      .map((piece) => piece.replace(/^[\s《「"]+|[\s》」",，]+$/g, ''))
      .filter((piece) => piece.length > 1 && !/^(?:ENG|INDO|FULL|MULTI|SUB|HD|4K|1080P)\b/i.test(piece));
  const before = match ? pieces(text.slice(0, match.index)) : [];
  const after = pieces(match ? text.slice(match.index + match[0].length) : text);
  return { series: before[before.length - 1] || after[0] || '', num: match ? Number(match[1]) : 0 };
}

/** Leaves out trailers and doubles. `skipped` says what, for the person to check. */
export function planSeason(videos, name = '') {
  const skipped = [];
  const episodes = [];
  videos.forEach((video, i) => {
    const guess = guessEpisode(video.title);
    const num = guess.num || i + 1;
    const isShort = video.seconds > 0 && video.seconds < SHORTEST_SECONDS;
    const reason = NOT_AN_EPISODE.test(video.title) || isShort ? 'not an episode' : episodes.some((ep) => ep.num === num) ? `episode ${num} again` : '';
    if (reason) skipped.push({ ...video, reason });
    else episodes.push({ num, videoId: video.videoId, title: '' });
  });
  const firstTitle = videos.find(({ videoId }) => videoId === episodes[0]?.videoId)?.title;
  const finalName = name || guessEpisode(firstTitle).series;
  return {
    plan: {
      id: makeId(finalName),
      name: finalName,
      hanzi: '',
      cast: '',
      note: '',
      episodes: episodes.sort((a, b) => a.num - b.num),
    },
    skipped,
  };
}
