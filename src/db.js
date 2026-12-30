import { openDB } from 'idb';
import { retimeStop } from './retimeStops.js';
import { computeNextSM2, computeStreak, localDateKey, verdictToRating } from './sm2.js';

const DB_NAME = 'dramaclip-db';
const DB_VERSION = 3;
const HANZI_CDN_BASE = 'https://cdn.jsdelivr.net/npm/hanzi-writer-data@2.0';
const PHRASE_FEEDBACK_KEY = 'phraseFeedback';
const STARRED_KEY = 'starredPhrases'; // { word: when it was starred }

let dbPromise = null;

export function getDB() {
  if (!dbPromise) {
    dbPromise = openDB(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('videos')) {
          const videoStore = db.createObjectStore('videos', { keyPath: 'id' });
          videoStore.createIndex('by-addedAt', 'addedAt');
        }
        if (!db.objectStoreNames.contains('clips')) {
          const clipStore = db.createObjectStore('clips', { keyPath: 'id' });
          clipStore.createIndex('by-video', 'videoId');
        }
        if (!db.objectStoreNames.contains('strokeCache')) {
          db.createObjectStore('strokeCache', { keyPath: 'char' });
        }
        if (!db.objectStoreNames.contains('settings')) {
          db.createObjectStore('settings', { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains('transcripts')) {
          db.createObjectStore('transcripts', { keyPath: 'videoId' });
        }
        if (!db.objectStoreNames.contains('dictionaries')) {
          db.createObjectStore('dictionaries', { keyPath: 'name' });
        }
        if (!db.objectStoreNames.contains('knownWords')) {
          db.createObjectStore('knownWords', { keyPath: 'word' });
        }
        // v3 store: unified SM-2 spaced repetition review deck (keyed by simplified word)
        if (!db.objectStoreNames.contains('reviewDeck')) {
          const deckStore = db.createObjectStore('reviewDeck', { keyPath: 'word' });
          deckStore.createIndex('by-dueAt', 'dueAt');
        }
      },
      blocking() {
        dbPromise?.then((db) => db.close()).catch(() => {});
        dbPromise = null;
      },
      terminated() {
        dbPromise = null;
      },
    }).catch((err) => {
      if (err?.name === 'VersionError') {
        // Browser already upgraded dramaclip-db to a newer version (e.g., briefly deployed v4):
        // open at its existing version so all data and v3 stores remain usable with zero errors.
        return openDB(DB_NAME, undefined, {
          blocking() {
            dbPromise?.then((db) => db.close()).catch(() => {});
            dbPromise = null;
          },
          terminated() {
            dbPromise = null;
          },
        });
      }
      dbPromise = null;
      throw err;
    });
  }
  return dbPromise;
}

// --- Videos ---

export async function listVideosWithClipCounts() {
  const db = await getDB();
  const [videos, clips, transcripts] = await Promise.all([
    db.getAll('videos'),
    db.getAll('clips'),
    db.getAll('transcripts'),
  ]);

  const counts = new Map();
  for (const clip of clips) {
    counts.set(clip.videoId, (counts.get(clip.videoId) || 0) + 1);
  }

  const transcriptMap = new Map();
  for (const tr of transcripts) {
    transcriptMap.set(tr.videoId, tr);
  }

  return videos
    .map((v) => {
      const tr = transcriptMap.get(v.id);
      return {
        ...v,
        clipCount: counts.get(v.id) || 0,
        hasTranscript: Boolean(tr?.lines?.length),
        transcriptSource: tr?.source || null,
        transcriptLines: tr?.lines?.length || 0,
      };
    })
    .sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
}

export async function getVideo(videoId) {
  const db = await getDB();
  return db.get('videos', videoId);
}

export async function saveVideo(video) {
  const db = await getDB();
  const existing = await db.get('videos', video.id);
  const now = Date.now();
  const record = {
    id: video.id,
    title: video.title || existing?.title || `YouTube Video (${video.id})`,
    thumbnailUrl:
      video.thumbnailUrl ||
      existing?.thumbnailUrl ||
      `https://img.youtube.com/vi/${video.id}/hqdefault.jpg`,
    lastPosition:
      video.lastPosition != null ? Math.max(0, Number(video.lastPosition) || 0) : existing?.lastPosition || 0,
    duration:
      video.duration != null ? Math.max(0, Number(video.duration) || 0) : existing?.duration || 0,
    addedAt: existing?.addedAt || now,
    updatedAt: now,
  };
  await db.put('videos', record);
  return record;
}

