/** Checks a backup before anything of it is written: a damaged one must not replace half of somebody's progress. */
export const STORES = ['videos', 'clips', 'transcripts', 'reviewDeck', 'knownWords', 'settings'];
export const MOST_BACKUP_BYTES = 200 * 1024 * 1024;

const NOT_OURS = "That file isn't a Dramaclip backup. Choose one you exported here. Nothing was changed.";
const DAMAGED = 'This backup is damaged, so nothing was restored. Everything on this device is as it was.';

const isText = (value) => typeof value === 'string' && value !== '';
const isTime = (value) => value == null || Number.isFinite(value);
const isLine = (line) => Number.isFinite(line?.start) && Number.isFinite(line.dur) && typeof line.text === 'string';

const ROWS = {
  videos: (row) => isText(row.id) && isTime(row.lastPosition) && isTime(row.duration),
  clips: (row) => isText(row.id) && isText(row.videoId) && Number.isFinite(row.timestamp) && typeof row.hanzi === 'string',
  transcripts: (row) => isText(row.videoId) && Array.isArray(row.lines) && row.lines.every(isLine),
  reviewDeck: (row) => isText(row.word) && isTime(row.dueAt) && isTime(row.intervalDays) && isTime(row.easeFactor),
  knownWords: (row) => isText(row.word),
  settings: (row) => isText(row.key),
};

/** The rows for each store. Throws an error with a message for the learner when one of them is not right. */
export function readBackup(payload) {
  const data = payload?.data;
  if (!data || typeof data !== 'object' || !STORES.some((name) => Array.isArray(data[name]))) throw new Error(NOT_OURS);
  const rows = {};
  for (const name of STORES) {
    rows[name] = data[name] ?? [];
    const isGood = (row) => row !== null && typeof row === 'object' && ROWS[name](row);
    if (!Array.isArray(rows[name]) || !rows[name].every(isGood)) throw new Error(DAMAGED);
  }
  return rows;
}

/** The same for the text of a file. */
export function parseBackup(text) {
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new Error(/^\s*\{\s*"app"\s*:\s*"Dramaclip"/i.test(text) ? DAMAGED : NOT_OURS); // ours, but cut off
  }
  readBackup(payload);
  return payload;
}
