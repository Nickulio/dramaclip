/**
 * Exact subtitle timing from a video's own captions. Official uploads are captioned to the same
 * cards as the Chinese burned into the picture, so even an English track says to the millisecond
 * when each card is up. Gemini then only has to read what is on screen during each of them.
 *
 * A cue is [start, end, what is being said]. Shared by the /api endpoints and the episode reader.
 */
import { splitCardText } from './ocrLines.js';

const HANZI_RE = /[\u3400-\u4DBF\u4E00-\u9FFF]/g;
const SONG_RE = /[♪♫♬]/;

// One request to Gemini: short enough to finish well within Vercel's limit
const PART_SECONDS = 90;
const PART_CUES = 45;
// Captions often end a few frames before the burned-in text does
const HOLD_SECONDS = 0.1;

const round = (n) => Number(n.toFixed(2));
const hanziOf = (text) => String(text || '').match(HANZI_RE) || [];
const overlap = (a, b) => Math.min(a[1], b[1]) - Math.max(a[0], b[0]);

/** Every moment a subtitle is on screen. `hintLines` say what is being said, if the track itself can't. */
export function buildCues(lines, hintLines = lines) {
  const cues = [];
  let from = 0;
  for (const { start, dur, text } of lines) {
    // Songs have no dialogue subtitle, and their lyrics make poor vocabulary
    if (SONG_RE.test(text) || !(dur > 0)) continue;
    const cue = [round(start), round(start + dur), ''];
    const prev = cues[cues.length - 1];
    if (prev && cue[0] - prev[0] < 0.05) {
      // Two captions up at once, such as a line and a sign: still one moment
      prev[1] = Math.max(prev[1], cue[1]);
      if (hintLines === lines) prev[2] = `${prev[2]} / ${text}`;
      continue;
    }
    if (prev && prev[1] > cue[0]) prev[1] = cue[0];
    if (hintLines === lines) {
      cue[2] = text;
    } else {
      while (from < hintLines.length && hintLines[from].start + hintLines[from].dur <= cue[0]) from++;
      for (let i = from; i < hintLines.length && hintLines[i].start < cue[1]; i++) {
        const hint = [hintLines[i].start, hintLines[i].start + hintLines[i].dur];
        if (overlap(hint, cue) > 0.4 * Math.min(cue[1] - cue[0], hint[1] - hint[0])) {
          cue[2] = `${cue[2]} ${hintLines[i].text}`.trim();
        }
      }
    }
    cues.push(cue);
  }
  return cues;
}

/** Split an episode into parts for Gemini. Stretches without any dialogue are never sent. */
export function planParts(cues) {
  const parts = [];
  for (const cue of cues) {
    const part = parts[parts.length - 1];
    if (part && cue[1] - part.cues[0][0] <= PART_SECONDS && part.cues.length < PART_CUES) {
      part.cues.push(cue);
    } else {
      parts.push({ cues: [cue] });
    }
  }
  return parts.map(({ cues: own }) => ({ start: own[0][0], end: own[own.length - 1][1], cues: own }));
}

const firstCard = (text) => splitCardText(String(text || '').split('/')[0])[0];

/**
 * Turn what Gemini read during each cue into subtitle cards with the captions' exact times.
 * Now and then one caption covers two cards. Those come as "first / second" and share its time.
 */
export function cardsFromReading(cues, texts) {
  const cards = [];
  cues.forEach(([start, end], i) => {
    const pieces = texts[i].split('/').flatMap(splitCardText).filter((piece) => hanziOf(piece).length > 0);
    // A neighbour's subtitle that slipped in next to the right one
    if (pieces.length > 1 && pieces[pieces.length - 1] === firstCard(texts[i + 1])) pieces.pop();
    const weights = pieces.map((piece) => hanziOf(piece).length + 1);
    const total = weights.reduce((sum, n) => sum + n, 0);
    let at = start;
    pieces.forEach((text, k) => {
      const until = k === pieces.length - 1 ? end : at + ((end - start) * weights[k]) / total;
      const prev = cards[cards.length - 1];
      // One card can stay up through two captions
      if (prev?.text === text && at - prev.end < 0.6) prev.end = until;
      else cards.push({ start: at, end: until, text });
      at = until;
    });
  });
  return cards.map((card, i) => {
    const until = holdUntil(card.end, cards[i + 1]?.start);
    return { start: round(card.start), dur: round(round(until) - round(card.start)), text: card.text };
  });
}

/** Hold a card for a moment, or right up to the next one when a gap would only make the pinyin blink. */
function holdUntil(end, next = Infinity) {
  return next - end < 2 * HOLD_SECONDS ? next : end + HOLD_SECONDS;
}

/**
 * How closely a Chinese caption track says what is burned into the picture, from 0 to 1.
 * Some "Chinese" tracks are machine translated back from English and match only loosely.
 */