/** Point a library entry at another upload of the same episode, unless it has been used already. */
export async function replaceUntouchedVideo(oldId, { id, title, thumbnailUrl }) {
  const db = await getDB();
  const tx = db.transaction(['videos', 'clips', 'transcripts'], 'readwrite');
  const videos = tx.objectStore('videos');
  const old = await videos.get(oldId);
  const isUntouched =
    old &&
    !(old.lastPosition > 0) &&
    !(await tx.objectStore('transcripts').getKey(oldId)) &&
    !(await tx.objectStore('clips').index('by-video').getKey(oldId));
  if (isUntouched) {
    await videos.delete(oldId);
    if (!(await videos.getKey(id))) {
      await videos.put({ ...old, id, title, thumbnailUrl, duration: 0, updatedAt: Date.now() });
    }
  }
  await tx.done;
  return Boolean(isUntouched);
}

export async function saveVideoProgress(videoId, lastPosition, duration = 0) {
  if (!videoId) return;
  const db = await getDB();
  const existing = await db.get('videos', videoId);
  if (!existing) return;
  const pos = Math.max(0, Math.floor(Number(lastPosition) || 0));
  const dur = Math.max(existing.duration || 0, Math.floor(Number(duration) || 0));
  // If within last 15s of video end, reset saved resume point to 0
  const effectivePos = dur > 60 && pos >= dur - 15 ? 0 : pos;
  await db.put('videos', {
    ...existing,
    lastPosition: effectivePos,
    duration: dur,
    updatedAt: Date.now(),
  });
}

export async function deleteVideo(videoId) {
  const db = await getDB();
  const tx = db.transaction(['videos', 'clips', 'transcripts', 'settings'], 'readwrite');
  await tx.objectStore('videos').delete(videoId);
  await tx.objectStore('transcripts').delete(videoId);
  for (const key of [`ocrProgress:${videoId}`, `timingCheck:${videoId}`]) {
    await tx.objectStore('settings').delete(key);
  }
  const clipIndex = tx.objectStore('clips').index('by-video');
  const clipKeys = await clipIndex.getAllKeys(videoId);
  for (const key of clipKeys) {
    await tx.objectStore('clips').delete(key);
  }
  await tx.done;
}

// --- Transcripts ---

export async function getTranscript(videoId) {
  const db = await getDB();
  return db.get('transcripts', videoId);
}

export async function saveTranscript(record) {
  const db = await getDB();
  const payload = {
    videoId: record.videoId,
    lines: Array.isArray(record.lines) ? record.lines : [],
    languageCode: record.languageCode || 'zh',
    trackName: record.trackName || 'Chinese',
    isAutoGenerated: Boolean(record.isAutoGenerated),
    source: record.source || 'youtube',
    timingVersion: Number(record.timingVersion) || 0,
    fetchedAt: Date.now(),
  };
  await db.put('transcripts', payload);
  return payload;
}

export async function deleteTranscript(videoId) {
  const db = await getDB();
  await db.delete('transcripts', videoId);
}

export async function listTranscripts() {
  const db = await getDB();
  return db.getAll('transcripts');
}

// --- Clips / Stops ---

export async function listClipsForVideo(videoId) {
  const db = await getDB();
  const clips = await db.getAllFromIndex('clips', 'by-video', videoId);
  return clips.sort((a, b) => a.timestamp - b.timestamp);
}

