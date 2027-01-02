import { toPinyin } from './pinyin.js';
import {
  COLLOQUIAL_MEANING_RE,
  CONVERSATIONAL_PHRASES,
  CONVERSATIONAL_PHRASE_KEYS,
  NOISE_MEANING_RE,
} from './conversationalPhrases.js';
import { stopTiming } from './retimeStops.js';
import { isFree } from './spacing.js';

const HANZI_WORD_RE = /^[\u3400-\u4DBF\u4E00-\u9FFF]+$/;
const MIN_SPACING_SECONDS = 90;

/**
 * Ultra-common grammatical particles, pronouns, interjections, bare copulas,
 * and Day-1 textbook filler words skipped during stop selection so learners
 * get real, high-value conversational phrases instead of basic glue words.
 */
const STOP_WORDS = new Set([
  '的', '了', '吗', '呢', '啊', '吧', '呀', '哦', '噢', '哈', '哈哈', '嗯', '哎', '哎呀',
  '嘛', '啦', '哇', '呗', '哪', '呐', '呃', '嘿', '喂', '哟', '唉', '哼', '啧',
  '我', '你', '您', '他', '她', '它', '我们', '你们', '他们', '她们', '咱们', '自己', '大家', '人家',
  '这', '那', '这个', '那个', '这些', '那些', '这里', '那里', '这儿', '那儿', '这么', '那么',
  '这样', '那样', '这种', '那种', '这边', '那边',
  '是', '不是', '在', '有', '没有', '没', '不', '别', '不要', '不用', '不能', '不会', '不想',
  '也', '都', '就', '还', '又', '再', '很', '太', '真', '挺', '非常', '最', '更', '才', '只',
  '已经', '还是', '就是', '可是', '但是', '因为', '所以', '如果', '然后', '虽然', '而且', '或者',
  '把', '被', '给', '和', '跟', '与', '对', '从', '到', '向', '为', '于', '比', '让', '叫', '用',
  '一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '两', '个', '些', '点', '一下', '一点',
  '什么', '怎么', '怎样', '为什么', '谁', '哪儿', '哪里', '几', '多少', '哪个', '哪些',
  '得', '地', '着', '过', '会', '能', '要', '想', '去', '来', '说', '看', '听', '做', '好', '行',
  '人', '大', '小', '多', '少', '上', '下', '里', '中', '年', '月', '日', '天', '号', '次', '种',
  '今天', '明天', '昨天', '现在', '时候', '东西', '地方', '问题', '事情', '时间', '一起', '一直',
  '知道', '觉得', '可以', '应该', '喜欢', '开始', '可能', '必须', '需要', '感觉', '意思', '起来',
  '出来', '进来', '回来', '过去', '过来', '下去', '上去',
  '你好', '谢谢', '再见', '您好', '早上好', '晚安', '对不起',
]);

function createWordSegmenter() {
  if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
    return new Intl.Segmenter('zh', { granularity: 'word' });
  }
  return null;
}

/**
 * Segment a line into Hanzi word tokens using Intl.Segmenter('zh', { granularity: 'word' }),
 * detect curated everyday spoken Mandarin phrases directly (even when missing from CC-CEDICT),
 * and detect multi-word colloquial phrases & chengyu present in CC-CEDICT.
 */
