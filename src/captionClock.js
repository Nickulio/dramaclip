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
