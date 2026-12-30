/** Runs the small AI next to the app, so nothing on screen has to wait for it. */
import { AutoModelForSequenceClassification, AutoTokenizer, env } from '@huggingface/transformers';
import { features, judgeMeaning, judgeScene, meaningPairs, scenePairs } from './judge.js';

const MODEL = 'Xenova/nli-deberta-v3-xsmall';
const REVISION = '2a4f614a701367a02d51389039afc998faeda637';

env.allowLocalModels = false;

async function load() {
  const options = { revision: REVISION };
  const [tokenizer, model] = await Promise.all([
    AutoTokenizer.from_pretrained(MODEL, options),
    AutoModelForSequenceClassification.from_pretrained(MODEL, {
      ...options,
      dtype: 'q8',
      device: 'wasm',
      progress_callback: ({ status, progress }) => {
        if (status === 'progress_total') postMessage({ progress: Math.round(progress) });
      },
    }),
  ]);
  const labels = Object.values(model.config.id2label).map((label) => label.toLowerCase());
  return { tokenizer, model, sides: [labels.indexOf('entailment'), labels.indexOf('contradiction')] };
}

/** How likely it is that the second text of each pair follows from the first, or contradicts it. */
async function compare({ tokenizer, model, sides }, pairs) {
  const inputs = tokenizer(pairs.map(({ texts }) => texts[0]), {
    text_pair: pairs.map(({ texts }) => texts[1]),
    padding: true,
    truncation: true,
  });
  const { logits } = await model(inputs);
  return logits.tolist().map((row) => {
    const top = Math.max(...row);
    const weights = row.map((value) => Math.exp(value - top));
    const sum = weights.reduce((a, b) => a + b, 0);
    return sides.map((side) => weights[side] / sum);
  });
}

const ready = load();
ready.then(
  () => postMessage({ isReady: true }),
  (err) => postMessage({ error: String(err?.message || err) })
);

onmessage = async ({ data: { id, question } }) => {
  try {
    const ai = await ready;
    const pairs = question.scene ? scenePairs(question) : meaningPairs(question);
    const numbers = features(pairs, await compare(ai, pairs));
    postMessage({ id, verdict: question.scene ? judgeScene(numbers) : judgeMeaning(numbers) });
  } catch (err) {
    postMessage({ id, error: String(err?.message || err) });
  }
};