function extractLineTokens(simplifiedText, segmenter, lexicon) {
  const baseTokens = [];

  if (segmenter) {
    for (const seg of segmenter.segment(simplifiedText)) {
      if (!seg.isWordLike) continue;
      const w = seg.segment.trim();
      if (HANZI_WORD_RE.test(w)) {
        baseTokens.push(w);
      }
    }
  } else {
    const matches = simplifiedText.match(/[\u3400-\u4DBF\u4E00-\u9FFF]+/g) || [];
    for (const chunk of matches) baseTokens.push(chunk);
  }

  const found = new Set(baseTokens);

  // 1. Direct scan for curated everyday conversational phrases (longest-first)
  for (const phrase of CONVERSATIONAL_PHRASE_KEYS) {
    if (simplifiedText.includes(phrase)) {
      found.add(phrase);
    }
  }

  // 2. Detect contiguous multi-word phrases & chengyu in CC-CEDICT (2 to 4 adjacent segments)
  for (let i = 0; i < baseTokens.length; i++) {
    let combined = baseTokens[i];
    for (let j = i + 1; j < Math.min(baseTokens.length, i + 4); j++) {
      combined += baseTokens[j];
      if (combined.length > 6) break;
      const entry = lexicon.cedict[combined];
      if (entry) {
        const meaning = entry[1] || '';
        const isIdiom = Boolean(entry[2]);
        const isColloq = COLLOQUIAL_MEANING_RE.test(meaning);
        if (
          isIdiom ||
          isColloq ||
          CONVERSATIONAL_PHRASES[combined] ||
          lexicon.hsk[combined] ||
          lexicon.freq[combined]
        ) {
          found.add(combined);
        }
      }
    }
  }

  // 3. Sliding 4-character windows inside contiguous Hanzi runs for idioms/chengyu
  const runs = simplifiedText.match(/[\u3400-\u4DBF\u4E00-\u9FFF]{4,}/g) || [];
  for (const run of runs) {
    for (let i = 0; i <= run.length - 4; i++) {
      const quad = run.slice(i, i + 4);
      const entry = lexicon.cedict[quad];
      if (entry && (entry[2] || COLLOQUIAL_MEANING_RE.test(entry[1] || ''))) {
        found.add(quad);
      }
    }
  }

  return {
    baseTokens,
    candidates: [...found],
  };
}

function lookupEnhancedWord(word, lexicon) {
  const conv = CONVERSATIONAL_PHRASES[word] || null;
  const base = lexicon.lookupWord(word);

  if (!conv && !base) return null;

  const meaning = conv && !base?.isChecked ? conv[1] : base.meaning;
  if (!meaning) return null;
  if (!conv && NOISE_MEANING_RE.test(meaning)) return null;

  const isColloquial = Boolean(conv) || COLLOQUIAL_MEANING_RE.test(meaning);

  return {
    word,
    pinyin: (base?.isChecked && base.pinyin) || conv?.[0] || base?.pinyin || toPinyin(word),
    meaning,
    isChengyu: Boolean(base?.isChengyu),
    isConversational: isColloquial,
    convTier: conv ? conv[2] : 0,
    hskLevel: base?.hskLevel ?? lexicon.hsk[word] ?? null,
    freqRank: base?.freqRank ?? lexicon.freq[word] ?? null,
  };
}

/**
 * Score a candidate word/phrase around REAL conversational usefulness:
 * - Curated everyday spoken drama phrases & reactions (highest priority)
 * - CC-CEDICT colloquial/figurative/slang register markers
 * - General subtitle dialogue frequency (SUBTLEX/OpenSubtitles top-10k)
 * - Practical HSK 2-5 balance (without letting Day-1 textbook words crowd out phrases)
 * - Multi-word phrase preference (strongly penalizes bare single characters)
 * - Moderate chengyu boost (so literary 4-char idioms don't bury everyday speech)
 * - User usefulness feedback from Teach Card ratings
 */
