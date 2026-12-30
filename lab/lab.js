// Tries local models on the answer check. Not part of the app.
export async function setup(T, base) { const x = await (await fetch(base + 'exam2.json')).json(); window.LAB = { T, ...x, results: {}, log: '' }; return x.cases.length; }
const S = () => window.LAB;
const say = (t) => { S().log = t; };
const glosses = (m) => m.replace(/\([^)]*\)/g, '').split(/[;/]/).map((x) => x.trim()).filter(Boolean);
const progress = (p) => { if (p.status === 'progress_total') say('loading ' + Math.round(p.progress) + '%'); else if (p.status === 'progress' && p.total > 5e6) say('loading ' + p.file + ' ' + Math.round(p.progress) + '%'); };
/** Best threshold, accuracy, area under the curve; and how much could be decided at under 3% errors. */
export function judge(scores) {
  const c = S().cases; const r = scores.map((s, i) => ({ s, y: c[i][3] === 'Y', i })).sort((a, b) => a.s - b.s);
  const P = r.filter((x) => x.y).length, N = r.length - P; let best = 0, th = 0, wins = 0, below = 0;
  for (const x of r) { if (x.y) wins += below; else below++; }
  for (let k = 0; k <= r.length; k++) { const ok = r.slice(0, k).filter((x) => !x.y).length + r.slice(k).filter((x) => x.y).length; if (ok > best) { best = ok; th = k < r.length ? r[k].s : 9; } }
  const bad = r.filter((x) => (x.s >= th) !== x.y).map((x) => `${c[x.i][0]} "${c[x.i][2]}" ${c[x.i][3]} ${x.s.toFixed(2)}`);
  return { auc: +(wins / (P * N)).toFixed(3), acc: +(best / r.length).toFixed(3), th: +th.toFixed(3), bad };
}
async function timed(name, fn) { const t = performance.now(); const scores = []; const c = S().cases; for (let i = 0; i < c.length; i++) { scores.push(await fn(c[i], S().lists[c[i][0]])); if (i % 10 === 0) { say(`${name} ${i}/${c.length}`); await new Promise((r) => setTimeout(r)); } } const ms = (performance.now() - t) / c.length; const res = { ...judge(scores), ms: Math.round(ms), scores }; S().results[name] = res; say(`${name} done`); return res; }
/** Cross-encoders that say how alike two texts are, or whether one follows from the other. */
export async function pairs(id, { dtype = 'q8', device = 'wasm', kind = 'nli', name = id, refs = 'meaning' } = {}) {
  const { AutoTokenizer, AutoModelForSequenceClassification } = S().T; const t0 = performance.now();
  const tok = await AutoTokenizer.from_pretrained(id); const model = await AutoModelForSequenceClassification.from_pretrained(id, { dtype, device, progress_callback: progress }); const load = performance.now() - t0;
  const run = async (a, b) => { const o = await model(tok(a, { text_pair: b, padding: true, truncation: true })); return o.logits.tolist(); };
  const labels = model.config.id2label; const ent = Object.entries(labels || {}).find(([, v]) => /entail/i.test(v))?.[0]; const con = Object.entries(labels || {}).find(([, v]) => /contra/i.test(v))?.[0];
  const soft = (r) => { const m = Math.max(...r), e = r.map((x) => Math.exp(x - m)), s = e.reduce((a, b) => a + b, 0); return e.map((x) => x / s); };
  const variants = kind === 'nli' ? { plain: (x) => x, quoted: (x) => `It means "${x}".` } : { plain: (x) => x };
  for (const [v, wrap] of Object.entries(variants)) await timed(`${name} ${v} ${refs}`, async ([, m, a], list) => { const R = refs === 'all' ? [...glosses(m), ...list.right] : glosses(m); const A = R.map(() => wrap(a)), B = R.map(wrap); const f = await run(A, B);
    if (kind !== 'nli') return Math.max(...f.map((r) => r[0])); const g = await run(B, A); return Math.max(...f.map((r, i) => { const p = soft(r), q = soft(g[i]); return (p[ent] + q[ent]) / 2 - (p[con] + q[con]) / 2; })); });
  await model.dispose(); return load | 0;
}
export async function vectors(id, { dtype = 'q8', device = 'wasm', name = id, prefix = '', pooling = 'mean' } = {}) {
  const { pipeline } = S().T; const t0 = performance.now(); const pipe = await pipeline('feature-extraction', id, { dtype, device, progress_callback: progress }); const load = performance.now() - t0;
  const enc = async (xs) => (await pipe(xs.map((x) => prefix + x), { pooling, normalize: true })).tolist(); const dot = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0); const top = (v, R, k) => R.map((r) => dot(v, r)).sort((a, b) => b - a).slice(0, k).reduce((a, b, _, z) => a + b / z.length, 0);
  await timed(`${name} meaning`, async ([, m, a]) => { const [v, ...R] = await enc([a, ...glosses(m)]); return top(v, R, 1); });
  await timed(`${name} lists`, async ([, m, a], l) => { const right = [...glosses(m), ...l.right], wrong = l.wrong; const [v, ...R] = await enc([a, ...right, ...wrong]); return top(v, R.slice(0, right.length), 2) - 0.5 * (wrong.length ? top(v, R.slice(right.length), 1) : 0); });
  await pipe.dispose(); return load | 0;
}
const PROMPTS = {
  short: ([w, m, a]) => `Chinese phrase: ${w}\nMeaning: ${m}\nStudent's answer: "${a}"\n\nDoes the student's answer mean roughly the same as the meaning? Answer only Yes or No.`,
  teacher: ([w, m, a, , s, t], l) => `You are a fair teacher checking a Chinese vocabulary quiz. Students answer in their own words, so slang, examples and descriptions are fine if they show the student knows the meaning. Opposites, unrelated things, jokes and literal translations of the characters are wrong.\n\nPhrase: ${w}\nMeaning: ${m}\nOther good answers: ${l.right.slice(0, 6).join(', ')}\nUsed in: ${s} (${t})\n\nStudent's answer: "${a}"\n\nIs the student's answer right? Reply with only Yes or No.`,
};
export async function llm(id, { dtype = 'q4f16', device = 'webgpu', name = id, prompts = ['short', 'teacher'], shots = true, cls = 'AutoModelForCausalLM' } = {}) {
  const T = S().T; const t0 = performance.now(); const tok = await T.AutoTokenizer.from_pretrained(id); const model = await T[cls].from_pretrained(id, { dtype, device, progress_callback: progress }); const load = performance.now() - t0;
  const ids = (xs) => [...new Set(xs.map((x) => tok.encode(x, { add_special_tokens: false })[0]))]; const yes = ids(['Yes', 'yes', ' Yes']), no = ids(['No', 'no', ' No']);
  const EX = [[['高兴', 'happy; glad', 'over the moon', '', '我很高兴', 'I am very happy.'], { right: ['joyful', 'pleased'] }, 'Yes'], [['便宜', 'cheap', 'costs a fortune', '', '这个很便宜', 'This is cheap.'], { right: ['inexpensive', 'low price'] }, 'No'], [['妈妈', 'mom; mother', 'old hungry woman', '', '妈妈来了', 'Mom is here.'], { right: ['mommy', 'mum'] }, 'No'], [['迟到', 'to be late', "showing up after it already started", '', '他迟到了', 'He was late.'], { right: ['arrive late', 'tardy'] }, 'Yes']];
  for (const p of prompts) await timed(`${name} ${p}`, async (c, l) => { const msgs = [...(shots ? EX.flatMap(([ec, el, r]) => [{ role: 'user', content: PROMPTS[p](ec, el) }, { role: 'assistant', content: r }]) : []), { role: 'user', content: PROMPTS[p](c, l) }];
    const text = tok.apply_chat_template(msgs, { add_generation_prompt: true, tokenize: false, enable_thinking: false }); const inputs = tok(text, { add_special_tokens: false }); const out = await model(inputs); const [, n, V] = out.logits.dims; const last = out.logits.type === 'float32' ? out.logits.data.subarray((n - 1) * V, n * V) : out.logits.to('float32').data.subarray((n - 1) * V, n * V);
    const lse = (z) => { const m = Math.max(...z.map((i) => last[i])); return m + Math.log(z.reduce((s, i) => s + Math.exp(last[i] - m), 0)); }; const r = lse(yes) - lse(no); for (const v of Object.values(out)) v?.dispose?.(); return r; });
  window.LAB.keep = { tok, model }; return load | 0;
}
export const free = async () => { await S().keep?.model.dispose(); S().keep = null; };
export const table = () => Object.entries(S().results).map(([k, r]) => `${k}: auc ${r.auc} acc ${r.acc} th ${r.th} ${r.ms}ms`).join('\n');
