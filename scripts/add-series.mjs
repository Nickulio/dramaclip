/**
 * Adds a whole season to Dramaclip, ready to watch for everyone:
 *
 *   npm run add-series -- "<playlist link>" --name "Hidden Love"     start with a new season
 *   npm run add-series -- hidden-love                                carry on with it, or add new episodes
 *
 * It runs on your own computer with the GEMINI_API_KEY from .env.local. Everything it gets done is kept in
 * .series/, so it can be stopped at any time. When Gemini's free limit for the day is used up it waits for
 * the next day by itself. The season only shows up in the app once every episode is ready.
 *
 *   --prepare     only write the plan (scripts/series/<id>.json), to check or change it first
 *   --captions    use the video's own Chinese captions, for videos without Chinese in the picture
 *   --ready       add the episodes that are ready, without waiting for the others
 *   --no-wait     stop when Gemini's limit is used up, instead of waiting
 *   --push        put it on the live site at the end, with git commit and git push
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { callGeminiGenerate } from '../api/_gemini.js';
import { withoutEmDashes } from '../api/_text.js';
import { fetchVideoInfo } from '../api/_youtube.js';
import { loadLexicalData } from '../src/dictionary.js';
import { readLists, wordsToAvoid, writePrompt } from './lib/answers.mjs';
import { buildEpisode } from './lib/buildEpisode.mjs';
import { addToCatalog } from './lib/catalog.mjs';
import { answerLocally } from './lib/localApi.mjs';
import { planSeason } from './lib/plan.mjs';
import { listVideos } from './lib/youtube.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const at = (...parts) => path.join(ROOT, ...parts);
const readJson = (file) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null);
function writeJson(file, data, spaces) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // Written next to it first, so stopping halfway never leaves half a file
  fs.writeFileSync(`${file}.new`, `${JSON.stringify(data, null, spaces)}\n`);
  fs.renameSync(`${file}.new`, file);
}
const planFile = (id) => at('scripts/series', `${id}.json`);
const readyFile = (videoId) => at('public/data/series', `${videoId}.json`);

const MINUTE = 60 * 1000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const say = (text) => process.stdout.write(`${text}\n`);

function loadKey() {
  for (const name of ['.env.local', '.env']) {
    const line = fs.existsSync(at(name)) && fs.readFileSync(at(name), 'utf8').match(/^\s*GEMINI_API_KEY\s*=\s*(.+?)\s*$/m);
    if (line) process.env.GEMINI_API_KEY ||= line[1].replace(/^["']|["']$/g, '');
  }
  if (!process.env.GEMINI_API_KEY) throw new Error('Put GEMINI_API_KEY=... into the file .env.local first.');
}

/** Gemini's free limits start again at midnight in California. */
function untilReset() {
  const [hours, minutes] = new Date()
    .toLocaleTimeString('en-GB', { timeZone: 'America/Los_Angeles', hour: '2-digit', minute: '2-digit' })
    .split(':')
    .map(Number);
  return (24 * 60 - hours * 60 - minutes + 3) * MINUTE;
}

/** How long to wait before trying again, or null when that is no use. */
function pauseAfter(err, failures) {
  if (err.isDaily && !err.isGuess) return untilReset();
  if (failures <= 3) return MINUTE;
  return err.isGuess ? untilReset() : null;
}

async function askForJson(prompt, maxOutputTokens) {
  const { rawText } = await callGeminiGenerate({
    apiKey: process.env.GEMINI_API_KEY,
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: { maxOutputTokens, responseMimeType: 'application/json' },
    disableThinking: true,
    busyRetries: 3,
    perAttemptTimeoutMs: 40000,
    maxTotalMs: 120000,
  });
  return rawText;
}

/** The answers for these phrases with one request. See src/grader.js for what they are good for. */
async function writeAnswers(phrases, lexicon) {
  const lists = await askForJson(writePrompt(phrases), 8000)
    .then((rawText) => readLists(rawText, phrases, lexicon.lookupWord))
    .catch(() => ({}));
  if (Object.keys(lists).length < phrases.length * 0.8) {
    throw { message: 'Gemini did not write the answers.', isGuess: true };
  }
  return lists;
}