function scoreCandidate({
  word,
  hskLevel,
  freqRank,
  episodeCount,
  isChengyu,
  isConversational,
  convTier,
  feedbackRating = null,
  alreadySeen = false,
  isExcluded = false,
}) {
  let score = 0;

  // 1. Curated everyday spoken Chinese boost (always beats generic single nouns/adverbs)
  if (convTier === 1) score += 68;
  else if (convTier === 2) score += 58;
  else if (isConversational) score += 22;

  // 2. General dialogue frequency (top 10,000 spoken subtitles)
  if (freqRank != null) {
    if (freqRank <= 120) {
      score += 8; // Ultra-common glue (often already familiar)
    } else if (freqRank <= 1800) {
      score += 24; // Everyday core dialogue sweet spot
    } else if (freqRank <= 4500) {
      score += 22;
    } else if (freqRank <= 7500) {
      score += 16;
    } else {
      score += 10;
    }
  }

  // 3. Practical HSK weighting (favor HSK 3-5, lighter on basic HSK 1-2)
  if (hskLevel === 1) score += 8;
  else if (hskLevel === 2) score += 14;
  else if (hskLevel === 3) score += 18;
  else if (hskLevel === 4) score += 20;
  else if (hskLevel === 5) score += 16;
  else if (hskLevel === 6) score += 12;

  // 4. Episode recurrence (hearing it 2+ times in one episode makes it stick)
  score += Math.min(16, Math.log2(1 + episodeCount) * 6.5);

  // 5. Multi-word phrase priority over bare single characters
  if (word.length >= 2 && word.length <= 4) {
    score += 16;
  } else if (word.length === 1) {
    score -= 18;
  } else if (word.length >= 5) {
    score += 10;
  }

  // 6. Moderate chengyu boost (keeps expressive idioms in the mix without drowning spoken speech)
  if (isChengyu) {
    score += convTier ? 8 : 22;
  }

  // 7. User usefulness feedback loop
  if (feedbackRating === 'not_useful') {
    score -= 45;
  } else if (feedbackRating === 'useful') {
    score += 8;
  }

  // 8. Cross-episode freshness (nudge already-learned phrases aside so every episode teaches new ones)
  if (alreadySeen) {
    score -= 34;
  }
  if (isExcluded) {
    score -= 100;
  }

  return Number(score.toFixed(2));
}

function lineHanziLength(text) {
  const m = String(text || '').match(/[\u3400-\u4DBF\u4E00-\u9FFF]/g);
  return m ? m.length : 0;
}

function buildStopFromOccurrence(cand, occ, extra = {}) {
  const { lineStart, lineEnd, stopTimestamp } = stopTiming(occ.line, occ.line.nextStart);
  return {
    id: `auto-${cand.word}-${Math.round(stopTimestamp * 10)}`,
    hanzi: cand.word,
    pinyin: cand.info.pinyin || toPinyin(cand.word),
    meaning: extra.meaning || cand.info.meaning,
    note: extra.note || '',
    hskLevel: cand.info.hskLevel,
    freqRank: cand.info.freqRank,
    episodeCount: cand.episodeCount,
    isChengyu: cand.info.isChengyu,
    isConversational: Boolean(cand.info.isConversational || extra.isCurated),
    isCurated: Boolean(extra.isCurated),
    score: cand.score,
    type: cand.word.length === 1 ? 'character' : 'phrase',
    timestamp: stopTimestamp,
    lineStart,
    lineEnd,
    sentence: occ.simplifiedLine,
    lineIndex: occ.index,
    autoGenerated: true,
  };
}

/**
 * Check if a candidate word substantially duplicates an already-selected phrase
 * (e.g., picking both 没关系 and 关系, or 算了 and 算了吧).
 */
function overlapsSelected(selectedStops, word) {
  return selectedStops.some((existing) => {
    if (existing.hanzi === word) return true;
    if (word.length >= 2 && existing.hanzi.length >= 2) {
      return existing.hanzi.includes(word) || word.includes(existing.hanzi);
    }
    return false;
  });
}

/**
 * Analyze a full episode transcript and pick the top N conversational learning stops
 * spaced >= minSpacingSeconds apart. Also returns the top candidate pool so an optional
 * LLM curator can pick the most natural everyday spoken phrases with usage notes.
 * `keptStops` are quizzes that are there already: the new ones stay away from them. With `onlyChecked`, for
 * the shows of the library, a word has to have a meaning in glosses.json, and to stand on its own in the line.
 */
