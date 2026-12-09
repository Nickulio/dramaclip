import { pinyin as computePinyin } from 'pinyin-pro';
import { getDictionaryCache, setDictionaryCache } from './db.js';

const DATA_VERSION = 'v1';

const FILES = [
  { name: 'hsk', url: '/data/hsk.json' },
  { name: 'freq', url: '/data/freq-top10k.json' },
  { name: 't2s', url: '/data/t2s.json' },
  { name: 'cedict', url: '/data/cedict.json' },
];

let inMemoryLexicon = null;
let loadPromise = null;

async function loadDataset(name, url) {
  const cached = await getDictionaryCache(name).catch(() => null);
  if (cached && cached.version === DATA_VERSION && cached.data) {
    return { data: cached.data, fromCache: true };
  }

  const resp = await fetch(url);
  if (!resp.ok) {
    throw new Error(`Failed to load ${name} dictionary (HTTP ${resp.status})`);
  }
  const data = await resp.json();

  try {
    await setDictionaryCache(name, DATA_VERSION, data);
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
      const { name, url } = FILES[i];
      const label =
        name === 'cedict'
          ? 'Loading CC-CEDICT dictionary…'
          : name === 'hsk'
            ? 'Loading HSK 1–6 word lists…'
            : name === 'freq'
              ? 'Loading Mandarin subtitle frequency list…'
              : 'Loading character tables…';
      onProgress?.({ stage: 'dictionary', message: label, step: i + 1, total: FILES.length });

      const { data, fromCache } = await loadDataset(name, url);
      if (!fromCache) anyDownloaded = true;
      results[name] = data;
    }

    const { cedict, hsk, freq, t2s } = results;

    function toSimplified(text) {
      if (!text) return '';
      let out = '';
      for (const ch of text) {
        out += t2s[ch] || ch;
      }
      return out;
    }

    function lookupWord(rawWord) {
      if (!rawWord) return null;
      const simp = toSimplified(rawWord);
      const entry = cedict[simp];
      if (!entry) return null;
      const [pinyinStr, meaning, idiomFlag] = entry;
      return {
        word: simp,
        pinyin: pinyinStr || computePinyin(simp),
        meaning,
        isChengyu: Boolean(idiomFlag),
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
