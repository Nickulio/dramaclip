import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const RAW_DIR =
  process.env.RAW_DATA_DIR ||
  '/Users/nickpersaud/.gemini/antigravity/brain/3257a142-4d3e-47ff-9385-e99393d03489/scratch/raw_data';
const OUT_DIR = path.resolve('public/data');
fs.mkdirSync(OUT_DIR, { recursive: true });

const HANZI_ONLY = /^[\u3400-\u4DBF\u4E00-\u9FFF]+$/;

// Convert CC-CEDICT numbered pinyin (e.g. "xi3 huan5", "lu:4") to tone marks ("xǐ huan", "lǜ")
const TONE_MAP = {
  a: ['a', 'ā', 'á', 'ǎ', 'à', 'a'],
  e: ['e', 'ē', 'é', 'ě', 'è', 'e'],
  i: ['i', 'ī', 'í', 'ǐ', 'ì', 'i'],
  o: ['o', 'ō', 'ó', 'ǒ', 'ò', 'o'],
  u: ['u', 'ū', 'ú', 'ǔ', 'ù', 'u'],
  ü: ['ü', 'ǖ', 'ǘ', 'ǚ', 'ǜ', 'ü'],
  A: ['A', 'Ā', 'Á', 'Ǎ', 'À', 'A'],
  E: ['E', 'Ē', 'É', 'Ě', 'È', 'E'],
  I: ['I', 'Ī', 'Í', 'Ǐ', 'Ì', 'I'],
  O: ['O', 'Ō', 'Ó', 'Ǒ', 'Ò', 'O'],
  U: ['U', 'Ū', 'Ú', 'Ǔ', 'Ù', 'U'],
  Ü: ['Ü', 'Ǖ', 'Ǘ', 'Ǚ', 'Ǜ', 'Ü'],
};

function convertSyllable(syl) {
  const normalized = syl.replace(/u:/g, 'ü').replace(/U:/g, 'Ü');
  const match = normalized.match(/^([a-zA-ZüÜ]+)([1-5])$/);
  if (!match) return normalized;
  const [, letters, toneStr] = match;
  const tone = Number(toneStr);
  if (tone === 5) return letters;

  // Standard pinyin tone placement rules:
  // 1. a or e always takes the tone mark
  // 2. ou -> o takes the tone mark
  // 3. otherwise the last vowel takes the tone mark
  let idx = -1;
  const lower = letters.toLowerCase();
  if (lower.includes('a')) idx = lower.indexOf('a');
  else if (lower.includes('e')) idx = lower.indexOf('e');
  else if (lower.includes('ou')) idx = lower.indexOf('o');
  else {
    for (let i = lower.length - 1; i >= 0; i--) {
      if ('iouü'.includes(lower[i])) {
        idx = i;
        break;
      }
    }
  }

  if (idx === -1) return letters;
  const ch = letters[idx];
  const marked = TONE_MAP[ch]?.[tone] || ch;
  return letters.slice(0, idx) + marked + letters.slice(idx + 1);
}

function numberedPinyinToToneMarks(raw) {
  return raw
    .trim()
    .split(/\s+/)
    .map(convertSyllable)
    .join(' ');
}

// 1. Build HSK 1-6 word map
const hskRaw = JSON.parse(fs.readFileSync(path.join(RAW_DIR, 'hsk.json'), 'utf8'));
const hskMap = {};
for (const entry of hskRaw) {
  const word = entry.s;
  if (!word || !HANZI_ONLY.test(word)) continue;
  const levels = Array.isArray(entry.l) ? entry.l : [];
  let best = Infinity;
  for (const tag of levels) {
    // Prefer classic HSK 1-6 (o1..o6) and HSK 3.0 1-6 (n1..n6)
    const m = String(tag).match(/^[on]([1-6])$/);
    if (m) {
      const lvl = Number(m[1]);
      if (lvl < best) best = lvl;
    }
  }
  if (best <= 6) {
    hskMap[word] = Math.min(hskMap[word] ?? 7, best);
  }
}

// 2. Build Top-10k Subtitle Frequency map + full 50k subtitle vocabulary set
const freqLines = fs
  .readFileSync(path.join(RAW_DIR, 'freq_zh.txt'), 'utf8')
  .split(/\r?\n/);
const freqMap = {};
const subtitleVocab = new Set();
let rank = 0;
for (const line of freqLines) {
  const [word] = line.trim().split(/\s+/);
  if (!word || !HANZI_ONLY.test(word)) continue;
  subtitleVocab.add(word);
  if (freqMap[word]) continue;
  rank += 1;
  if (rank <= 10000) {
    freqMap[word] = rank;
  }
}

// 3. Build compact CC-CEDICT JSON
const cedictText = zlib
  .gunzipSync(fs.readFileSync(path.join(RAW_DIR, 'cedict.txt.gz')))
  .toString('utf8');

const cedictLines = cedictText.split(/\r?\n/);
const rawEntries = new Map();
const t2sMap = {};

const LINE_RE = /^(\S+)\s+(\S+)\s+\[([^\]]+)\]\s+\/(.+)\/\s*$/;