export function analyzeTranscript({
  lines,
  lexicon,
  knownWords = new Set(),
  seenWords = new Set(),
  excludeWords = new Set(),
  feedbackMap = new Map(),
  targetCount = 10,
  minSpacingSeconds = MIN_SPACING_SECONDS,
  keptStops = [],
  keptSpacingSeconds = minSpacingSeconds,
  onlyChecked = false,
}) {
  const segmenter = createWordSegmenter();
  const cleanLines = (Array.isArray(lines) ? lines : [])
    .filter((l) => l && l.text && Number.isFinite(l.start))
    .map((l, i, all) => ({ ...l, nextStart: all[i + 1]?.start }));

  const wordOccurrences = new Map();
  const allRecognizedWords = new Set();
  const knownInEpisode = new Set();

  // Pass 1: Segment every line and gather base tokens + phrase/conversational candidates
  const parsedLines = cleanLines.map((line, index) => {
    const simplifiedLine = lexicon.toSimplified(line.text);
    const { baseTokens, candidates } = extractLineTokens(simplifiedLine, segmenter, lexicon);
    const hanziCount = lineHanziLength(simplifiedLine);

    for (const tok of baseTokens) {
      if (lexicon.cedict[tok] || lexicon.hsk[tok] || CONVERSATIONAL_PHRASES[tok]) {
        allRecognizedWords.add(tok);
        if (knownWords.has(tok) || STOP_WORDS.has(tok)) {
          knownInEpisode.add(tok);
        }
      }
    }

    return {
      index,
      line,
      simplifiedLine,
      baseTokens,
      candidates,
      hanziCount,
    };
  });

  // Pass 2: Build occurrence lists for eligible candidates
  for (const item of parsedLines) {
    const unknownTokensInLine = new Set(
      item.baseTokens.filter(
        (t) =>
          !STOP_WORDS.has(t) &&
          !knownWords.has(t) &&
          Boolean(lexicon.cedict[t] || CONVERSATIONAL_PHRASES[t])
      )
    );

    for (const word of item.candidates) {
      if (STOP_WORDS.has(word)) continue;
      if (knownWords.has(word)) continue;

      // 身份 in 身份证 is no word of its own there
      const isPart = () => item.baseTokens.some((t) => t.length > word.length && t.includes(word) && lexicon.cedict[t]);
      if (onlyChecked && (!lexicon.lookupWord(word)?.isChecked || isPart())) continue;

      const info = lookupEnhancedWord(word, lexicon);
      if (!info) continue;

      // Require some signal of real usefulness
      const isSignalWord =
        info.isConversational ||
        info.hskLevel != null ||
        info.freqRank != null ||
        info.isChengyu ||
        word.length >= 2;
      if (!isSignalWord) continue;

      let bucket = wordOccurrences.get(word);
      if (!bucket) {
        bucket = { info, lines: [] };
        wordOccurrences.set(word, bucket);
      }

      if (bucket.lines[bucket.lines.length - 1]?.index !== item.index) {
        const otherUnknowns = Math.max(
          0,
          unknownTokensInLine.size - (unknownTokensInLine.has(word) ? 1 : 0)
        );
        bucket.lines.push({
          index: item.index,
          line: item.line,
          simplifiedLine: item.simplifiedLine,
          hanziCount: item.hanziCount,
          otherUnknowns,
        });
      }
    }
  }

  // Pass 3: Score every candidate word
  const rankedCandidates = [];
  for (const [word, bucket] of wordOccurrences.entries()) {
    const { info, lines: occLines } = bucket;
    const episodeCount = occLines.length;

    // Non-conversational, non-HSK, non-top10k, non-chengyu words must repeat at least twice
    if (
      !info.isConversational &&
      info.hskLevel == null &&
      info.freqRank == null &&
      !info.isChengyu &&
      episodeCount < 2
    ) {
      continue;
    }

    const score = scoreCandidate({
      word,
      hskLevel: info.hskLevel,
      freqRank: info.freqRank,
      episodeCount,
      isChengyu: info.isChengyu,
      isConversational: info.isConversational,
      convTier: info.convTier,
      feedbackRating: feedbackMap?.get?.(word) || null,
      alreadySeen: seenWords?.has?.(word) || false,
      isExcluded: excludeWords?.has?.(word) || false,
    });

    // Prefer clear natural drama lines (5-22 chars, fewest other unknown words, avoid chant/spam lines)
    const sortedLines = [...occLines].sort((a, b) => {
      const quality = (occ) => {
        let q = 0;
        if (occ.hanziCount >= 5 && occ.hanziCount <= 22) q += 10;
        else if (occ.hanziCount >= 3 && occ.hanziCount <= 30) q += 5;
        else q -= 4;
        const repeats = occ.simplifiedLine.split(word).length - 1;
        if (repeats >= 3) q -= 12;
        q -= occ.otherUnknowns * 2.5;
        return q;
      };
      return quality(b) - quality(a);
    });

    rankedCandidates.push({
      word,
      info,
      episodeCount,
      score,
      occurrences: sortedLines,
    });
  }

  rankedCandidates.sort((a, b) => b.score - a.score);

  // Pass 4: Chapter-bucket spreading so the FIRST quiz arrives early (~2-3 min)
  // and every section of the episode stays evenly paced with zero long dead zones.
  const desired = Math.max(1, Math.min(30, Number(targetCount) || 10));
  const maxChengyu = Math.max(2, Math.floor(desired * 0.25));
  const maxSingleChar = Math.max(1, Math.floor(desired * 0.15));
  let selectedChengyu = 0;
  let selectedSingleChar = 0;
  const selectedStops = [];
  const isRoomAt = (time) =>
    isFree(time, selectedStops, minSpacingSeconds) && isFree(time, keptStops, keptSpacingSeconds);
  const usedLineIndices = new Set();

  const firstStart = cleanLines.length > 0 ? Math.max(0, Number(cleanLines[0].start) || 0) : 0;
  const lastEnd = cleanLines.length > 0
    ? Math.max(firstStart + 60, Number(cleanLines[cleanLines.length - 1].start || 0) + Number(cleanLines[cleanLines.length - 1].dur || 0))
    : 600;
  const chapterLen = (lastEnd - firstStart) / desired;

  for (let b = 0; b < desired; b++) {
    const winStart = firstStart + b * chapterLen;
    const winEnd = firstStart + (b + 1) * chapterLen;

    for (const cand of rankedCandidates) {
      if (cand.info.isChengyu && !cand.info.convTier && selectedChengyu >= maxChengyu) continue;
      if (cand.word.length === 1 && selectedSingleChar >= maxSingleChar) continue;
      if (overlapsSelected([...keptStops, ...selectedStops], cand.word)) continue;

      let chosenOcc = null;
      for (const occ of cand.occurrences) {
        if (usedLineIndices.has(occ.index)) continue;
        const { stopTimestamp } = stopTiming(occ.line, occ.line.nextStart);
        if (stopTimestamp < winStart || stopTimestamp > winEnd) continue;
        if (isRoomAt(stopTimestamp)) {
          chosenOcc = occ;
          break;
        }
      }
      if (!chosenOcc) continue;

      usedLineIndices.add(chosenOcc.index);
      if (cand.info.isChengyu && !cand.info.convTier) selectedChengyu += 1;
      if (cand.word.length === 1) selectedSingleChar += 1;
      selectedStops.push(buildStopFromOccurrence(cand, chosenOcc));
      break;
    }
  }

  // Backfill any chapters that didn't match a spaced candidate
  for (const cand of rankedCandidates) {
    if (selectedStops.length >= desired) break;
    if (cand.info.isChengyu && !cand.info.convTier && selectedChengyu >= maxChengyu) continue;
    if (cand.word.length === 1 && selectedSingleChar >= maxSingleChar) continue;
    if (overlapsSelected([...keptStops, ...selectedStops], cand.word)) continue;

    let chosenOcc = null;
    for (const occ of cand.occurrences) {
      if (usedLineIndices.has(occ.index)) continue;
      const { stopTimestamp } = stopTiming(occ.line, occ.line.nextStart);
      if (isRoomAt(stopTimestamp)) {
        chosenOcc = occ;
        break;
      }
    }

    if (!chosenOcc) continue;

    usedLineIndices.add(chosenOcc.index);
    if (cand.info.isChengyu && !cand.info.convTier) selectedChengyu += 1;
    if (cand.word.length === 1) selectedSingleChar += 1;

    selectedStops.push(buildStopFromOccurrence(cand, chosenOcc));
  }

  selectedStops.sort((a, b) => a.timestamp - b.timestamp);

  // Build top candidate pool (prefer multi-char phrases) for optional Gemini conversational curation
  const curatorPool = [];
  for (const cand of rankedCandidates) {
    if (curatorPool.length >= 40) break;
    if (cand.word.length === 1 && curatorPool.length < 40) continue;
    if (curatorPool.some((x) => x.word.includes(cand.word) || cand.word.includes(x.word))) continue;
    const bestOcc = cand.occurrences[0];
    if (!bestOcc) continue;
    curatorPool.push({
      word: cand.word,
      pinyin: cand.info.pinyin,
      meaning: cand.info.meaning,
      hskLevel: cand.info.hskLevel,
      freqRank: cand.info.freqRank,
      episodeCount: cand.episodeCount,
      isConversational: cand.info.isConversational,
      isChengyu: cand.info.isChengyu,
      score: cand.score,
      sentence: bestOcc.simplifiedLine,
      _raw: cand,
    });
  }

  const lastLine = cleanLines[cleanLines.length - 1];
  const durationSeconds = lastLine
    ? Math.round((lastLine.start || 0) + (lastLine.dur || 0))
    : 0;

  // Build evenly-spaced dialogue sample lines across 0% -> 100% of the episode so Gemini can
  // also discover vivid everyday phrases that CC-CEDICT or Intl.Segmenter might miss!
  const sampleLines = [];
  const richLines = parsedLines.filter(
    (item) => item.hanziCount >= 6 && item.hanziCount <= 28
  );
  const maxSamples = 45;
  if (richLines.length <= maxSamples) {
    for (const item of richLines) sampleLines.push(item.simplifiedLine);
  } else {
    const step = richLines.length / maxSamples;
    for (let i = 0; i < maxSamples; i++) {
      sampleLines.push(richLines[Math.floor(i * step)].simplifiedLine);
    }
  }

  const totalUniqueWords = allRecognizedWords.size;
  const knownCount = knownInEpisode.size;
  const knownPercent =
    totalUniqueWords > 0 ? Math.round((knownCount / totalUniqueWords) * 100) : 0;

  return {
    stops: selectedStops,
    candidates: curatorPool,
    sampleLines,
    parsedLines,
    stats: {
      totalLines: cleanLines.length,
      durationSeconds,
      totalUniqueWords,
      knownCount,
      knownPercent,
      totalCandidates: rankedCandidates.length,
      spacingSeconds: minSpacingSeconds,
      freshCount: selectedStops.filter((s) => !seenWords?.has?.(s.hanzi)).length,
    },
  };
}

