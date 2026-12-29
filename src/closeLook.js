/**
 * Puts subtitles that were read once a second right where they come and go. Read like that a card can
 * be half a second off, and more where Gemini lost count of the seconds. So every second with dialogue
 * gets a close look: eight pictures, one after the other (`mode: 'time'` of /api/ocr-subs).
 */
import { similarity } from './retimeStops.js';

/** Saved with a transcript once a close look has timed some of its lines, or all of them. */
export const PARTLY_TIMED_VERSION = 0.25;
export const CLOSE_LOOK_TIMING_VERSION = 0.5;

const PICTURES = 8; // in a look, which lasts one second
const MAX_LOOKS = 10; // the most Gemini takes at once
const MARGIN_SECONDS = 1; // around a rough card. Whatever is still up at the edge is followed further
const FOLLOW_SECONDS = 6; // past the end of a range, for its last card
const RANGE_SECONDS = 60;
// Measured against the pictures themselves: Gemini sees a card come a touch early, and go a little late
const COMES_LATER = 0.02;
const GOES_EARLIER = 0.08;
const SHORTEST_SECONDS = 0.4;

const HANZI_RE = /[\u3400-\u4DBF\u4E00-\u9FFF]/;
const toHundredths = (seconds) => Number(seconds.toFixed(2));
const endOf = (line) => line.start + line.dur;
const lengthOf = (text) => text.replace(/\s/g, '').length;

/**
 * Cut an episode into ranges of whole seconds, to look at one after the other. Each cut goes through
 * the longest pause around there, so that no card is up on both sides.
 */
export function planLooks(lines) {
  const ranges = [];
  const end = Math.max(0, ...lines.map((line) => Math.ceil(endOf(line) + MARGIN_SECONDS)));
  for (let from = 0; from < end; ) {
    let until = Math.min(end, from + RANGE_SECONDS);
    let longest = -Infinity;
    lines.forEach((line, i) => {
      const next = lines[i + 1];
      const middle = next && Math.round((endOf(line) + next.start) / 2);
      if (until === end || !next || middle < from + RANGE_SECONDS / 2 || middle > from + RANGE_SECONDS) return;
      const pause = next.start - endOf(line);
      if (pause > longest) [longest, until] = [pause, middle];
    });
    if (lines.some((line) => line.start < until && endOf(line) > from)) ranges.push([from, until]);
    from = until;
  }
  return ranges;
}

/**
 * Tells texts apart. In small pictures a character is easily misread, so close is good enough. Only two
 * lines that were both read at full size are never the same, however close.
 */
function makeIsSame(known) {
  return (a, b) => a === b || (Boolean(a && b) && !(known.has(a) && known.has(b)) && similarity(a, b) >= 0.7);
}

/** Ask for all these moments. Clips that follow each other go apart, or Gemini mixes up their texts. */
async function lookAt(moments, look, seen) {
  const order = [...moments].sort((a, b) => (Math.floor(a) % 2) - (Math.floor(b) % 2) || a - b);
  const count = Math.ceil(order.length / MAX_LOOKS);
  await Promise.all(
    Array.from({ length: count }, async (_, k) => {
      const batch = order.filter((_, i) => i % count === k);
      const texts = await look(batch);
      batch.forEach((at, i) => {
        if (texts?.[i]?.length === PICTURES) seen.set(at, texts[i].map((text) => (HANZI_RE.test(text) ? text : '')));
      });
    })
  );
}

/**
 * What still needs a look. Shown a second in which a card comes up late, Gemini tends to see it in all
 * eight pictures, so a change right between two seconds may be anywhere near: look half a second
 * earlier. And a card that is still up at the edge of what was looked at goes on out there.
 */
function findOpenMoments(seen, isSame, from, until, step) {
  const open = new Set();
  for (const [at, pictures] of seen) {
    if (!Number.isInteger(at)) continue;
    const next = seen.get(at + 1);
    const last = pictures[PICTURES - 1];
    if (next && !seen.has(at + 0.5) && !isSame(last, next[0])) open.add(at + 0.5);
    for (let k = 1; k <= step; k++) {
      if (!next && last && at + k < until + FOLLOW_SECONDS) open.add(at + k);
      if (!seen.has(at - 1) && pictures[0] && at - k >= Math.max(0, from - 1)) open.add(at - k);
    }
  }
  return [...open].filter((at) => !seen.has(at));
}

/**
 * The text in every picture from the first second to the last, one after the other. Where two looks
 * disagree, Gemini saw a card before it came or after it was gone: the opposite hardly ever happens.
 */
