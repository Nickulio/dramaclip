import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { blankOut, hintsFor, shortMeaning, whyNotRight, wordByWord } from '../src/cardHelp.js';
import { gradeAnswer } from '../src/grader.js';

const read = (path) => JSON.parse(fs.readFileSync(new URL(`../public/data/${path}`, import.meta.url), 'utf8'));
const cedict = read('cedict.json');
const lists = read('answers.json');
const lookUp = (word) => cedict[word] && { pinyin: cedict[word][0], meaning: cedict[word][1] };
const usedFor = {
  hanzi: '用来',
  pinyin: 'yòng lái',
  meaning: 'to be used for',
  sentence: '你的力气跟胆量都用来找死吗',
  sentenceTranslation: 'Is your strength and courage all used for courting death?',
};

test('a long meaning is cut after its first senses, and nothing gets lost', () => {
  assert.deepEqual(shortMeaning('to be used for'), { short: 'to be used for', rest: '' });
  const { short, rest } = shortMeaning("nonsense; rubbish; superfluous words; You don't say!; No kidding! (gently; sarcastic)");
  assert.equal(short, 'nonsense; rubbish; superfluous words');
  assert.equal(rest, "You don't say!; No kidding! (gently; sarcastic)");
});

test('a phrase comes apart into characters, read and meant as in everyday words', () => {
  assert.deepEqual(wordByWord(usedFor, lookUp).map(({ char, reading }) => char + reading), ['用yòng', '来lái']);
  const [listen] = wordByWord({ hanzi: '听话', pinyin: 'tīng huà' }, lookUp);
  assert.equal(listen.meaning, 'to listen'); // the dictionary has "smile (archaic)"
});

test('hints never give the answer away', () => {
  assert.equal(
    blankOut(usedFor.sentenceTranslation, ['to be used for']),
    'Is your strength and courage all ____ for courting death?'
  );
  assert.equal(blankOut('Give up! Never give up!', ['give up']), ''); // it is in there twice
  assert.equal(blankOut("Don't worry.", ['take it easy']), ''); // and here in other words
  for (const { episodes } of read('series/index.json').series) {
    for (const { videoId } of episodes) {
      for (const stop of read(`series/${videoId}.json`).stops) {
        const hints = hintsFor(stop, lists[stop.hanzi]);
        assert.ok(hints.length > 0, stop.hanzi);
        for (const hint of hints) {
          // Only what depends on the phrase: "starts with" alone is the meaning of 本来 to the grader
          const said = hint.replace('In the English line: ', '').replace(', and starts with', '');
          assert.notEqual(gradeAnswer({ userAnswer: said, meaning: stop.meaning, list: lists[stop.hanzi] }).verdict, 'correct', hint);
        }
      }
    }
  }
});

test('says why an answer was not it, but only when that is certain', () => {
  const why = (answer, verdict = 'incorrect', clip = usedFor) => whyNotRight(answer, clip, { verdict, lists, lookUp });
  assert.equal(why('come'), 'That is the meaning of 来. This is 用来.');
  assert.equal(why('courage'), 'That is 胆量, another word in this line.');
  assert.equal(why('anyway'), 'That would be 反正. This is 用来.');
  assert.equal(why('not easy', 'incorrect', { hanzi: '容易', meaning: 'easy' }), 'That is the opposite of it.');
  assert.equal(why('give', 'close', { hanzi: '放弃', meaning: 'give up' }), 'Close: it also says "up".');
  assert.equal(why('stop', 'close', { hanzi: '放弃', meaning: 'give up' }), 'Close: more exactly it is "give up".');
  assert.equal(why('purple elephants'), '');
  assert.equal(why('come', 'correct'), '');
});