/**
 * Find the best real occurrence of ANY Gemini-picked Chinese phrase inside the full
 * episode transcript (even expressions absent from CC-CEDICT), guaranteeing 100% real timestamps.
 */
function findDirectOccurrence(word, parsedLines, usedLineIndices, takenStops, minSpacingSeconds) {
  const hits = [];
  for (const item of parsedLines) {
    if (!item.simplifiedLine.includes(word)) continue;
    if (usedLineIndices.has(item.index)) continue;
    hits.push(item);
  }
  if (hits.length === 0) return null;
  // Prefer clear 5-24 char lines with natural pacing
  hits.sort((a, b) => {
    const q = (x) => (x.hanziCount >= 5 && x.hanziCount <= 24 ? 10 : x.hanziCount >= 3 ? 4 : 0);
    return q(b) - q(a);
  });
  for (const item of hits) {
    const { stopTimestamp } = stopTiming(item.line, item.line.nextStart);
    if (isFree(stopTimestamp, takenStops, minSpacingSeconds)) {
      return {
        index: item.index,
        line: item.line,
        simplifiedLine: item.simplifiedLine,
        hanziCount: item.hanziCount,
        episodeCount: hits.length,
      };
    }
  }
  return null;
}

/**
 * Merge Gemini-curated conversational phrase picks (from candidates OR directly spotted in
 * dialogue lines!) back into timed, spaced stops, then backfill from local picks if needed.
 */
