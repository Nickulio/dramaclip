import { deletePhraseFeedback, savePhraseFeedback } from './db.js';

/** Thumbs up and down stay on this device, where they help to pick phrases. */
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
  return savePhraseFeedback({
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
}

export async function clearPhraseFeedback(word) {
  const clean = String(word || '').trim();
  if (clean) await deletePhraseFeedback(clean);
}