for (const line of cedictLines) {
  if (!line || line.startsWith('#')) continue;
  const m = line.match(LINE_RE);
  if (!m) continue;
  const [, trad, simp, rawPinyin, rawDefs] = m;
  if (trad.length === 1 && simp.length === 1 && trad !== simp && HANZI_ONLY.test(trad) && HANZI_ONLY.test(simp)) {
    if (!t2sMap[trad]) t2sMap[trad] = simp;
  }
  if (!HANZI_ONLY.test(simp)) continue;
  if (simp.length > 6) continue;

  const defs = rawDefs
    .split('/')
    .map((d) => d.trim())
    .filter(Boolean);

  // Filter out classifier-only, pure surname-only, or pure variant-only definitions when cleaning
  const cleanedDefs = [];
  let isIdiom = false;
  let isPureSurname = true;
  let isPureVariant = true;

  for (const d of defs) {
    if (d.startsWith('CL:')) continue;
    if (/\(idiom\)/i.test(d)) isIdiom = true;
    if (!/^surname\s+/i.test(d)) isPureSurname = false;
    if (!/^(old |archaic |erhua |Taiwan )?variant of\s+/i.test(d) && !/^see\s+/i.test(d)) {
      isPureVariant = false;
    }
    const tidy = d.replace(/^\(idiom\)\s*/i, '').trim();
    if (tidy) cleanedDefs.push(tidy);
  }

  if (cleanedDefs.length === 0) continue;

  const isCoreVocab = Boolean(hskMap[simp] || subtitleVocab.has(simp));
  const isProperNoun = /^[A-Z]/.test(rawPinyin.trim());
  // Skip pure surnames / obscure variants / unattested proper nouns
  const priority =
    (isPureSurname ? 0 : 10) +
    (isPureVariant ? 0 : 10) +
    (isIdiom ? 5 : 0) +
    (!isProperNoun ? 4 : 0);

  const existing = rawEntries.get(simp);
  const pinyin = numberedPinyinToToneMarks(rawPinyin);
  const compactDefs = cleanedDefs.map((d) =>
    d
      .replace(/\s*\(CL:[^)]*\)/gi, '')
      .replace(/\s*\(idiom\)\s*/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  ).filter(Boolean);
  let gloss = compactDefs.slice(0, 2).join('; ');
  if (gloss.length > 110 && compactDefs.length > 1) {
    gloss = compactDefs[0];
  }

  const keep =
    isCoreVocab ||
    isIdiom ||
    (!isPureSurname && !isPureVariant && !isProperNoun && simp.length <= 2);

  if (!existing) {
    if (keep) {
      rawEntries.set(simp, {
        pinyin,
        gloss,
        isIdiom,
        priority,
        isPureSurname,
        isPureVariant,
      });
    }
  } else if (priority > existing.priority) {
    rawEntries.set(simp, {
      pinyin,
      gloss,
      isIdiom: isIdiom || existing.isIdiom,
      priority,
      isPureSurname,
      isPureVariant,
    });
  } else if (isIdiom && !existing.isIdiom) {
    existing.isIdiom = true;
  }
}

const cedictOut = {};
for (const [word, info] of rawEntries.entries()) {
  if (info.isPureSurname && !hskMap[word] && !freqMap[word]) continue;
  // Compact tuple: [pinyin, gloss] or [pinyin, gloss, 1] for chengyu/idioms
  cedictOut[word] = info.isIdiom
    ? [info.pinyin, info.gloss, 1]
    : [info.pinyin, info.gloss];
}

const hskPath = path.join(OUT_DIR, 'hsk.json');
const freqPath = path.join(OUT_DIR, 'freq-top10k.json');
const cedictPath = path.join(OUT_DIR, 'cedict.json');
const t2sPath = path.join(OUT_DIR, 't2s.json');

fs.writeFileSync(hskPath, JSON.stringify(hskMap));
fs.writeFileSync(freqPath, JSON.stringify(freqMap));
fs.writeFileSync(cedictPath, JSON.stringify(cedictOut));
fs.writeFileSync(t2sPath, JSON.stringify(t2sMap));

const kb = (p) => `${(fs.statSync(p).size / 1024).toFixed(1)} KB`;
const gzKb = (p) => `${(zlib.gzipSync(fs.readFileSync(p)).length / 1024).toFixed(1)} KB gz`;

console.log(`Built HSK 1-6:     ${Object.keys(hskMap).length} words (${kb(hskPath)}, ${gzKb(hskPath)})`);
console.log(`Built Freq Top10k: ${Object.keys(freqMap).length} words (${kb(freqPath)}, ${gzKb(freqPath)})`);
console.log(`Built CC-CEDICT:   ${Object.keys(cedictOut).length} entries (${kb(cedictPath)}, ${gzKb(cedictPath)})`);
console.log(`Built Trad->Simp:  ${Object.keys(t2sMap).length} chars (${kb(t2sPath)}, ${gzKb(t2sPath)})`);
console.log('Sample CEDICT:', {
  喜欢: cedictOut['喜欢'],
  一见钟情: cedictOut['一见钟情'],
  莫名其妙: cedictOut['莫名其妙'],
  谢谢: cedictOut['谢谢'],
  爱: cedictOut['爱'],
});
