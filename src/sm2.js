/**
 * SM-2 Spaced Repetition Scheduler for DramaClip Review Deck.
 *
 * Ratings:
 *  - 'again' ("I don't know" / wrong answer / handwriting missed) -> SM-2 quality 1
 *  - 'hard'  (close answer / handwriting okay)                    -> SM-2 quality 3
 *  - 'good'  (correct answer / handwriting perfect)               -> SM-2 quality 4
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const TEN_MIN_MS = 10 * 60 * 1000;

export function verdictToRating(verdictOrGrade) {
  switch (verdictOrGrade) {
    case 'correct':
    case 'perfect':
    case 'good':
      return 'good';
    case 'close':
    case 'okay':
    case 'hard':
      return 'hard';
    default:
      return 'again';
  }
}

export function computeNextSM2(prevCard, rating, now = Date.now()) {
  const prevReps = Number(prevCard?.repetitions) || 0;
  const prevInterval = Number(prevCard?.intervalDays) || 0;
  const prevEase = Number(prevCard?.easeFactor) || 2.5;

  const quality = rating === 'good' ? 4 : rating === 'hard' ? 3 : 1;

  let repetitions = prevReps;
  let intervalDays = prevInterval;
  let easeFactor = prevEase;
  let dueAt = now;

  if (rating === 'again') {
    repetitions = 0;
    intervalDays = 0;
    easeFactor = Math.max(1.3, Number((prevEase - 0.2).toFixed(2)));
    // Keep due almost immediately (10 min, still shown as due in review queue right away if <= now or soon)
    dueAt = now;
  } else if (rating === 'hard') {
    repetitions = prevReps + 1;
    intervalDays =
      prevReps === 0
        ? 1
        : Math.max(1, Math.round(Math.max(1, prevInterval) * 1.2));
    easeFactor = Math.max(1.3, Number((prevEase - 0.14).toFixed(2)));
    dueAt = now + intervalDays * DAY_MS;
  } else {
    // 'good'
    if (prevReps === 0) {
      intervalDays = 1;
    } else if (prevReps === 1) {
      intervalDays = 6;
    } else {
      intervalDays = Math.max(1, Math.round(prevInterval * prevEase));
    }
    repetitions = prevReps + 1;
    // Standard SM-2 ease update for quality = 4: EF' = EF + (0.1 - (5-q)*(0.08 + (5-q)*0.02)) = EF + 0.0
    const delta = 0.1 - (5 - quality) * (0.08 + (5 - quality) * 0.02);
    easeFactor = Math.max(1.3, Number((prevEase + delta).toFixed(2)));
    dueAt = now + intervalDays * DAY_MS;
  }

  return {
    repetitions,
    intervalDays,
    easeFactor,
    dueAt,
    lastRating: rating,
    lastReviewedAt: now,
    reviewCount: (Number(prevCard?.reviewCount) || 0) + 1,
  };
}

export function formatDueLabel(dueAt, now = Date.now()) {
  if (!dueAt || dueAt <= now + TEN_MIN_MS) return 'Due now';
  const diffMs = dueAt - now;
  const days = Math.round(diffMs / DAY_MS);
  if (days <= 1) return 'Tomorrow';
  if (days < 30) return `In ${days} days`;
  const months = Math.round(days / 30);
  return months === 1 ? 'In 1 month' : `In ${months} months`;
}

export function ratingLabel(rating) {
  switch (rating) {
    case 'good':
      return 'Good';
    case 'hard':
      return 'Hard';
    case 'again':
      return 'Again';
    default:
      return '';
  }
}

/**
 * Compute consecutive-day review streak from an array of YYYY-MM-DD local date strings.
 */
export function computeStreak(dateStrings, now = new Date()) {
  if (!Array.isArray(dateStrings) || dateStrings.length === 0) return 0;
  const set = new Set(dateStrings);

  const toKey = (d) => {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  };

  const cursor = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (!set.has(toKey(cursor))) {
    // Allow streak to remain active if user reviewed yesterday
    cursor.setDate(cursor.getDate() - 1);
    if (!set.has(toKey(cursor))) return 0;
  }

  let streak = 0;
  while (set.has(toKey(cursor))) {
    streak += 1;
    cursor.setDate(cursor.getDate() - 1);
  }
  return streak;
}

export function localDateKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}
