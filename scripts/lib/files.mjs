/** The data files of the app, as the scripts read and write them. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const at = (...parts) => path.join(ROOT, ...parts);
export const readJson = (file) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null);

export function writeJson(file, data, spaces) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // Written next to it first, so stopping halfway never leaves half a file
  fs.writeFileSync(`${file}.new`, `${JSON.stringify(data, null, spaces)}\n`);
  fs.renameSync(`${file}.new`, file);
}

export const catalogFile = at('public/data/series/index.json');
export const planFile = (id) => at('scripts/series', `${id}.json`);
export const readyFile = (videoId) => at('public/data/series', `${videoId}.json`);
export const scenesFile = at('public/data/scenes.json');

/** Every episode that is in the app, in the order of the catalogue. */
export const readEpisodes = () =>
  readJson(catalogFile).series.flatMap(({ episodes }) => episodes.map(({ videoId }) => ({ videoId, ...readJson(readyFile(videoId)) })));

/** Whether the dictionary of the app has this word. */
export function loadWordCheck() {
  const dictionaries = [readJson(at('public/data/cedict.json')), readJson(at('public/data/hsk.json'))];
  return (word) => dictionaries.some((entries) => Object.hasOwn(entries, word));
}

/** Whether a line has no traditional characters, which now and then slip into a subtitle. */
export function loadSimplifiedCheck() {
  const table = readJson(at('public/data/t2s.json'));
  const isFine = new Set(['么', '宁', '著']); // see src/dictionary.js
  return (line) => [...line].every((char) => !table[char] || table[char] === char || isFine.has(char));
}
