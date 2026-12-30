let ai; let J;
onmessage = async ({ data }) => { try {
  if (data.init) { const { T, judge, id, revision } = data.init; const X = await import(T); J = await import(judge); X.env.allowLocalModels = false; const tok = await X.AutoTokenizer.from_pretrained(id, { revision }); const model = await X.AutoModelForSequenceClassification.from_pretrained(id, { revision, dtype: 'q8', device: 'wasm' }); const L = Object.values(model.config.id2label).map((x) => x.toLowerCase()); ai = { tok, model, sides: [L.indexOf('entailment'), L.indexOf('contradiction')] }; return postMessage({ ready: 1 }); }
  const { i, q } = data; const pairs = q.scene ? J.scenePairs(q) : J.meaningPairs(q); const inputs = ai.tok(pairs.map((p) => p.texts[0]), { text_pair: pairs.map((p) => p.texts[1]), padding: true, truncation: true }); const { logits } = await ai.model(inputs);
  const r = logits.tolist().map((row) => { const m = Math.max(...row), e = row.map((v) => Math.exp(v - m)), s = e.reduce((a, b) => a + b, 0); return ai.sides.map((k) => e[k] / s); }); postMessage({ i, f: J.features(pairs, r) });
} catch (e) { postMessage({ err: String(e) }); } };
