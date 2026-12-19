import { deletePhraseFeedback, savePhraseFeedback } from './db.js';

function sendFeedbackBeacon(payload) {
  if (typeof fetch !== 'function') return;
  try {
    fetch('/api/feedback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      keepalive: true,
    }).catch(() => {
      // Non-fatal: feedback is already persisted locally in IndexedDB
    });
  } catch {
    // Non-fatal when offline or fetch is unavailable
  }
}

export async function submitPhraseFeedback({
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
  const saved = await savePhraseFeedback({
    word,
    rating,
    pinyin,
    meaning,
    videoId,
    sentence,
    hskLevel,
    isChengyu,
    source,
  });

  if (saved) {
    sendFeedbackBeacon({
      word: saved.word,
      rating: saved.rating,
      pinyin: saved.pinyin,
      meaning: saved.meaning,
      videoId: saved.videoId,
      hskLevel: saved.hskLevel,
      isChengyu: saved.isChengyu,
      source: saved.source,
    });
  }

  return saved;
}

export async function clearPhraseFeedback(word, source = 'teach_card') {
  const clean = String(word || '').trim();
  if (!clean) return;
  await deletePhraseFeedback(clean);
  sendFeedbackBeacon({ word: clean, rating: 'cleared', source });
}