export async function saveClip(clip) {
  const db = await getDB();
  const now = Date.now();
  const existing = clip.id ? await db.get('clips', clip.id) : null;
  const record = {
    id: clip.id || crypto.randomUUID?.() || `clip-${now}-${Math.random().toString(36).slice(2, 8)}`,
    videoId: clip.videoId,
    timestamp: Math.max(0, Number(clip.timestamp) || 0),
    lineStart: clip.lineStart != null ? Math.max(0, Number(clip.lineStart)) : existing?.lineStart ?? null,
    lineEnd: clip.lineEnd != null ? Math.max(0, Number(clip.lineEnd)) : existing?.lineEnd ?? null,
    sentence: (clip.sentence ?? existing?.sentence ?? '').trim(),
    sentenceTranslation: (clip.sentenceTranslation ?? existing?.sentenceTranslation ?? '').trim(),
    type: clip.type === 'character' ? 'character' : 'phrase',
    hanzi: (clip.hanzi || '').trim(),
    pinyin: (clip.pinyin || '').trim(),
    meaning: (clip.meaning || '').trim(),
    note: (clip.note || '').trim(),
    hskLevel: clip.hskLevel ?? existing?.hskLevel ?? null,
    freqRank: clip.freqRank ?? existing?.freqRank ?? null,
    episodeCount: clip.episodeCount ?? existing?.episodeCount ?? null,
    isChengyu: Boolean(clip.isChengyu ?? existing?.isChengyu ?? false),
    autoGenerated: Boolean(clip.autoGenerated ?? existing?.autoGenerated ?? false),
    createdAt: existing?.createdAt || now,
    updatedAt: now,
    lastGrade: existing?.lastGrade || null,
    reviewCount: existing?.reviewCount || 0,
  };
  await db.put('clips', record);
  return record;
}

export async function replaceAutoClipsForVideo(videoId, newStops) {
  const db = await getDB();
  const tx = db.transaction('clips', 'readwrite');
  const index = tx.store.index('by-video');
  const existing = await index.getAll(videoId);

  for (const clip of existing) {
    if (clip.autoGenerated) {
      await tx.store.delete(clip.id);
    }
  }

  const now = Date.now();
  const saved = [];
  for (const stop of newStops) {
    // The same phrase in the same episode keeps its grade and review count
    const before = existing.find((c) => c.autoGenerated && c.hanzi === stop.hanzi);
    const record = {
      id: stop.id || crypto.randomUUID?.() || `stop-${now}-${Math.random().toString(36).slice(2, 8)}`,
      videoId,
      timestamp: Math.max(0, Number(stop.timestamp) || 0),
      lineStart: Math.max(0, Number(stop.lineStart ?? stop.timestamp) || 0),
      lineEnd: Math.max(0, Number(stop.lineEnd ?? stop.timestamp) || 0),
      sentence: (stop.sentence || '').trim(),
      sentenceTranslation: (stop.sentenceTranslation || '').trim(),
      type: stop.type === 'character' ? 'character' : 'phrase',
      hanzi: (stop.hanzi || '').trim(),
      pinyin: (stop.pinyin || '').trim(),
      meaning: (stop.meaning || '').trim(),
      note: (stop.note || '').trim(),
      hskLevel: stop.hskLevel ?? null,
      freqRank: stop.freqRank ?? null,
      episodeCount: stop.episodeCount ?? 1,
      isChengyu: Boolean(stop.isChengyu),
      autoGenerated: true,
      createdAt: before?.createdAt || now,
      updatedAt: now,
      lastGrade: before?.lastGrade || null,
      lastReviewedAt: before?.lastReviewedAt || null,
      reviewCount: before?.reviewCount || 0,
    };
    await tx.store.put(record);
    saved.push(record);
  }

  await tx.done;
  return saved.sort((a, b) => a.timestamp - b.timestamp);
}

/**
 * Give an episode's on-screen subtitles better times. `improve` gets the saved transcript and answers
 * with { lines, timingVersion } and whatever else to save with it, or null to leave it as it is.
 * Lines, auto-generated stops and review cards move together in one transaction, so closing the app
 * or a second tab can never leave them half moved. Stops the learner captured by hand are never touched.
 */
