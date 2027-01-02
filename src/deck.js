/** Which review cards are for the same phrase, and how a card says where it is from and when it is back. */

/** 好不好？ and 好 不好 are one phrase. */
export const cardKey = (word) => String(word || '').replace(/[\s\p{P}\p{S}]+/gu, '') || String(word || '').trim();

/** One card for each phrase: the one with the longest history. `extra` are the others. */
export function splitTwins(cards) {
  const byKey = new Map();
  const extra = [];
  const history = (card) => [card.reviewCount || 0, -(card.createdAt || 0)];
  for (const card of cards) {
    const key = cardKey(card.word);
    const other = byKey.get(key);
    if (!other) {
      byKey.set(key, card);
      continue;
    }
    const [mine, theirs] = [history(card), history(other)];
    const isLonger = mine[0] !== theirs[0] ? mine[0] > theirs[0] : mine[1] > theirs[1];
    extra.push(isLonger ? other : card);
    if (isLonger) byKey.set(key, card);
  }
  return { cards: [...byKey.values()], extra };
}

const DAY_MS = 24 * 60 * 60 * 1000;
const SOON_MS = 10 * 60 * 1000;

/** "Comes back in 3 days", counted in days of the calendar. */
export function describeDue(dueAt, now = Date.now()) {
  if (!dueAt || dueAt <= now + SOON_MS) return 'Due now';
  const midnight = (time) => new Date(time).setHours(0, 0, 0, 0);
  const days = Math.round((midnight(dueAt) - midnight(now)) / DAY_MS);
  if (days <= 0) return 'Comes back later today';
  if (days === 1) return 'Comes back tomorrow';
  if (days < 30) return `Comes back in ${days} days`;
  const months = Math.round(days / 30);
  return `Comes back in ${months === 1 ? '1 month' : `${months} months`}`;
}
