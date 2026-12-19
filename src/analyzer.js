import { pinyin as computePinyin } from 'pinyin-pro';

const HANZI_WORD_RE = /^[\u3400-\u4DBF\u4E00-\u9FFF]+$/;
const MIN_SPACING_SECONDS = 90;

/**
 * Ultra-common grammatical particles, pronouns, interjections, and bare copulas
 * skipped during automatic stop selection so learners get meaningful everyday words & phrases.
 */
const STOP_WORDS = new Set([
  '的', '了', '吗', '呢', '啊', '吧', '呀', '哦', '噢', '哈', '哈哈', '嗯', '哎', '哎呀',
  '嘛', '啦', '哇', '呗', '哪', '呐', '呃', '嘿', '喂', '哟', '唉',
  '我', '你', '您', '他', '她', '它', '我们', '你们', '他们', '她们', '咱们',
  '这', '那', '这个', '那个', '这些', '那些', '这里', '那里', '这儿', '那儿', '这么', '那么',
  '是', '不是', '在', '有', '没有', '没', '不', '别', '也', '都', '就', '还', '又', '再',
  '很', '太', '真', '挺', '非常', '最', '更', '才', '只', '已经',
  '把', '被', '给', '和', '跟', '与', '对', '从', '到', '向', '为', '于', '比', '让', '叫',
  '一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '两', '个', '些', '点',
  '什么', '怎么', '怎样', '为什么', '谁', '哪儿', '哪里', '几', '多少',
  '得', '地', '着', '过', '会', '能', '要', '想', '去', '来', '说', '看', '听', '做', '好',
  '人', '大', '小', '多', '少', '上', '下', '里', '中', '年', '月', '日', '天',
]);

function createWordSegmenter() {
  if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
    return new Intl.Segmenter('zh', { granularity: 'word' });
  }
  return null;
}

/**
 * Segment a line into Hanzi word tokens using Intl.Segmenter('zh', { granularity: 'word' }),
 * plus detect multi-word phrases and 4-char chengyu present in CC-CEDICT.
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
    // Fallback if Intl.Segmenter is unavailable
    const matches = simplifiedText.match(/[\u3400-\u4DBF\u4E00-\u9FFF]+/g) || [];
    for (const chunk of matches) baseTokens.push(chunk);
  }

  const found = new Set(baseTokens);

  // Detect contiguous multi-word phrases & chengyu in CC-CEDICT (2 to 4 adjacent segments)
  for (let i = 0; i < baseTokens.length; i++) {
    let combined = baseTokens[i];
    for (let j = i + 1; j < Math.min(baseTokens.length, i + 4); j++) {
      combined += baseTokens[j];
      if (combined.length > 6) break;
      const entry = lexicon.cedict[combined];
      if (entry) {
        // Keep idioms/chengyu, HSK phrases, or top-10k phrases
        const isIdiom = Boolean(entry[2]);
        if (isIdiom || lexicon.hsk[combined] || lexicon.freq[combined]) {
          found.add(combined);
        }
      }
    }
  }

  // Also scan sliding 4-character windows inside contiguous Hanzi runs for chengyu
  const runs = simplifiedText.match(/[\u3400-\u4DBF\u4E00-\u9FFF]{4,}/g) || [];
  for (const run of runs) {
    for (let i = 0; i <= run.length - 4; i++) {
      const quad = run.slice(i, i + 4);
      const entry = lexicon.cedict[quad];
      if (entry && entry[2]) {
        found.add(quad);
      }
    }
  }

  return {
    baseTokens,
    candidates: [...found],
  };
}

/**
 * Score a candidate word/phrase by:
 * - General subtitle frequency (SUBTLEX/OpenSubtitles top-10k)
 * - HSK 1-6 level (strongly favoring HSK 1-4)
 * - Frequency inside this episode
 * - Multi-word phrase / chengyu richness
 */
function scoreCandidate({ word, hskLevel, freqRank, episodeCount, isChengyu, feedbackRating = null }) {
  let score = 0;

  // 1. General dialogue frequency (top 10,000)
  if (freqRank != null) {
    if (freqRank <= 120) {
      score += 14; // Very common (often already familiar)
    } else if (freqRank <= 1500) {
      score += 34; // Everyday core dialogue sweet spot
    } else if (freqRank <= 4000) {
      score += 30;
    } else if (freqRank <= 7000) {
      score += 22;
    } else {
      score += 15;
    }
  }

  // 2. HSK 1-6 weighting (favor HSK 1-4)
  if (hskLevel === 1) score += 22;
  else if (hskLevel === 2) score += 28;
  else if (hskLevel === 3) score += 30;
  else if (hskLevel === 4) score += 26;
  else if (hskLevel === 5) score += 14;
  else if (hskLevel === 6) score += 8;

  // 3. Episode recurrence (appearing 2-6 times in this episode makes it stick)
  score += Math.min(20, Math.log2(1 + episodeCount) * 7.5);

  // 4. Multi-character phrase / chengyu bonus
  if (isChengyu) {
    score += 75;
  } else if (word.length >= 2 && word.length <= 4) {
    score += 10;
  } else if (word.length === 1) {
    // Single chars need strong HSK or high frequency to beat multi-char phrases
    score -= 4;
  }

  // 5. User usefulness feedback loop (demote unhelpful picks, gently nudge helpful ones)
  if (feedbackRating === 'not_useful') {
    score -= 45;
  } else if (feedbackRating === 'useful') {
    score += 8;
  }

  return Number(score.toFixed(2));
}

function lineHanziLength(text) {
  const m = String(text || '').match(/[\u3400-\u4DBF\u4E00-\u9FFF]/g);
  return m ? m.length : 0;
}

