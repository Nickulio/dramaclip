# Dramaclip

A mobile-first, landscape-first Mandarin study PWA designed for watching YouTube cdramas and shows on iPad (Safari → Add to Home Screen) with Apple Pencil support. Styled as a calm, flat ink-on-paper study notebook in warm light paper (default) and warm charcoal dark mode.

## Features

- **Pick a Show, Then an Episode**
  - The start page lists every show, the one with the latest news first. A show has its own page with its episodes and a few phrases from it ([`src/views/showView.js`](src/views/showView.js)).
  - Everything in it was read, timed and given its phrases beforehand, so an episode opens right away and costs nothing, for any number of people. New seasons come from one command, see [Add a Season](#add-a-season).
- **Automatic Episode Analysis**
  - Only in the owner's own copy (`npm run dev`) and in `npm run add-series`. On the live site it is off, or every visitor would use up the owner's free Gemini limit ([`src/edition.js`](src/edition.js)).
  - Paste any YouTube URL or 11-character video ID.
  - Reading starts by itself. `/api/transcript` fetches the video's own caption tracks: a human-made track in *any* language says to the millisecond when each burned-in subtitle is up ([`src/captionClock.js`](src/captionClock.js)).
  - Gemini then takes a quick look at ten one-second snapshots to see what is printed on screen ([`src/episodeReader.js`](src/episodeReader.js)), which decides the rest:
    - Burned-in Chinese is read caption by caption, so pinyin appears and leaves with the text on screen.
    - A Chinese caption track is used as is, but only if it says the same as the picture. Some are machine translated back from English.
    - Nothing Chinese to read anywhere: the dialogue is written down by ear.
    - No captions at all: the picture is read second by second. Those times are off by half a second and more, so every line then gets a close look, eight pictures a second ([`src/closeLook.js`](src/closeLook.js)). It runs in the background, a few minutes ahead of the learner ([`src/timing.js`](src/timing.js)). Measured on three dramas, nine in ten lines then start within 0.2 seconds of the burned-in text.
  - Two small Gemini models share the reading. When one is overloaded or used up, the other takes over ([`api/_gemini.js`](api/_gemini.js)).
  - Every part is saved to IndexedDB as it comes in, so an interrupted episode carries on where it stopped. Uploading an `.srt`/`.vtt` file works too, and one in another language gives the exact times.
  - Preview and prune the chosen stops, adjust stop count, or tap **I know this** on words you already know before watching.
- **App-Level Immersive Watch Mode**
  - Fills the viewport edge-to-edge without YouTube's native fullscreen (`playsinline=1`, `fs=0`), so interactive flashcards and subtitles work cleanly on iPadOS.
  - Both bars stay visible with the video between them. Full screen (button or F) hides both; the pointer near an edge, or a tap on the video, brings them back while it plays. Pausing opens both until it plays again. With a finger, the icon in the middle pauses and plays, and the rest of the picture brings the bars in or sends them away.
  - Only the app's own controls show. YouTube's are switched off, its frame is far wider than the picture so the title, share and logo fall outside, and a clear layer keeps the pointer off it. All of that steps aside for ads and YouTube messages.
  - Replaying a line from a quiz puts the card away and leaves the whole player usable. "Back to card" waits in the bottom bar.
  - The progress bar has a gray block for every quiz. Click or drag to move, click a block to go to the line just before that quiz.
  - One Watch button per episode. A popup then asks for Reading or Listening, and the episode starts.
  - Synced bottom Chinese subtitle line in `Noto Serif SC` (toggleable).
  - Slide-over **Stops** drawer for jumping to stops, re-opening the word list, or adding a manual clip of the moment on screen when it was opened.
  - Speaker buttons next to Chinese text read it aloud with the device's own Mandarin voice ([`src/speak.js`](src/speak.js)).
  - Voice answers keep listening through short pauses and stop after 3 seconds of silence ([`src/listen.js`](src/listen.js)).
  - A star on a study card keeps that phrase at the top of Review.
- **Pause Quiz & Teach Card**
  - Automatically pauses right *after* each chosen subtitle line finishes so you hear the word in context first.
  - **"What does this mean?"** paper flashcard shows large serif hanzi (pinyin hidden by default behind **Show pinyin**), **Replay line** (seeks back to the start of that line and replays it before returning to the card), **I don't know**, and an English answer box compatible with **Apple Pencil Scribble**, keyboard dictation, and optional **Web Speech API** voice input (`webkitSpeechRecognition`, `en-US`, shown when supported).
  - Answers are checked on the device ([`src/answerCheck.js`](src/answerCheck.js)), without any request to Gemini, however many people watch:
    1. Typos are repaired against the words of the phrase and an English word list ([`src/spelling.js`](src/spelling.js)).
    2. `public/data/answers.json` holds right answers for every phrase, so those count at once ([`src/grader.js`](src/grader.js)).
    3. Every other answer goes to the **small AI** ([`src/smallAi.js`](src/smallAi.js)), a sentence comparison model of about 90 MB that is downloaded once and then works offline. What its replies add up to was learned from marked answers, see [How the Answer Check Was Taught](#how-the-answer-check-was-taught).
    4. **The tutor** ([`src/tutor.js`](src/tutor.js)) comes by itself with the first quiz: a language model of about 470 MB that is a second judge and writes a short comment on answers in Reading mode. It needs a graphics chip that the browser can use (WebGPU), and is not for phones, which have too little memory for it.
  - When the check could go either way, or the small AI is still downloading, the learner compares the answer with the meaning and picks **I missed it**, **Almost** or **I had it**. A verdict can always be overruled.
  - In Listening mode the same two check the guess against the English of the scene, when the episode has it.
  - **Teach Card** shows the verdict, tone-marked pinyin over large hanzi, CC-CEDICT meaning, the highlighted subtitle line with its English translation, **Replay line**, and—for 1–2 character words—**Practice writing**.
- **Apple Pencil Handwriting Practice (田字格)**
  - Uses `hanzi-writer` in quiz mode on a 300–340px red-bordered practice notebook 田字格 (`touch-action: none`, Safari scroll/zoom blocked while writing).
  - Validates stroke shape, direction, and order; shows a hint after 3 misses (`showHintAfterMisses: 3`); auto-grades (`0` mistakes = Perfect, `1–3` = Okay, `4+` or hints = Missed); caches `hanzi-writer-data` stroke JSON in IndexedDB for offline practice.
- **SM-2 Spaced Repetition Review & Stats**
  - Every word seen during quizzes automatically enters your **Review** deck (`I don't know` / wrong = **Again**, close = **Hard**, correct = **Good**; handwriting auto-grades feed in too).
  - Due cards appear first using the same flashcard UI, plus **Watch this moment** to jump straight back to that line in its video.
  - **I know this** marks a word known globally so it is skipped in all future episode analyses and removed from review.
  - **Stats & Settings** tracks words known, due cards, deck size, and daily streak; configures default stops per episode and minimum spacing; and exports/imports all data as JSON.

---

## How Words Are Chosen

When Dramaclip analyzes an episode transcript ([`src/analyzer.js`](src/analyzer.js)), it runs a conversational-first pipeline using bundled, IndexedDB-cached lexical datasets (`public/data/`) and curated spoken phrases ([`src/conversationalPhrases.js`](src/conversationalPhrases.js)), plus an optional Gemini curator pass (`/api/curate-phrases`) for natural meanings and usage tips:

1. **Segmentation & Multi-Word / Chengyu Detection**
   - Traditional captions (e.g. `zh-Hant`/`zh-TW`) are normalized to Simplified via a CC-CEDICT Traditional→Simplified table (`3,490` characters) for lookup consistency.
   - Each subtitle line is segmented with `Intl.Segmenter('zh', { granularity: 'word' })`.
   - Contiguous 2–4 segment windows and 4-character Hanzi runs are also checked against **CC-CEDICT** (`74,461` entries) to surface multi-word phrases and 4-character chengyu (e.g. `一见钟情`, `莫名其妙`) that a word segmenter might split apart.

2. **Filtering**
   - Skips punctuation, numbers, ultra-common grammatical particles/pronouns/fillers (such as `的`, `了`, `吗`, `我`, `你`, `这`, `那`), words without a CC-CEDICT gloss, and every word in your **Known Words** list.

3. **Vocabulary Scoring**
   Each eligible candidate word/phrase is scored by four signals:
   - **General Subtitle Frequency** (`public/data/freq-top10k.json`, top 10,000 Mandarin film/TV subtitle words): favors everyday spoken dialogue vocabulary (highest boost for ranks `121–4000`, tapering cleanly through rank `10,000`).
   - **HSK Level** (`public/data/hsk.json`, HSK 1–6 — `7,419` words): strongly favors **HSK 1–4** (`HSK 3: +30`, `HSK 2: +28`, `HSK 4: +26`, `HSK 1: +22`), with moderate weights for `HSK 5 (+14)` and `HSK 6 (+8)`.
   - **Episode Recurrence**: `min(20, log2(1 + count) * 7.5)` rewards words you will hear multiple times in the same episode.
   - **Phrase & Chengyu Richness**: 2–4 character words receive `+10`, and CC-CEDICT idioms/chengyu receive `+75` (capped at 30% of chosen stops so idioms complement everyday HSK 1–4 vocabulary without crowding it out).

4. **Best Example Line & Spacing**
   - For each candidate word, all subtitle lines containing it are ranked by clarity—preferring natural sentence length (`5–22` Hanzi) and the **fewest other unknown words**.
   - Candidates are selected greedily in score order while enforcing a minimum gap between stops (**90 seconds** by default, configurable in **Stats & Settings**).
   - Each stop's pause timestamp is placed **right after the chosen subtitle line finishes** (`lineEnd + 0.2s`, or just before the next line if that comes sooner), sorted chronologically across the episode.

---

## How the Answer Check Was Taught

The small AI only says how likely it is that one English sentence follows from another, or contradicts it. For an answer it compares a handful of such pairs: with the meaning, with right answers and with a typical mix-up. [`src/judge.js`](src/judge.js) turns the replies into a few numbers, and a tiny network turns those into right, almost or wrong. Its weights ([`src/judgeWeights.js`](src/judgeWeights.js)) were learned from about 10,000 answers that were written and marked for this app. That material is on the branch `lab/local-ai`.

Measured on phrases and scenes that were left out while learning ("flipped" means that a right answer was called wrong, or the other way round):

| Answers | Right verdict | Flipped | Left to the learner |
| --- | --- | --- | --- |
| Hard answers in Reading mode, small AI | 88% | 6% | 9% |
| The same with the tutor | 93% | 3% | 6% |
| Unlisted synonyms and near misses, small AI | 66% | 5% | 25% |
| The same with the tutor | 72% | 5% | 16% |
| Listening mode, small AI | 85% | 6% | 15% |
| The same with the tutor | 86% | 4% | 19% |

Right answers that are in the lists do not count here, since those are never wrong.

## Add a Season

On your own computer, with `GEMINI_API_KEY` in `.env.local`:

```bash
npm install
npm run add-series -- "<YouTube playlist link>" --name "Hidden Love" --push
```

It finds the episodes in the playlist, leaves out trailers, reads and times every episode, picks its phrases, translates their lines and writes the answers to compare with. A phrase comes up at most twice in a season, at least eight episodes apart. Then it puts the whole season in the app at once, and `--push` sends it to the live site.

- It can take more than a day. When Gemini's free limit is used up it waits for the next day, and it can be stopped at any time. `npm run add-series -- hidden-love --push` carries on where it was.
- The plan of a season is in `scripts/series/<id>.json`. Add the Chinese title (`hanzi`), the `cast`, a `note`, `genres`, a `contentNote` and a `difficulty` there, and for an episode `titleEn`, `about` and `difficulty`. `--prepare` only writes this file.
- After changing a plan or an episode by hand, run `node scripts/build-catalog.mjs` and `node scripts/build-scenes.mjs`.
- Many official channels print English in the picture and have real Chinese captions. Add `--captions` for those: an episode then takes three requests to Gemini instead of about 300. Set `"hasPrintedEnglish": true` in the plan to keep YouTube's English captions from doubling it.
- `--ready` adds the episodes that are finished without waiting for the rest.

Running it again for a finished season keeps everything that is there and only adds what is missing, such as the English lines of the video for Listening mode.

Finished episodes are in `public/data/series/`, one file each, and `index.json` lists them. Their `edition` changes with the file, so devices that have an episode already get the new one the next time it is opened. Work in progress is in `.series/`, which is not in git.

---

## Tech Stack

- **Frontend:** Vite + Vanilla JS (ES modules), `idb`, `hanzi-writer`, `pinyin-pro`, `lucide`
- **Backend (Vercel Serverless Functions):**
  - `api/transcript.js`: a video's own captions, as subtitle times plus its Chinese track
  - `api/ocr-subs.js`: Gemini reading Chinese off the screen (or by ear), off on the live site
  - `api/curate-phrases.js`: Gemini picking the most useful phrases, off on the live site
- **On the device:** [Transformers.js](https://github.com/huggingface/transformers.js) with `Xenova/nli-deberta-v3-xsmall` (small AI) and `onnx-community/Qwen3.5-0.8B-Text-ONNX` (tutor), both downloaded from Hugging Face when needed. English words from `an-array-of-english-words` (MIT), sorted with `wordfreq` (CC BY-SA 4.0)
- **Offline / PWA:** `public/manifest.json`, `public/sw.js`, IndexedDB caching for videos, transcripts, bundled dictionaries, stroke data, review deck, and known words

---

## Local Development

```bash
npm install
npm run dev
npm test
```

To test on your iPad on the same Wi-Fi network, Vite binds with `host: true`—open the printed **Network** URL (`http://<your-mac-ip>:5173`) in Safari.

### Optional: Let Gemini Read Episodes Locally

1. Get a free API key at [Google AI Studio](https://aistudio.google.com/apikey).
2. Create `.env.local` in the project root:
   ```env
   GEMINI_API_KEY=your_key_here
   ```
3. Restart `npm run dev`. The key is only for reading new episodes, here or with `npm run add-series`.

---

## Security

- The live site is only files. `vercel.json` turns every request to `/api/` away before it reaches a function, and the functions refuse to work there too. They are for `npm run dev`, `add-series` and previews, so no visitor can use up the Gemini key or the free plan's function time.
- There are no accounts, and nothing about a learner leaves the device: answers, progress and ratings stay in the browser.
- The Content-Security-Policy in `vercel.json` lists the few places the app may load from and forbids inline scripts. A change to the script in `index.html` needs a new hash there, and `npm test` says so.
- Everything that is put into a page goes through `escapeHtml`, also numbers, because a backup file can hold anything.
- The AI models and their engine are pinned to exact versions.
- Vercel stops floods by itself. During an attack that still gets through, turn on **Attack Mode** under Firewall in the Vercel dashboard.

## Deploy on Vercel

1. Push this repository to GitHub.
2. Go to [vercel.com/new](https://vercel.com/new), import the `dramaclip` repository, and keep the default **Vite** preset (`Build Command: npm run build`, `Output Directory: dist`).
3. Click **Deploy**. The live site never asks Gemini anything, so it needs no key.

## Install on iPad (Home Screen PWA)

1. Open your deployed Vercel URL in **Safari** on your iPad.
2. Tap the **Share** button (square with upward arrow) in Safari's toolbar.
3. Scroll down and tap **Add to Home Screen**.
4. Tap **Add**, then launch **Dramaclip** from your Home Screen in landscape orientation for edge-to-edge fullscreen watching.