export async function upgradeEpisodeTiming(videoId, improve) {
  const db = await getDB();
  const tx = db.transaction(['transcripts', 'clips', 'reviewDeck', 'settings'], 'readwrite');
  const saved = await tx.objectStore('transcripts').get(videoId);
  const better = saved?.lines?.length > 0 && saved.source === 'gemini-ocr' ? improve(saved) : null;
  if (better?.lines?.length > 0) {
    const { lines } = better;
    const now = Date.now();
    for (const clip of await tx.objectStore('clips').index('by-video').getAll(videoId)) {
      if (!clip.autoGenerated) continue;
      const next = retimeStop(clip, lines);
      if (next !== clip) {
        await tx.objectStore('clips').put({ ...next, updatedAt: now });
      } else if (!clip.reviewCount) {
        // Its line was a misreading or song lyrics, so there is nothing on screen to pause for
        await tx.objectStore('clips').delete(clip.id);
      }
    }
    for (const card of await tx.objectStore('reviewDeck').getAll()) {
      // Cards from hand-made clips have no line of their own
      const next = card.videoId === videoId && card.lineStart != null ? retimeStop(card, lines) : card;
      if (next !== card) await tx.objectStore('reviewDeck').put(next);
    }
    // Any manual nudge was compensating for the old timings, so start again from zero. Once: a close
    // look comes in many steps, and a nudge in between is there to stay
    if (!saved.untimed) await tx.objectStore('settings').put({ key: 'subtitleSyncOffset', value: 0 });
    await tx.objectStore('transcripts').put({ ...saved, ...better, fetchedAt: now });
  }
  await tx.done;
  return Boolean(better);
}

export async function saveClipTranslation(clipId, sentenceTranslation) {
  const clean = String(sentenceTranslation || '').trim();
  if (!clipId || !clean) return null;
  const db = await getDB();
  // Runs alongside the grade and schedule writes for the same answer, so read and write in one step
  const tx = db.transaction(['clips', 'reviewDeck'], 'readwrite');
  const existing = await tx.objectStore('clips').get(clipId);
  let updated = null;
  if (existing) {
    updated = { ...existing, sentenceTranslation: clean, updatedAt: Date.now() };
    await tx.objectStore('clips').put(updated);

    // Also keep matching reviewDeck card translation up to date
    const deckCard = existing.hanzi ? await tx.objectStore('reviewDeck').get(existing.hanzi) : null;
    if (deckCard) {
      await tx.objectStore('reviewDeck').put({
        ...deckCard,
        sentenceTranslation: clean,
        updatedAt: Date.now(),
      });
    }
  }
  await tx.done;
  return updated;
}

export async function recordClipQuizResult(clipId, grade) {
  if (!clipId) return null;
  const db = await getDB();
  const tx = db.transaction('clips', 'readwrite');
  const existing = await tx.store.get(clipId);
  const updated = existing
    ? {
        ...existing,
        lastGrade: grade,
        lastReviewedAt: Date.now(),
        reviewCount: (existing.reviewCount || 0) + 1,
        updatedAt: Date.now(),
      }
    : null;
  if (updated) await tx.store.put(updated);
  await tx.done;
  return updated;
}

export async function deleteClip(clipId) {
  const db = await getDB();
  await db.delete('clips', clipId);
}

// --- Review Deck (SM-2 Spaced Repetition) ---

async function recordTodayActivity() {
  const db = await getDB();
  const row = await db.get('settings', 'reviewDays');
  const days = Array.isArray(row?.value) ? row.value : [];
  const today = localDateKey();
  if (!days.includes(today)) {
    days.push(today);
    await db.put('settings', { key: 'reviewDays', value: days.slice(-365) });
  }
}

/**
 * Add or update a word in the SM-2 review deck whenever it is encountered or reviewed.
 * verdictOrGrade: 'correct' | 'close' | 'incorrect' | 'unknown' | 'perfect' | 'okay' | 'missed' | 'good' | 'hard' | 'again'
 */
export async function recordDeckReview(cardSource, verdictOrGrade) {
  const word = String(cardSource?.hanzi || cardSource?.word || '').trim();
  if (!word) return null;

  const db = await getDB();
  const isKnown = await db.get('knownWords', word);
  if (isKnown) return null;

  const tx = db.transaction('reviewDeck', 'readwrite');
  const existing = await tx.store.get(word);
  const rating = verdictToRating(verdictOrGrade);
  const sm2 = computeNextSM2(existing, rating);
  const record = { ...describeCard(cardSource, existing), ...sm2 };

  await tx.store.put(record);
  await tx.done;
  await recordTodayActivity();
  return record;
}