/**
 * Analyze a full episode transcript and pick the top N learning stops spaced at least 90s apart.
 * Each stop timestamp is placed right AFTER the subtitle line containing the word finishes.
 */
export function analyzeTranscript({
  lines,
  lexicon,
  knownWords = new Set(),
  feedbackMap = new Map(),
  targetCount = 10,
  minSpacingSeconds = MIN_SPACING_SECONDS,
}) {
  const segmenter = createWordSegmenter();
  const cleanLines = (Array.isArray(lines) ? lines : []).filter(
    (l) => l && l.text && Number.isFinite(l.start)
  );

  // Map word -> { occurrences: [{ lineIndex, line, simplifiedLine, unknownOthers }] }
  const wordOccurrences = new Map();
  const allRecognizedWords = new Set();
  const knownInEpisode = new Set();

  // Pass 1: Segment every line and gather base tokens + phrase/chengyu candidates
  const parsedLines = cleanLines.map((line, index) => {
    const simplifiedLine = lexicon.toSimplified(line.text);
    const { baseTokens, candidates } = extractLineTokens(simplifiedLine, segmenter, lexicon);
    const hanziCount = lineHanziLength(simplifiedLine);

    for (const tok of baseTokens) {
      if (lexicon.cedict[tok] || lexicon.hsk[tok]) {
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
        (t) => !STOP_WORDS.has(t) && !knownWords.has(t) && Boolean(lexicon.cedict[t])
      )
    );

    for (const word of item.candidates) {
      if (STOP_WORDS.has(word)) continue;
      if (knownWords.has(word)) continue;

      const info = lexicon.lookupWord(word);
      if (!info || !info.meaning) continue;

      // Require some signal of usefulness (HSK, top-10k frequency, chengyu, or repeated 2+ char word)
      const isSignalWord =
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

      // Avoid duplicate line entries for the same word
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

    // Require non-HSK, non-top10k, non-chengyu words to appear at least twice so rare noise stays out
    if (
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
      feedbackRating: feedbackMap?.get?.(word) || null,
    });

    // Rank this word's example lines: prefer clearest context (fewest other unknown words, 5-22 chars)
    const sortedLines = [...occLines].sort((a, b) => {
      const quality = (occ) => {
        let q = 0;
        if (occ.hanziCount >= 5 && occ.hanziCount <= 22) q += 10;
        else if (occ.hanziCount >= 3 && occ.hanziCount <= 30) q += 5;
        else q -= 4;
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

  // Pass 4: Greedily pick top N stops spread across the episode (>= 90s between any two stops)
  const desired = Math.max(1, Math.min(30, Number(targetCount) || 10));
  const maxChengyu = Math.max(2, Math.floor(desired * 0.3));
  let selectedChengyu = 0;
  const selectedStops = [];
  const usedLineIndices = new Set();

  function computeStopTiming(line) {
    const lineStart = Math.max(0, Number(line.start) || 0);
    const dur = Math.min(8, Math.max(1.2, Number(line.dur) || 2.5));
    const lineEnd = Number((lineStart + dur).toFixed(2));
    // Pause right AFTER the subtitle line finishes (+0.2s natural breath)
    const stopTimestamp = Number((lineEnd + 0.2).toFixed(2));
    return { lineStart, lineEnd, stopTimestamp };
  }

  function isSpacedEnough(stopTime, spacing) {
    return selectedStops.every(
      (existing) => Math.abs(existing.timestamp - stopTime) >= spacing
    );
  }

  for (const cand of rankedCandidates) {
    if (selectedStops.length >= desired) break;
    if (cand.info.isChengyu && selectedChengyu >= maxChengyu) continue;

    let chosenOcc = null;
    for (const occ of cand.occurrences) {
      if (usedLineIndices.has(occ.index)) continue;
      const { stopTimestamp } = computeStopTiming(occ.line);
      if (isSpacedEnough(stopTimestamp, minSpacingSeconds)) {
        chosenOcc = occ;
        break;
      }
    }

    if (!chosenOcc) continue;

    usedLineIndices.add(chosenOcc.index);
    if (cand.info.isChengyu) selectedChengyu += 1;
    const { lineStart, lineEnd, stopTimestamp } = computeStopTiming(chosenOcc.line);

    selectedStops.push({
      id: `auto-${cand.word}-${Math.round(stopTimestamp * 10)}`,
      hanzi: cand.word,
      pinyin: cand.info.pinyin || computePinyin(cand.word),
      meaning: cand.info.meaning,
      hskLevel: cand.info.hskLevel,
      freqRank: cand.info.freqRank,
      episodeCount: cand.episodeCount,
      isChengyu: cand.info.isChengyu,
      score: cand.score,
      type: cand.word.length === 1 ? 'character' : 'phrase',
      timestamp: stopTimestamp,
      lineStart,
      lineEnd,
      sentence: chosenOcc.simplifiedLine,
      autoGenerated: true,
    });
  }

  selectedStops.sort((a, b) => a.timestamp - b.timestamp);

  const lastLine = cleanLines[cleanLines.length - 1];
  const durationSeconds = lastLine
    ? Math.round((lastLine.start || 0) + (lastLine.dur || 0))
    : 0;

  const totalUniqueWords = allRecognizedWords.size;
  const knownCount = knownInEpisode.size;
  const knownPercent =
    totalUniqueWords > 0 ? Math.round((knownCount / totalUniqueWords) * 100) : 0;

  return {
    stops: selectedStops,
    stats: {
      totalLines: cleanLines.length,
      durationSeconds,
      totalUniqueWords,
      knownCount,
      knownPercent,
      totalCandidates: rankedCandidates.length,
      spacingSeconds: minSpacingSeconds,
    },
  };
}
