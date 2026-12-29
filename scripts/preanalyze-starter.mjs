import fs from 'fs';
import { analyzeTranscript, buildStopsFromCuratedPicks } from '../src/analyzer.js';
import { STARTER_SERIES } from '../src/starter.js';

const BASE_URL = 'https://dramaclip-sable.vercel.app';
const OUT_PATH = new URL('../public/data/starter-1970s.json', import.meta.url);
const CHUNK_SEC = 90; // What /api/ocr-subs reads in one go
const EPISODE_DURATION = 2740; // ~45:40
const CONCURRENCY = 3;

const targetEpNums = process.argv.slice(2).map(Number).filter((n) => n >= 1 && n <= 15);
const episodesToRun =
  targetEpNums.length > 0
    ? STARTER_SERIES.episodes.filter((e) => targetEpNums.includes(e.num))
    : STARTER_SERIES.episodes.slice(0, 3);

// Load local dictionary data
const cedict = JSON.parse(fs.readFileSync(new URL('../public/data/cedict.json', import.meta.url), 'utf8'));
const freq = JSON.parse(fs.readFileSync(new URL('../public/data/freq-top10k.json', import.meta.url), 'utf8'));
const hsk = JSON.parse(fs.readFileSync(new URL('../public/data/hsk.json', import.meta.url), 'utf8'));
const t2s = JSON.parse(fs.readFileSync(new URL('../public/data/t2s.json', import.meta.url), 'utf8'));

const lexicon = {
  cedict,
  freq,
  hsk,
  t2s,
  toSimplified: (s) => [...String(s || '')].map((ch) => t2s[ch] || ch).join(''),
  lookupWord(w) {
    const e = cedict[w];
    return e
      ? {
          word: w,
          pinyin: e[0],
          meaning: e[1],
          isChengyu: Boolean(e[2]),
          hskLevel: hsk[w] || null,
          freqRank: freq[w] || null,
        }
      : null;
  },
};

function mergeLines(allLines) {
  const sorted = allLines
    .filter((l) => l && typeof l.text === 'string' && l.text.trim() && Number.isFinite(l.start))
    .map((l) => ({
      start: Math.max(0, Number(l.start)),
      dur: Math.min(10, Math.max(1, Number(l.dur) || 3)),
      text: l.text.trim(),
    }))
    .sort((a, b) => a.start - b.start);

  const merged = [];
  for (const line of sorted) {
    const prev = merged[merged.length - 1];
    if (prev && prev.text === line.text && Math.abs(line.start - prev.start) < 6) {
      continue;
    }
    merged.push(line);
  }
  return merged;
}

async function fetchChunk(videoId, startSeconds, endSeconds) {
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const resp = await fetch(`${BASE_URL}/api/ocr-subs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ videoId, startSeconds, endSeconds }),
      });
      if (resp.status === 429) {
        console.warn(`  [429] ${videoId} ${startSeconds}-${endSeconds}s (attempt ${attempt})`);
        await new Promise((r) => setTimeout(r, 4000 * attempt));
        continue;
      }
      if (!resp.ok) {
        const txt = await resp.text();
        throw new Error(`HTTP ${resp.status}: ${txt.slice(0, 140)}`);
      }
      const data = await resp.json();
      return Array.isArray(data.lines) ? data.lines : [];
    } catch (err) {
      if (attempt === 2) {
        console.warn(`  [ERR] ${videoId} ${startSeconds}-${endSeconds}s: ${err.message}`);
        return [];
      }
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  return [];
}

async function ocrFullEpisode(ep) {
  const chunks = [];
  // Skip opening theme (~0-90s) lightly or start at 0 to catch dialogue
  for (let s = 90; s < EPISODE_DURATION; s += CHUNK_SEC) {
    chunks.push({ start: s, end: Math.min(EPISODE_DURATION, s + CHUNK_SEC) });
  }

  const collected = [];
  let cursor = 0;

  async function worker() {
    while (cursor < chunks.length) {
      const idx = cursor++;
      const ch = chunks[idx];
      const lines = await fetchChunk(ep.id, ch.start, ch.end);
      console.log(`  EP${String(ep.num).padStart(2, '0')} [${ch.start}-${ch.end}s] -> ${lines.length} lines`);
      collected.push(...lines);
    }
  }

  await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
  return mergeLines(collected);
}

async function curateStops(ep, analyzed) {
  try {
    const resp = await fetch(`${BASE_URL}/api/curate-phrases`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        videoTitle: `${ep.title}`,
        targetCount: 10,
        candidates: analyzed.candidates.map(({ _raw, ...c }) => c),
      }),
    });
    if (!resp.ok) {
      console.warn(`  [curate HTTP ${resp.status}] falling back to local`);
      return analyzed.stops;
    }
    const payload = await resp.json();
    if (!Array.isArray(payload?.picks) || payload.picks.length === 0) return analyzed.stops;
    return buildStopsFromCuratedPicks({
      curatorPool: analyzed.candidates,
      fallbackStops: analyzed.stops,
      picks: payload.picks,
      targetCount: 10,
      minSpacingSeconds: 90,
    });
  } catch (err) {
    console.warn(`  [curate ERR] ${err.message}`);
    return analyzed.stops;
  }
}

// Load existing output so we can add episodes incrementally
let existing = { seriesId: STARTER_SERIES.playlistId, updatedAt: '', episodes: {} };
if (fs.existsSync(OUT_PATH)) {
  try {
    existing = JSON.parse(fs.readFileSync(OUT_PATH, 'utf8'));
  } catch {
    // ignore corrupt file
  }
}

for (const ep of episodesToRun) {
  if (existing.episodes[ep.id]?.timingVersion) {
    console.log(`EP${ep.num} was measured frame by frame. Reading it again would only make it worse, so it stays.`);
    continue;
  }
  console.log(`\n=== EP${String(ep.num).padStart(2, '0')} (${ep.id}) ===`);
  const lines = await ocrFullEpisode(ep);
  if (lines.length < 10) {
    console.warn(`  Too few lines (${lines.length}), skipping save.`);
    continue;
  }
  const analyzed = analyzeTranscript({ lines, lexicon, targetCount: 10, minSpacingSeconds: 90 });
  const stops = await curateStops(ep, analyzed);
  console.log(`  Saved ${lines.length} lines, ${stops.length} stops:`, stops.map((s) => s.hanzi).join(', '));

  existing.episodes[ep.id] = {
    num: ep.num,
    id: ep.id,
    title: `${ep.title} · ${ep.subtitle}`,
    lines,
    stops: stops.map(({ lineIndex, _raw, ...clean }) => clean),
    analyzedAt: Date.now(),
  };
  existing.updatedAt = new Date().toISOString();
  fs.writeFileSync(OUT_PATH, JSON.stringify(existing));
}

console.log('\nDone! Total pre-analyzed episodes:', Object.keys(existing.episodes).length);