export function matchToScreen(trackLines, cards) {
  let same = 0;
  let total = 0;
  for (const card of cards) {
    const chars = hanziOf(card.text);
    const span = [card.start, card.start + card.dur];
    const rest = trackLines
      .filter((l) => overlap([l.start, l.start + l.dur], span) > 0.15)
      .flatMap((l) => hanziOf(l.text));
    for (const ch of chars) {
      const at = rest.indexOf(ch);
      if (at >= 0) {
        rest.splice(at, 1);
        same += 1;
      }
    }
    total += chars.length;
  }
  return total > 0 ? same / total : 0;
}

/**
 * Give cards that were timed by eye the exact times of the captions they line up with, for when the
 * captions only turn up after an episode has been read. Cards without a partner keep their rough
 * time, and if the two do not line up at all the cards come back unchanged.
 */
export function snapToCues(cards, cues) {
  if (cards.length === 0 || cues.length === 0) return cards;
  const nearest = (t) => {
    let lo = 0;
    let hi = cues.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cues[mid][0] < t) lo = mid + 1;
      else hi = mid;
    }
    return Math.min(Math.abs(cues[lo][0] - t), lo > 0 ? Math.abs(cues[lo - 1][0] - t) : Infinity);
  };

  // Gemini tends to be early or late by a steady amount, so find that first
  let shift = 0;
  let best = Infinity;
  for (let tenths = -20; tenths <= 20; tenths++) {
    const miss = cards.reduce((sum, c) => sum + Math.min(1, nearest(c.start + tenths / 10)), 0) + Math.abs(tenths) * 0.01;
    if (miss < best) [best, shift] = [miss, tenths / 10];
  }

  // Walk both lists together, pairing cards with cues for the smallest total miss.
  // A card may cover two cues, and two cards may share one cue.
  const start = (i) => cards[i].start + shift;
  const end = (i) => cards[i].start + cards[i].dur + shift;
  const miss = (i1, i2, j1, j2) => {
    const early = Math.abs(start(i1) - cues[j1][0]);
    return early > 2.5 ? Infinity : early + 0.5 * Math.min(2, Math.abs(end(i2) - cues[j2][1]));
  };
  const n = cards.length;
  const m = cues.length;
  const cost = Array.from({ length: n + 1 }, () => new Float64Array(m + 1).fill(Infinity));
  const step = Array.from({ length: n + 1 }, () => new Uint8Array(m + 1));
  cost[0][0] = 0;
  for (let i = 0; i <= n; i++) {
    for (let j = 0; j <= m; j++) {
      const options = [
        [i > 0 ? cost[i - 1][j] + 1.2 : Infinity, 1], // card without a cue
        [j > 0 ? cost[i][j - 1] + 0.5 : Infinity, 2], // cue without a card
        [i > 0 && j > 0 ? cost[i - 1][j - 1] + miss(i - 1, i - 1, j - 1, j - 1) : Infinity, 3],
        [i > 0 && j > 1 ? cost[i - 1][j - 2] + miss(i - 1, i - 1, j - 2, j - 1) + 0.4 : Infinity, 4],
        [i > 1 && j > 0 ? cost[i - 2][j - 1] + miss(i - 2, i - 1, j - 1, j - 1) + 0.4 : Infinity, 5],
      ];
      for (const [value, kind] of options) if (value < cost[i][j]) [cost[i][j], step[i][j]] = [value, kind];
    }
  }

  const timed = [];
  const place = (card, from, until, text = card.text) => timed.push({ ...card, text, start: from, dur: until - from });
  let paired = 0;
  for (let i = n, j = m; i > 0 || j > 0; ) {
    const kind = step[i][j];
    const card = cards[i - 1];
    if (kind === 1) {
      place(card, start(i - 1), end(i - 1));
    } else if (kind === 3) {
      place(card, cues[j - 1][0], cues[j - 1][1]);
      paired += 1;
    } else if (kind === 4) {
      const [first, second] = [cues[j - 2], cues[j - 1]];
      // One entry over two cues: hand each cue its side of the pause that fits their lengths best
      const share = (first[1] - first[0]) / (first[1] - first[0] + second[1] - second[0]);
      const gaps = [...card.text.matchAll(/\s+/g)].sort(
        (a, b) => Math.abs(a.index / card.text.length - share) - Math.abs(b.index / card.text.length - share)
      );
      if (gaps.length > 0) {
        place(card, first[0], first[1], card.text.slice(0, gaps[0].index));
        place(card, second[0], second[1], card.text.slice(gaps[0].index).trim());
      } else {
        place(card, first[0], second[1]);
      }
      paired += 1;
    } else if (kind === 5) {
      const [from, until] = cues[j - 1];
      const border = Math.min(until - 0.3, Math.max(from + 0.3, start(i - 1)));
      place(cards[i - 2], from, border);
      place(card, border, until);
      paired += 2;
    }
    if (kind === 1 || kind >= 3) i -= kind === 5 ? 2 : 1;
    if (kind === 2 || kind >= 3) j -= kind === 4 ? 2 : 1;
  }
  if (paired < cards.length * 0.6) return cards;

  timed.sort((a, b) => a.start - b.start);
  return timed.map((c, i) => {
    const until = holdUntil(c.start + c.dur, timed[i + 1]?.start);
    return { ...c, start: round(c.start), dur: round(Math.max(0.2, round(until) - round(c.start))) };
  });
}