/** Everything on a review card except its schedule. */
function describeCard(cardSource, existing = null) {
  const word = String(cardSource.hanzi || cardSource.word).trim();
  const now = Date.now();
  return {
    word,
    hanzi: word,
    pinyin: (cardSource.pinyin || existing?.pinyin || '').trim(),
    meaning: (cardSource.meaning || existing?.meaning || '').trim(),
    sentence: (cardSource.sentence || existing?.sentence || '').trim(),
    sentenceTranslation: (
      cardSource.sentenceTranslation ||
      // A saved translation only fits the sentence it was written for
      (!cardSource.sentence || cardSource.sentence === existing?.sentence
        ? existing?.sentenceTranslation
        : '') ||
      ''
    ).trim(),
    note: (cardSource.note || existing?.note || '').trim(),
    videoId: cardSource.videoId || existing?.videoId || null,
    clipId: cardSource.id || cardSource.clipId || existing?.clipId || null,
    timestamp:
      cardSource.timestamp != null
        ? Number(cardSource.timestamp)
        : existing?.timestamp ?? 0,
    lineStart:
      cardSource.lineStart != null
        ? Number(cardSource.lineStart)
        : existing?.lineStart ?? null,
    lineEnd:
      cardSource.lineEnd != null
        ? Number(cardSource.lineEnd)
        : existing?.lineEnd ?? null,
    hskLevel: cardSource.hskLevel ?? existing?.hskLevel ?? null,
    isChengyu: Boolean(cardSource.isChengyu ?? existing?.isChengyu ?? false),
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };
}

export async function listReviewDeck() {
  const db = await getDB();
  const [cards, knownRows, starred] = await Promise.all([
    db.getAll('reviewDeck'),
    db.getAll('knownWords'),
    getStarredPhrases(),
  ]);
  const knownSet = new Set(knownRows.map((r) => r.word));
  const now = Date.now();

  return cards
    .filter((c) => !knownSet.has(c.word))
    .map((c) => ({ ...c, starredAt: starred[c.word] || 0 }))
    .sort((a, b) => {
      const aDue = (a.dueAt || 0) <= now;
      const bDue = (b.dueAt || 0) <= now;
      if (aDue !== bDue) return aDue ? -1 : 1;
      return (a.dueAt || 0) - (b.dueAt || 0);
    });
}

export async function getDueReviewCount() {
  const cards = await listReviewDeck();
  const now = Date.now();
  return cards.filter((c) => (c.dueAt || 0) <= now).length;
}

export async function deleteDeckCard(word) {
  const clean = String(word || '').trim();
  if (!clean) return;
  const db = await getDB();
  await db.delete('reviewDeck', clean);
}

// --- Starred Phrases (in the settings store, so no schema bump) ---

export async function getStarredPhrases() {
  return getSetting(STARRED_KEY, {});
}

/** Star or unstar a phrase. A starred one always has a review card, even if its quiz was never answered. */
export async function setPhraseStar(cardSource, isStarred) {
  const word = String(cardSource?.hanzi || cardSource?.word || '').trim();
  if (!word) return;
  const db = await getDB();
  const tx = db.transaction(['settings', 'reviewDeck'], 'readwrite');
  const row = await tx.objectStore('settings').get(STARRED_KEY);
  const { [word]: _, ...starred } = row?.value || {};
  if (isStarred) starred[word] = Date.now();
  await tx.objectStore('settings').put({ key: STARRED_KEY, value: starred });
  if (isStarred && !(await tx.objectStore('reviewDeck').get(word))) {
    await tx.objectStore('reviewDeck').put({ ...describeCard(cardSource), dueAt: Date.now() });
  }
  await tx.done;
}

// --- Known Words ---

export async function getKnownWordsSet() {
  const db = await getDB();
  const rows = await db.getAll('knownWords');
  return new Set(rows.map((r) => r.word));
}

/**
 * Collect simplified words already queued in other episodes or the review deck
 * so new episode analysis favors genuinely fresh conversational Mandarin.
 */
export async function getAlreadySeenWordsSet(excludeVideoId = null) {
  const db = await getDB();
  const [clips, deck] = await Promise.all([
    db.getAll('clips'),
    db.getAll('reviewDeck'),
  ]);
  const seen = new Set();
  for (const c of clips) {
    if (excludeVideoId && c.videoId === excludeVideoId) continue;
    const w = String(c?.hanzi || '').trim();
    if (w) seen.add(w);
  }
  for (const d of deck) {
    const w = String(d?.word || d?.hanzi || '').trim();
    if (w) seen.add(w);
  }
  return seen;
}

export async function listKnownWords() {
  const db = await getDB();
  const rows = await db.getAll('knownWords');
  return rows.sort((a, b) => (b.markedAt || 0) - (a.markedAt || 0));
}

