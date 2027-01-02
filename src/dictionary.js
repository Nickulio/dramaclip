import { toPinyin } from './pinyin.js';
import { getDictionaryCache, setDictionaryCache } from './db.js';

const DATA_VERSION = 'v1';

// The table also "converts" characters that are already right: 么 to 幺 (什么 became 什幺) and 宁 to 㝉
const ALREADY_SIMPLIFIED = new Set(['么', '宁']);

// Traditional text writes 看着 as 看著, so 著 becomes 着 unless it is the zhù of 著名, 著作 or 显著
function isZhu(prev, next, afterNext) {
  if (next === '名') return !'单單字片牌'.includes(afterNext || ' ');
  return '作称稱述者'.includes(next || ' ') || '显名原巨土专论编'.includes(prev || ' ');
}

const FILES = [
  { name: 'hsk', url: '/data/hsk.json' },
  { name: 'freq', url: '/data/freq-top10k.json' },
  { name: 't2s', url: '/data/t2s.json' },
  { name: 'cedict', url: '/data/cedict.json' },
  // Short meanings written for these dramas: the dictionary has 药 as the leaf of an iris and 汤 as a rushing current
  { name: 'glosses', url: '/data/glosses.json', version: 'v1' },
];

let inMemoryLexicon = null;
let loadPromise = null;

async function loadDataset(name, url, version = DATA_VERSION) {
  const cached = await getDictionaryCache(name).catch(() => null);
  if (cached && cached.version === version && cached.data) {
    return { data: cached.data, fromCache: true };
  }

  const resp = await fetch(url);
  if (!resp.ok) {
    throw new Error(`Failed to load ${name} dictionary (HTTP ${resp.status})`);
  }
  const data = await resp.json();

  try {
    await setDictionaryCache(name, version, data);
  } catch {
    // Non-fatal if IndexedDB quota is tight
  }

  return { data, fromCache: false };
}

/**
 * Lazy-load CC-CEDICT, HSK 1-6, top-10k subtitle frequency list, and Trad->Simp map.
 * Cached in IndexedDB after the first load so subsequent episodes analyze almost instantly.
 */
export async function loadLexicalData(onProgress) {
  if (inMemoryLexicon) {
    onProgress?.({ stage: 'dictionary', message: 'Dictionary ready (cached)' });
    return inMemoryLexicon;
  }
  if (loadPromise) return loadPromise;

  loadPromise = (async () => {
    const results = {};
    let anyDownloaded = false;

    for (let i = 0; i < FILES.length; i++) {
      const { name, url, version } = FILES[i];
      const label =
        name === 'cedict'
          ? 'Loading CC-CEDICT dictionary…'
          : name === 'hsk'
            ? 'Loading HSK 1–6 word lists…'
            : name === 'freq'
              ? 'Loading Mandarin subtitle frequency list…'
              : 'Loading character tables…';
      onProgress?.({ stage: 'dictionary', message: label, step: i + 1, total: FILES.length });

      const { data, fromCache } = await loadDataset(name, url, version);
      if (!fromCache) anyDownloaded = true;
      results[name] = data;
    }

    const { cedict, hsk, freq, t2s, glosses } = results;

    function toSimplified(text) {
      if (!text) return '';
      const chars = [...text];
      let out = '';
      chars.forEach((ch, i) => {
        const isWritten = ch === '著' && isZhu(out.at(-1), chars[i + 1], chars[i + 2]);
        out += isWritten || ALREADY_SIMPLIFIED.has(ch) ? ch : t2s[ch] || ch;
      });
      return out;
    }

    function lookupWord(rawWord) {
      if (!rawWord) return null;
      const simp = toSimplified(rawWord);
      const entry = glosses[simp] || cedict[simp];
      if (!entry) return null;
      const [pinyinStr, meaning] = entry;
      return {
        word: simp,
        pinyin: pinyinStr || toPinyin(simp),
        meaning,
        isChengyu: Boolean(cedict[simp]?.[2]),
        isChecked: Object.hasOwn(glosses, simp),
        hskLevel: hsk[simp] || null,
        freqRank: freq[simp] || null,
      };
    }

    inMemoryLexicon = {
      cedict,
      hsk,
      freq,
      t2s,
      toSimplified,
      lookupWord,
      fromCache: !anyDownloaded,
    };

    onProgress?.({
      stage: 'dictionary',
      message: anyDownloaded ? 'Dictionary cached offline' : 'Dictionary loaded from cache',
    });

    return inMemoryLexicon;
  })().finally(() => {
    loadPromise = null;
  });

  return loadPromise;
}