function lineUp(seen, known, isSame, first, last) {
  const pictures = Array((last - first + 1) * PICTURES).fill('');
  const put = (at, texts) => pictures.splice((at - first) * PICTURES, PICTURES, ...texts);
  for (const [at, texts] of seen) if (Number.isInteger(at)) put(at, texts);
  for (const [at, texts] of seen) {
    if (Number.isInteger(at)) continue;
    const from = (at - first) * PICTURES;
    const old = pictures[from + PICTURES / 2 - 1];
    put(at, texts.map((text, i) => {
      const other = pictures[from + i];
      if (!text || !other) return '';
      if (isSame(other, text)) return known.has(text) ? text : other;
      return isSame(other, old) ? other : text;
    }));
  }
  return pictures;
}

/** Stretches of pictures that show the same: { at, length, texts }, with one empty text where there is none. */
function findStretches(pictures, isSame) {
  const stretches = [];
  pictures.forEach((text, i) => {
    const last = stretches[stretches.length - 1];
    if (last && isSame(last.texts[last.texts.length - 1], text)) last.texts.push(text);
    else stretches.push({ at: i, texts: [text] });
  });
  // A single odd picture in the middle of a card is a slip
  for (let i = stretches.length - 2; i > 0; i--) {
    const [before, odd, after] = stretches.slice(i - 1, i + 2);
    if (odd.texts.length > 1 || !isSame(before.texts[before.texts.length - 1], after.texts[0])) continue;
    before.texts.push(...odd.texts, ...after.texts);
    stretches.splice(i, 2);
  }
  return stretches;
}

/** The text most of these pictures show. */
function mostSeen(texts) {
  const votes = new Map();
  for (const text of texts) votes.set(text, (votes.get(text) || 0) + 1);
  return [...votes].sort((a, b) => b[1] - a[1])[0]?.[0] || '';
}

/** Whether a text from small pictures can be a misread `line`. Of two characters, one is enough. */
function isLike(text, line, least = lengthOf(text) <= 2 ? 0.5 : 0.6) {
  const isAsLong = Math.abs(lengthOf(line) - lengthOf(text)) <= Math.max(1, lengthOf(text) / 4);
  return isAsLong && similarity(text, line) >= least;
}

/** Whether all but a character or so of `text` is also in the longer `other`. */
function isPartOf(text, other) {
  const [length, longer] = [lengthOf(text), lengthOf(other)];
  return longer > length && (similarity(text, other) * (length + longer)) / 2 >= length * 0.75;
}

/**
 * Give every stretch the text of its line. The lines were read at full size, so they know it better:
 * a text that comes close to a line nearby is that line. Unless it is longer or shorter, and the line
 * shows up itself: then there really are two, like "谢谢" after "谢谢你".
 */
function nameStretches(stretches, lines, known, first) {
  const named = stretches.map(({ at, texts }) => {
    const most = mostSeen(texts);
    const exact = most && mostSeen(texts.filter((text) => known.has(text)));
    return { at, length: texts.length, text: exact || most, isKnown: Boolean(exact) };
  });
  return named.map((stretch) => {
    const { at, text, isKnown } = stretch;
    if (!text || isKnown) return stretch;
    const distance = (time) => Math.abs(time - first - at / PICTURES);
    const isUpItself = (line) =>
      named.some((other) => other.isKnown && other.text === line.text && distance(first + other.at / PICTURES) < 4);
    const [best] = lines
      .filter((line) => distance(line.start) < 4)
      .filter((line) => {
        if (isUpItself(line)) return isLike(text, line.text) && lengthOf(line.text) === lengthOf(text);
        // Nothing else shows this line, so it takes less to believe that this is it
        return (
          isLike(text, line.text) ||
          (distance(line.start) < 2 && (isLike(text, line.text, 0.4) || isPartOf(line.text, text)))
        );
      })
      .sort((a, b) => similarity(b.text, text) - similarity(a.text, text));
    return best ? { ...stretch, text: best.text, isKnown: true } : stretch;
  });
}