export async function markWordKnown(word) {
  const clean = String(word || '').trim();
  if (!clean) return;
  const db = await getDB();
  const tx = db.transaction(['knownWords', 'reviewDeck'], 'readwrite');
  await tx.objectStore('knownWords').put({ word: clean, markedAt: Date.now() });
  await tx.objectStore('reviewDeck').delete(clean);
  await tx.done;
}

export async function unmarkWordKnown(word) {
  const clean = String(word || '').trim();
  if (!clean) return;
  const db = await getDB();
  await db.delete('knownWords', clean);
}

// --- Phrase Feedback (stored in existing settings store to avoid blocking open tabs on schema bumps) ---

async function readPhraseFeedbackStore() {
  const db = await getDB();
  const row = await db.get('settings', PHRASE_FEEDBACK_KEY);
  return row?.value && typeof row.value === 'object' ? row.value : {};
}

export async function getPhraseFeedback(word) {
  const clean = String(word || '').trim();
  if (!clean) return null;
  const store = await readPhraseFeedbackStore();
  return store[clean] || null;
}

export async function savePhraseFeedback({
  word,
  rating,
  pinyin = '',
  meaning = '',
  videoId = null,
  sentence = '',
  hskLevel = null,
  isChengyu = false,
  source = 'teach_card',
}) {
  const clean = String(word || '').trim();
  if (!clean || (rating !== 'useful' && rating !== 'not_useful')) return null;
  const db = await getDB();
  const row = await db.get('settings', PHRASE_FEEDBACK_KEY);
  const store = row?.value && typeof row.value === 'object' ? { ...row.value } : {};
  const existing = store[clean] || null;
  const now = Date.now();
  const record = {
    word: clean,
    rating,
    pinyin: String(pinyin || existing?.pinyin || '').trim(),
    meaning: String(meaning || existing?.meaning || '').trim(),
    videoId: videoId || existing?.videoId || null,
    sentence: String(sentence || existing?.sentence || '').trim(),
    hskLevel: hskLevel ?? existing?.hskLevel ?? null,
    isChengyu: Boolean(isChengyu ?? existing?.isChengyu ?? false),
    source: source || existing?.source || 'teach_card',
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };
  store[clean] = record;
  await db.put('settings', { key: PHRASE_FEEDBACK_KEY, value: store });
  return record;
}

export async function deletePhraseFeedback(word) {
  const clean = String(word || '').trim();
  if (!clean) return;
  const db = await getDB();
  const row = await db.get('settings', PHRASE_FEEDBACK_KEY);
  const store = row?.value && typeof row.value === 'object' ? { ...row.value } : {};
  if (!(clean in store)) return;
  delete store[clean];
  await db.put('settings', { key: PHRASE_FEEDBACK_KEY, value: store });
}

