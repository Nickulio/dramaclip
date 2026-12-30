# Dramaclip

A mobile-first, landscape-first Mandarin study PWA designed for watching YouTube cdramas and shows on iPad (Safari → Add to Home Screen) with Apple Pencil support. Styled as a calm, flat ink-on-paper study notebook in warm light paper (default) and warm charcoal dark mode.

## Features

- **Automatic Episode Analysis**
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
  - Both bars stay visible with the video between them. Full screen (button or F) hides both; the pointer near an edge, or a tap on the video, brings them back while it plays. When the bottom bar would cover YouTube's English captions, the picture slides up just enough. Pausing opens both until it plays again. With a finger, the icon in the middle pauses and plays, and the rest of the picture brings the bars in or sends them away.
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
  - `/api/grade` evaluates answers with the **Gemini API** (`GEMINI_API_KEY`) using the word, pinyin, CC-CEDICT meanings, and full subtitle line, returning `{ correct: true | false | "close", feedback, sentenceTranslation }`. Automatically falls back to local CC-CEDICT fuzzy matching if offline or unconfigured.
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

## Tech Stack

- **Frontend:** Vite + Vanilla JS (ES modules), `idb`, `hanzi-writer`, `pinyin-pro`, `lucide`
- **Backend (Vercel Serverless Functions):**
  - `api/transcript.js`: a video's own captions, as subtitle times plus its Chinese track
  - `api/ocr-subs.js`: Gemini reading Chinese off the screen (or by ear)
  - `api/grade.js`: Gemini API answer grader & contextual sentence translator
- **Offline / PWA:** `public/manifest.json`, `public/sw.js`, IndexedDB caching for videos, transcripts, bundled dictionaries, stroke data, review deck, and known words

---

## Local Development

```bash
npm install
npm run dev
npm test
```

To test on your iPad on the same Wi-Fi network, Vite binds with `host: true`—open the printed **Network** URL (`http://<your-mac-ip>:5173`) in Safari.

### Optional: Enable Gemini Grading Locally

1. Get a free API key at [Google AI Studio](https://aistudio.google.com/apikey).
2. Create `.env.local` in the project root:
   ```env
   GEMINI_API_KEY=your_key_here
   ```
3. Restart `npm run dev`. Without a key, Dramaclip automatically falls back to local CC-CEDICT fuzzy matching.

---

## Deploy on Vercel

1. Push this repository to GitHub.
2. Go to [vercel.com/new](https://vercel.com/new), import the `dramaclip` repository, and keep the default **Vite** preset (`Build Command: npm run build`, `Output Directory: dist`).
3. Open **Environment Variables** and add:
   - **Key:** `GEMINI_API_KEY`
   - **Value:** your Gemini API key from [Google AI Studio](https://aistudio.google.com/apikey)
4. Click **Deploy**.

## Install on iPad (Home Screen PWA)

1. Open your deployed Vercel URL in **Safari** on your iPad.
2. Tap the **Share** button (square with upward arrow) in Safari's toolbar.
3. Scroll down and tap **Add to Home Screen**.
4. Tap **Add**, then launch **Dramaclip** from your Home Screen in landscape orientation for edge-to-edge fullscreen watching.
