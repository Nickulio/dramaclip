/** Runs the tutor next to the app. See tutor.js. */
import { AutoModelForCausalLM, AutoTokenizer, env, TextStreamer } from '@huggingface/transformers';

const MODEL = 'onnx-community/Qwen3.5-0.8B-Text-ONNX';
const REVISION = '25cdf33f386b487a25f3d743e86442517bdb77ff';
const VERDICTS = { correct: 'Right', close: 'Almost', incorrect: 'Wrong' };

env.allowLocalModels = false;

const TASK =
  'You are a friendly Mandarin tutor. You comment on quiz answers in one short, plain English sentence or two. You only use the meaning you are given.';

const askAboutPhrase = ({ hanzi, meaning, sentence, translation, answer, verdict }) =>
  `Phrase: ${hanzi}\nMeaning: ${meaning}\nLine: ${sentence} (${translation})\nStudent's answer: "${answer}"\nVerdict: ${VERDICTS[verdict]}\n\nOne short comment for the student:`;

const askAboutScene = ({ scene, answer, verdict }) =>
  `What was said in the scene: ${scene}\nThe student only listened and says: "${answer}"\nVerdict: ${VERDICTS[verdict]}\n\nOne short comment for the student:`;

// It writes the way these examples are written
const phrase = (hanzi, meaning, sentence, translation, answer, verdict, comment) => [
  askAboutPhrase({ hanzi, meaning, sentence, translation, answer, verdict }),
  comment,
];
const PHRASES = [
  phrase('高兴', 'happy; glad', '见到你很高兴', 'Nice to meet you.', 'over the moon', 'correct', 'Yes, 高兴 is happy, just a little calmer than over the moon.'),
  phrase('便宜', 'cheap', '这儿的菜真便宜', 'The food here is really cheap.', 'costs a fortune', 'incorrect', 'That is the opposite. 便宜 means something costs very little.'),
  phrase('妈妈', 'mom; mother', '妈妈来了', 'Mom is here.', 'old hungry woman', 'incorrect', 'Ha, poor lady. 妈妈 just means mom.'),
  phrase('跑步', 'to run; to jog', '他每天跑步', 'He goes running every day.', 'to walk', 'close', 'Close, but faster. 跑步 is running, not walking.'),
  phrase('迟到', 'to be late', '你又迟到了', 'You are late again.', 'showing up after it already started', 'correct', 'Exactly, that is being late, and he does it all the time.'),
  phrase('马上', 'right away; immediately', '我马上回来', 'I will be right back.', 'on a horse', 'incorrect', 'The characters look like that, but 马上 means right away.'),
];
const NOODLES = 'Have you eaten? Not yet. Come on. Noodles are on me.';
const BIKE = 'How much is this bike? 300. Too expensive. Make it cheaper.';
const SCENES = [
  [askAboutScene({ scene: NOODLES, answer: 'he takes her out for food', verdict: 'correct' }), 'Yes, and he is even paying for the noodles.'],
  [askAboutScene({ scene: BIKE, answer: 'something about money', verdict: 'close' }), 'It is about money, more exactly the price of a bike that one of them finds too high.'],
  [askAboutScene({ scene: NOODLES, answer: 'she is mad at him', verdict: 'incorrect' }), 'Nobody is mad here. One of them has not eaten yet, so the other offers noodles.'],
];

async function load() {
  const options = { revision: REVISION };
  const [tokenizer, model] = await Promise.all([
    AutoTokenizer.from_pretrained(MODEL, options),
    AutoModelForCausalLM.from_pretrained(MODEL, {
      ...options,
      dtype: 'q4f16',
      device: 'webgpu',
      progress_callback: ({ status, progress }) => {
        if (status === 'progress_total') postMessage({ progress: Math.round(progress) });
      },
    }),
  ]);
  return { tokenizer, model };
}

async function comment({ tokenizer, model }, question, onText) {
  const examples = (question.scene ? SCENES : PHRASES).flatMap(([asked, answered]) => [
    { role: 'user', content: asked },
    { role: 'assistant', content: answered },
  ]);
  const content = question.scene ? askAboutScene(question) : askAboutPhrase(question);
  const prompt = tokenizer.apply_chat_template([{ role: 'system', content: TASK }, ...examples, { role: 'user', content }], {
    add_generation_prompt: true,
    tokenize: false,
    enable_thinking: false,
  });
  let text = '';
  const streamer = new TextStreamer(tokenizer, {
    skip_prompt: true,
    skip_special_tokens: true,
    callback_function: (part) => {
      text += part;
      onText(text);
    },
  });
  const inputs = tokenizer(prompt, { add_special_tokens: false });
  await model.generate({ ...inputs, max_new_tokens: 60, do_sample: false, streamer });
  return text.trim();
}

const ready = load();
ready.then(
  () => postMessage({ isReady: true }),
  (err) => postMessage({ error: String(err?.message || err) })
);

let queue = Promise.resolve(); // one at a time
onmessage = ({ data: { id, question } }) => {
  queue = queue.then(async () => {
    try {
      postMessage({ id, answer: await comment(await ready, question, (text) => postMessage({ id, text })) });
    } catch (err) {
      postMessage({ id, error: String(err?.message || err) });
    }
  });
};