export async function listPhraseFeedback() {
  const store = await readPhraseFeedbackStore();
  return Object.values(store)
    .filter((row) => row && row.word && (row.rating === 'useful' || row.rating === 'not_useful'))
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

export async function getPhraseFeedbackMap() {
  const rows = await listPhraseFeedback();
  const map = new Map();
  for (const row of rows) {
    map.set(row.word, row.rating);
  }
  return map;
}

// --- Stats ---

export async function getStudyStats() {
  const db = await getDB();
  const [knownRows, deckCards, videos, reviewDaysRow] = await Promise.all([
    db.getAll('knownWords'),
    listReviewDeck(),
    db.getAll('videos'),
    db.get('settings', 'reviewDays'),
  ]);
  const now = Date.now();
  const dueCount = deckCards.filter((c) => (c.dueAt || 0) <= now).length;
  const streak = computeStreak(reviewDaysRow?.value || []);

  return {
    knownCount: knownRows.length,
    deckCount: deckCards.length,
    dueCount,
    videoCount: videos.length,
    streak,
  };
}

// --- Export / Import JSON ---

export async function exportAllData() {
  const db = await getDB();
  const [videos, clips, transcripts, reviewDeck, knownWords, settings] = await Promise.all([
    db.getAll('videos'),
    db.getAll('clips'),
    db.getAll('transcripts'),
    db.getAll('reviewDeck'),
    db.getAll('knownWords'),
    db.getAll('settings'),
  ]);

  return {
    app: 'Dramaclip',
    schemaVersion: DB_VERSION,
    exportedAt: new Date().toISOString(),
    data: {
      videos,
      clips,
      transcripts,
      reviewDeck,
      knownWords,
      settings,
    },
  };
}

export async function importAllData(payload) {
  const data = payload?.data;
  if (!data || typeof data !== 'object') {
    throw new Error('Invalid backup file format.');
  }

  const db = await getDB();
  const stores = ['videos', 'clips', 'transcripts', 'reviewDeck', 'knownWords', 'settings'];
  const tx = db.transaction(stores, 'readwrite');

  let importedCounts = {};
  for (const storeName of stores) {
    const items = Array.isArray(data[storeName]) ? data[storeName] : [];
    for (const item of items) {
      if (item && typeof item === 'object') {
        await tx.objectStore(storeName).put(item);
      }
    }
    importedCounts[storeName] = items.length;
  }

  // Accept legacy v4 backups that stored phraseFeedback as a top-level array
  if (Array.isArray(data.phraseFeedback) && data.phraseFeedback.length > 0) {
    const row = await tx.objectStore('settings').get(PHRASE_FEEDBACK_KEY);
    const merged = row?.value && typeof row.value === 'object' ? { ...row.value } : {};
    for (const entry of data.phraseFeedback) {
      if (entry?.word && (entry.rating === 'useful' || entry.rating === 'not_useful')) {
        merged[entry.word] = entry;
      }
    }
    await tx.objectStore('settings').put({ key: PHRASE_FEEDBACK_KEY, value: merged });
  }

  // A new device has already picked its own stops for these episodes, so clear the ones that are
  // neither in the backup nor reviewed. Otherwise both sets would quiz
  const restoredIds = new Set((data.clips || []).map((clip) => clip?.id));
  for (const video of data.videos || []) {
    if (!video?.id) continue;
    for (const clip of await tx.objectStore('clips').index('by-video').getAll(video.id)) {
      if (clip.autoGenerated && !clip.reviewCount && !restoredIds.has(clip.id)) {
        await tx.objectStore('clips').delete(clip.id);
      }
    }
  }

  await tx.done;
  return importedCounts;
}

// --- Dictionary Cache ---

export async function getDictionaryCache(name) {
  const db = await getDB();
  return db.get('dictionaries', name);
}

export async function setDictionaryCache(name, version, data) {
  const db = await getDB();
  await db.put('dictionaries', {
    name,
    version,
    data,
    cachedAt: Date.now(),
  });
}

// --- Stroke Data Cache (for offline Hanzi Writer) ---

export async function loadStrokeData(char) {
  const db = await getDB();
  const cached = await db.get('strokeCache', char);
  if (cached?.data) {
    return { data: cached.data, fromCache: true };
  }

  const url = `${HANZI_CDN_BASE}/${encodeURIComponent(char)}.json`;
  const resp = await fetch(url);
  if (!resp.ok) {
    throw new Error(`Stroke data unavailable for "${char}" (HTTP ${resp.status})`);
  }
  const data = await resp.json();

  try {
    await db.put('strokeCache', { char, data, cachedAt: Date.now() });
  } catch {
    // Non-fatal if storage quota is full
  }

  return { data, fromCache: false };
}

export async function preloadStrokeDataForChars(chars) {
  const unique = [...new Set(chars)];
  await Promise.allSettled(unique.map((ch) => loadStrokeData(ch)));
}

// --- One-time Fresh Start Reset ---

/**
 * Clear all user-specific progress stores while keeping offline dictionary & stroke caches.
 * Used when bumping CLIENT_EPOCH so every visitor starts fresh with clean defaults.
 */
export async function resetUserProgressForFreshStart() {
  const db = await getDB();
  const stores = ['videos', 'clips', 'transcripts', 'reviewDeck', 'knownWords', 'settings'];
  const tx = db.transaction(stores, 'readwrite');
  for (const name of stores) {
    await tx.objectStore(name).clear();
  }
  await tx.done;
}

// --- Settings ---

export async function getSetting(key, defaultValue = null) {
  const db = await getDB();
  const row = await db.get('settings', key);
  return row ? row.value : defaultValue;
}

export async function setSetting(key, value) {
  const db = await getDB();
  await db.put('settings', { key, value });
}
