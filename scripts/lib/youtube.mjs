/** What a public YouTube playlist holds, read off its page like a browser does. */
import { fetchYouTubeTitle, extractYouTubeId } from '../../src/utils.js';

const PLAYLIST_RE = /[?&]list=([\w-]+)/;

/** Every video in what the page was built from: { videoId, title, seconds }. */
export function findVideos(node, found = []) {
  if (!node || typeof node !== 'object') return found;
  const { lockupViewModel: tile, playlistVideoRenderer: row } = node;
  if (tile?.contentType === 'LOCKUP_CONTENT_TYPE_VIDEO') {
    const title = tile.metadata?.lockupMetadataViewModel?.title?.content || '';
    const length = JSON.stringify(tile.contentImage || '').match(/"text":"((?:\d+:)+\d\d)"/)?.[1] || '';
    const seconds = length.split(':').reduce((sum, part) => sum * 60 + Number(part), 0);
    found.push({ videoId: tile.contentId, title, seconds });
  } else if (row) {
    const title = row.title?.runs?.map((run) => run.text).join('') || '';
    found.push({ videoId: row.videoId, title, seconds: Number(row.lengthSeconds) || 0 });
  } else {
    for (const value of Object.values(node)) findVideos(value, found);
  }
  return found;
}

async function listPlaylist(listId) {
  const resp = await fetch(`https://www.youtube.com/playlist?list=${listId}&hl=en`, {
    headers: { 'Accept-Language': 'en', 'User-Agent': 'Mozilla/5.0' },
  });
  const data = (await resp.text()).match(/ytInitialData\s*=\s*(\{.*?\});<\/script>/s)?.[1];
  const videos = data ? findVideos(JSON.parse(data)) : [];
  return videos.filter(({ videoId }, i) => videos.findIndex((v) => v.videoId === videoId) === i);
}

/** The videos behind playlist links and episode links, in the order they were given. */
export async function listVideos(links) {
  const lists = await Promise.all(
    links.map(async (link) => {
      const videoId = extractYouTubeId(link);
      if (videoId) return [{ videoId, title: (await fetchYouTubeTitle(videoId)) || '', seconds: 0 }];
      const listId = link.match(PLAYLIST_RE)?.[1];
      const videos = listId ? await listPlaylist(listId) : [];
      if (videos.length === 0) throw new Error(`Found no videos at ${link}`);
      return videos;
    })
  );
  return lists.flat();
}