/** All lines of an episode with one request. */
async function translate(phrases) {
  const prompt = [
    'You translate subtitles of a Chinese drama for students of Mandarin.',
    'Each row has a number, a Chinese word, and the subtitle in which it was said:',
    ...phrases.map(({ word, sentence }, i) => `${i + 1} | ${word} | ${sentence}`),
    '',
    'Return ONLY a JSON object with this exact shape:',
    '{"translations": [{"n": <number of the row>, "english": "<natural English translation of the whole subtitle>"}]}',
    'Keep each translation concise, and accurate to how the word is used in it.',
  ].join('\n');
  try {
    const rawText = await askForJson(prompt, 4000);
    const { translations = [] } = JSON.parse(rawText.replace(/^```(?:json)?\s*|```\s*$/gi, ''));
    return phrases.map((_, i) => withoutEmDashes(translations.find((row) => Number(row?.n) === i + 1)?.english));
  } catch {
    return phrases.map(() => '');
  }
}

async function getPlan(inputs, options) {
  const [first] = inputs;
  const known = inputs.length === 1 && readJson(planFile(first));
  if (known) return known;
  if (!inputs.every((input) => input.includes('youtu'))) {
    const plans = fs.readdirSync(at('scripts/series')).map((name) => path.basename(name, '.json'));
    throw new Error(`There is no season "${inputs.join(' ')}" yet. Start one with a playlist link, or use: ${plans.join(', ')}`);
  }
  const { plan, skipped } = planSeason(await listVideos(inputs), options.name);
  if (!plan.id) throw new Error('What is this series called? Add --name "..."');
  if (plan.episodes.length === 0) throw new Error('There are no whole episodes behind this link.');
  if (options.captions) plan.useCaptions = true;
  const before = readJson(planFile(plan.id));
  // A playlist that grew: keep what was written by hand
  const merged = before
    ? { ...plan, ...before, episodes: plan.episodes.map((ep) => ({ ...ep, ...before.episodes.find((b) => b.num === ep.num) })) }
    : plan;
  writeJson(planFile(plan.id), merged, 2);
  for (const video of skipped) say(`  left out: ${video.title} (${video.reason})`);
  return merged;
}

