/** public/data/scenes.json: where else the shows say a quiz phrase, as { hanzi: [[videoId, start, line, english]] }. */
import { saysPhrase } from './words.mjs';

const PER_PHRASE = 4;

/** Lines where the characters of a phrase are something else, which no dictionary can tell. Found by reading the scenes. */
const SOMETHING_ELSE = {
  千万: /千万分|[一二三几百]千万/,
  就算: /这钱就算|条件就算|月就算|就算了|就算是证明/,
  算了: /怎么算了|跟你算了/,
  算了吧: /怎么算了吧/,
  就要: /英国就要|赚钱就要/,
  不行: /行不行/,
  不过: /[打戴忙醒比说]不过/,
  不过来: /醒不过来/,
  不许: /不许主任/,
  下来: /[活保留]下来/,
  个人: /[一二两三四五六七八九十几多整每哪那这有像变是见了招]个人/,
  人才: /一表人才/,
  作为: /大有作为/,
  家伙: /大家伙/,
  踏实: /踏踏实实/,
  无所谓: /怎么祥/, // misread from the picture
};

/** The English caption that is on screen for most of a line. */
function englishFor({ start, dur }, english = []) {
  let best = { overlap: 0, text: '' };
  for (const caption of english) {
    const overlap = Math.min(start + dur, caption.start + caption.dur) - Math.max(start, caption.start);
    if (overlap > best.overlap) best = { overlap, text: caption.text };
  }
  return best.overlap >= dur / 2 ? best.text : '';
}

/** Whole sentences of an easy length come first, and a translation helps. */
function rate(text, english) {
  const size = text.match(/[\u4e00-\u9fff]/g).length;
  const isWhole = /^[A-Z"'].*[.?!]["']?$/.test(english);
  return (isWhole ? 4 : 0) + (english ? 2 : 0) + (size >= 6 && size <= 16 ? 3 : 0) + (size < 4 ? -4 : 0) - (/\s/.test(text) ? 1 : 0);
}

/** `episodes` are all episodes of all series, each with its videoId, lines, stops and english. */
export function buildScenes(episodes, isWord, isSimplified = () => true) {
  const phrases = new Map();
  for (const { stops } of episodes) {
    for (const { hanzi, pinyin, sentence } of stops) {
      const phrase = phrases.get(hanzi) || { hanzi, pinyin, seen: new Set(), found: [] };
      phrase.seen.add(sentence); // the quiz shows this one already, and shows repeat their own scenes
      phrases.set(hanzi, phrase);
    }
  }
  for (const { videoId, lines, english } of episodes) {
    for (const line of lines) {
      const text = line.text.trim();
      if (!isSimplified(text)) continue;
      for (const phrase of phrases.values()) {
        if (!text.includes(phrase.hanzi) || phrase.seen.has(text) || SOMETHING_ELSE[phrase.hanzi]?.test(text) || !saysPhrase(text, phrase, isWord)) continue;
        phrase.seen.add(text);
        const translation = englishFor(line, english);
        phrase.found.push({ videoId, scene: [videoId, line.start, text, translation], rating: rate(text, translation) });
      }
    }
  }
  const scenes = {};
  for (const { hanzi, found } of phrases.values()) {
    found.sort((a, b) => b.rating - a.rating);
    const perEpisode = new Map();
    for (const { videoId, scene } of found) perEpisode.set(videoId, [...(perEpisode.get(videoId) || []), scene]);
    // One of every episode first, then the second ones
    const inTurns = found.map((_, i) => [...perEpisode.values()].map((list) => list[i])).flat().filter(Boolean);
    if (inTurns.length > 0) scenes[hanzi] = inTurns.slice(0, PER_PHRASE);
  }
  return scenes;
}