export function buildStopsFromCuratedPicks({
  curatorPool,
  parsedLines = [],
  lexicon = null,
  fallbackStops = [],
  picks = [],
  targetCount = 10,
  minSpacingSeconds = MIN_SPACING_SECONDS,
  keptStops = [],
}) {
  const desired = Math.max(1, Math.min(30, Number(targetCount) || 10));
  const poolMap = new Map(curatorPool.map((item) => [item.word, item._raw]));
  const selectedStops = [];
  const taken = () => [...keptStops, ...selectedStops];
  const usedLineIndices = new Set();

  // 1. Place curated picks first in the order Gemini ranked them
  for (const pick of picks) {
    if (selectedStops.length >= desired) break;
    const word = String(pick?.word || '').trim();
    if (!word || overlapsSelected(taken(), word)) continue;

    const cand = poolMap.get(word);
    if (cand) {
      let chosenOcc = null;
      for (const occ of cand.occurrences) {
        if (usedLineIndices.has(occ.index)) continue;
        const { stopTimestamp } = stopTiming(occ.line, occ.line.nextStart);
        if (isFree(stopTimestamp, taken(), minSpacingSeconds)) {
          chosenOcc = occ;
          break;
        }
      }
      if (!chosenOcc) continue;
      usedLineIndices.add(chosenOcc.index);
      selectedStops.push({
        ...buildStopFromOccurrence(cand, chosenOcc, {
          meaning: pick.meaning || cand.info.meaning,
          note: pick.note || '',
          isCurated: true,
        }),
        phraseLabel: pick.label || '',
      });
      continue;
    }

    // Direct discovery from episode dialogue (even if missing from CC-CEDICT!)
    if (parsedLines.length > 0) {
      const hit = findDirectOccurrence(
        word,
        parsedLines,
        usedLineIndices,
        taken(),
        minSpacingSeconds
      );
      if (!hit) continue;
      usedLineIndices.add(hit.index);
      const { lineStart, lineEnd, stopTimestamp } = stopTiming(hit.line, hit.line.nextStart);
      const info = lexicon ? lookupEnhancedWord(word, lexicon) : null;
      selectedStops.push({
        id: `auto-${word}-${Math.round(stopTimestamp * 10)}`,
        hanzi: word,
        pinyin: info?.pinyin || toPinyin(word),
        meaning: pick.meaning || info?.meaning || '',
        note: pick.note || '',
        phraseLabel: pick.label || 'Spoken',
        hskLevel: info?.hskLevel ?? null,
        freqRank: info?.freqRank ?? null,
        episodeCount: hit.episodeCount,
        isChengyu: Boolean(info?.isChengyu),
        isConversational: true,
        isCurated: true,
        score: 99,
        type: word.length === 1 ? 'character' : 'phrase',
        timestamp: stopTimestamp,
        lineStart,
        lineEnd,
        sentence: hit.simplifiedLine,
        lineIndex: hit.index,
        autoGenerated: true,
      });
    }
  }

  // 2. Backfill from local conversational stops if spacing eliminated any pick
  for (const fb of fallbackStops) {
    if (selectedStops.length >= desired) break;
    if (overlapsSelected(taken(), fb.hanzi)) continue;
    if (fb.lineIndex != null && usedLineIndices.has(fb.lineIndex)) continue;
    if (!isFree(fb.timestamp, taken(), minSpacingSeconds)) continue;
    selectedStops.push(fb);
    if (fb.lineIndex != null) usedLineIndices.add(fb.lineIndex);
  }

  return selectedStops.sort((a, b) => a.timestamp - b.timestamp);
}