async function main() {
  const { values: options, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      name: { type: 'string' },
      prepare: { type: 'boolean' },
      captions: { type: 'boolean' },
      ready: { type: 'boolean' },
      'no-wait': { type: 'boolean' },
      push: { type: 'boolean' },
    },
  });
  if (positionals.length === 0) throw new Error('Which season? Give a playlist link, or the name of a file in scripts/series.');

  const plan = await getPlan(positionals, options);
  say(`${plan.name}: ${plan.episodes.length} episodes (scripts/series/${plan.id}.json)`);
  if (options.prepare) return;

  loadKey();
  const realFetch = globalThis.fetch;
  globalThis.fetch = (url, init) => (String(url).startsWith('/') ? answerLocally(ROOT, url, init) : realFetch(url, init));
  const lexicon = await loadLexicalData();

  const ready = [];
  const uses = new Map(); // phrase -> the episodes it is in
  const answersFile = at('public/data/answers.json');
  const answers = { ...readJson(at('.series/answers.json')), ...readJson(answersFile) };
  let isOutOfQuota = false;
  for (const episode of plan.episodes) {
    const { videoId, num } = episode;
    const label = `EP${String(num).padStart(2, '0')}`;
    const draftFile = at('.series', `${videoId}.json`);
    const finished = readJson(readyFile(videoId));
    const started = readJson(draftFile);
    // What is in the app counts, unless an earlier run was still working on something better
    const isAhead = started && finished && (!started.isReady || started.timingVersion > finished.timingVersion);
    const draft = (finished && !isAhead ? finished : started) || {};
    const save = (changes) => {
      Object.assign(draft, changes);
      writeJson(draftFile, draft);
    };
    let last = '';
    const report = (status) => {
      if (status === last) return;
      last = status;
      if (process.stdout.isTTY) process.stdout.write(`\r\x1b[K  ${label} ${status}`);
    };

    for (let failures = 0; !isOutOfQuota; ) {
      try {
        await buildEpisode(videoId, {
          draft,
          save,
          report,
          lexicon,
          seenWords: new Set(uses.keys()),
          excludeWords: wordsToAvoid(uses, num),
          translate,
          title: `${plan.name} ${label}`,
          captionsOnly: plan.useCaptions && !finished,
          probe: async () => {
            const { durationSeconds, title } = await fetchVideoInfo(videoId);
            return { durationSeconds, title, isUnplayable: false };
          },
        });
        // Said in the plan, for videos that come with English subtitles in the picture
        if (plan.hasPrintedEnglish && draft.source === 'youtube') save({ hasPrintedEnglish: true });
        const unanswered = draft.stops.filter(({ hanzi }) => !answers[hanzi]);
        if (unanswered.length > 0) {
          report('writing answers');
          Object.assign(answers, await writeAnswers(unanswered, lexicon));
          writeJson(at('.series/answers.json'), answers);
        }
        save({ isReady: true });
        report('');
        say(`${process.stdout.isTTY ? '\r\x1b[K' : ''}  ${label} ready: ${draft.lines.length} subtitles, ${draft.stops.length} phrases`);
        break;
      } catch (err) {
        report('');
        failures += 1;
        const pause = err.isUnusable ? null : pauseAfter(err, failures);
        if (pause === null || (options['no-wait'] && pause > 10 * MINUTE)) {
          say(`\n  ${label} is not ready: ${err.message || err}`);
          isOutOfQuota = !err.isUnusable;
          break;
        }
        const until = new Date(Date.now() + pause).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
        say(`\n  ${err.message || err} Carrying on at ${until}. You can also stop this and run it again later.`);
        await sleep(pause);
      }
    }
    if (!draft.isReady && !finished) continue;
    ready.push({ ...episode, ...draft });
    draft.stops.forEach(({ hanzi }) => uses.set(hanzi, [...(uses.get(hanzi) || []), num]));
  }

  const missing = plan.episodes.length - ready.length;
  if (missing > 0 && !options.ready) {
    say(`\n${ready.length} of ${plan.episodes.length} episodes are ready. Run this again to finish the season, or add --ready to put these in the app now.`);
    process.exitCode = 2;
    return;
  }
  for (const episode of ready) {
    const { lines, stops, source, languageCode, trackName, timingVersion, duration, hasPrintedEnglish, english } = episode;
    const kept = { lines, stops, source, languageCode, trackName, timingVersion, duration, hasPrintedEnglish, english };
    writeJson(readyFile(episode.videoId), kept);
  }
  writeJson(answersFile, answers);
  const catalogFile = at('public/data/series/index.json');
  writeJson(catalogFile, addToCatalog(readJson(catalogFile), plan, ready), 1);
  say(`\n${plan.name} is in the app now, with ${ready.length} episodes.`);

  const files = ['public/data/series', 'public/data/answers.json', 'scripts/series'];
  if (options.push) {
    const git = (...args) => execFileSync('git', args, { cwd: ROOT, stdio: 'inherit' });
    git('add', ...files);
    git('commit', '-m', `Add ${plan.name} (${ready.length} episodes)`, '--', ...files);
    git('pull', '--rebase', '--autostash'); // a season can take days, and the app may have changed meanwhile
    git('push');
    say('Pushed. It is on the live site in about a minute.');
  } else {
    say(`To put it on the live site: git add ${files.join(' ')} && git commit -m "Add ${plan.name}" && git push`);
  }
}

main().catch((err) => {
  say(`\n${err.message || err}`);
  process.exitCode = 1;
});