/** Turn the pictures into cards. */
function cardsFrom(pictures, lines, known, isSame, first) {
  const cards = [];
  const stretches = nameStretches(findStretches(pictures, isSame), lines, known, first);
  stretches.forEach(({ at, length, text, isKnown }, i) => {
    if (!text) return;
    const until = at + length;
    const last = cards[cards.length - 1];
    if (last?.text === text && at - last.until <= PICTURES / 2) {
      last.until = until;
      return;
    }
    if (!isKnown) {
      // A long text that only one look saw is a slip, or a sign. A part of the text next to it was half
      // read while that one was fading in or out. Either way it is the card next to it that is up.
      const isDoubtful = lengthOf(text) > 4 && Math.floor(at / PICTURES) === Math.floor((until - 1) / PICTURES);
      const before = last?.until === at ? last : null;
      const after = stretches[i + 1]?.text ? stretches[i + 1] : null;
      const [host] = [before, after]
        .filter((other) => other && (isDoubtful || isPartOf(text, other.text)))
        .sort((a, b) => similarity(b.text, text) - similarity(a.text, text));
      if (host && host === before) before.until = until;
      else if (host) stretches[i + 1] = { ...after, at, length: length + after.length };
      if (host || isDoubtful) return;
    }
    if (length > (isKnown ? 1 : 2)) cards.push({ at, until, text });
  });
  const startOf = (card) => toHundredths(first + card.at / PICTURES + COMES_LATER);
  return cards.map((card, i) => {
    const next = cards[i + 1];
    // A gap this short would only make the pinyin blink
    const isFollowed = next && next.at - card.until <= 2;
    const end = isFollowed ? startOf(next) : first + card.until / PICTURES - GOES_EARLIER;
    // Nobody could read a card that is gone in a blink, so some of it was missed
    const longest = next ? startOf(next) - startOf(card) : Infinity;
    const dur = Math.max(end - startOf(card), Math.min(SHORTEST_SECONDS, longest));
    return { start: startOf(card), dur: toHundredths(dur), text: card.text };
  });
}

/**
 * Time the cards that come up between `from` and `until`. `look` gets up to ten moments, and answers with
 * the subtitles in the eight pictures of the second from each on, or null when there is no answer to be
 * had. Without enough answers, or when they show something else than what was read, this gives null.
 */
export async function timeCards(lines, look, [from, until]) {
  const seconds = [];
  for (let at = Math.max(0, from - 1); at < until; at++) {
    if (lines.some((line) => line.start - MARGIN_SECONDS < at + 1 && endOf(line) + MARGIN_SECONDS > at)) seconds.push(at);
  }
  if (seconds.length === 0) return [];

  const known = new Set(lines.map((line) => line.text));
  const isSame = makeIsSame(known);
  const seen = new Map();
  await lookAt(seconds, look, seen);
  if (seen.size < seconds.length * 0.9) return null;
  for (let round = 0; round < 3; round++) {
    const open = findOpenMoments(seen, isSame, from, until, round === 0 ? 1 : 3);
    if (open.length === 0) break;
    await lookAt(open, look, seen);
  }

  const first = Math.floor(Math.min(...seen.keys()));
  const pictures = lineUp(seen, known, isSame, first, Math.floor(Math.max(...seen.keys())));
  const own = lines.filter((line) => line.start >= from && line.start < until);
  const wasSeen = (line) =>
    pictures.some((text, i) => text && Math.abs(first + i / PICTURES - line.start) < 4 && isLike(text, line.text));
  if (own.filter(wasSeen).length < own.length * 0.6) return null;
  return cardsFrom(pictures, lines, known, isSame, first).filter((card) => card.start >= from && card.start < until);
}

/**
 * Put the cards of a range in the place of its rough lines. `untimed` are the ranges that are still
 * rough. A line there that is really one of these cards goes, one that is in the way makes room, and
 * one from here that did not turn up near the cut must belong over there.
 */
export function replaceRange(lines, cards, [from, until], untimed = []) {
  const isSame = makeIsSame(new Set(lines.map((line) => line.text)));
  const isRoughAt = (time) => untimed.some(([a, b]) => time >= a && time < b);
  const isTwin = (line, reach) =>
    cards.some((card) => Math.abs(card.start - line.start) < reach && isSame(card.text, line.text));
  const others = lines.flatMap((line) => {
    if (line.start < from || line.start >= until) return isTwin(line, isRoughAt(line.start) ? 2 : 0.5) ? [] : [line];
    if (isTwin(line, 4)) return [];
    if (line.start - from < 2 && isRoughAt(from - 1)) return [{ ...line, start: line.start - 2 }];
    if (until - line.start < 2 && isRoughAt(until)) return [{ ...line, start: line.start + 2 }];
    return [];
  });
  const all = [...others, ...cards].sort((a, b) => a.start - b.start);
  for (let i = 0; i + 1 < all.length; i++) {
    const [line, next] = [all[i], all[i + 1]];
    const overlap = endOf(line) - next.start;
    if (overlap <= 0) continue;
    if (isRoughAt(next.start) && !isRoughAt(line.start) && next.dur - overlap >= 0.3) {
      all[i + 1] = { ...next, start: toHundredths(endOf(line)), dur: toHundredths(next.dur - overlap) };
    } else {
      all[i] = { ...line, dur: toHundredths(next.start - line.start) };
    }
  }
  return all.filter((line) => line.dur > 0);
}
