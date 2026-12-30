import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import words from '../src/englishWords.js';
import { gradeAnswer } from '../src/grader.js';
import { fixTypos } from '../src/spelling.js';

const lists = JSON.parse(fs.readFileSync(new URL('../public/data/answers.json', import.meta.url), 'utf8'));
const check = (hanzi, answer, meaning = '') => {
  const userAnswer = fixTypos(answer, words, [meaning, ...Object.values(lists[hanzi]).flat()]);
  return gradeAnswer({ userAnswer, meaning, list: lists[hanzi] }).verdict;
};

test('every written answer gets the verdict it was written for', () => {
  const verdicts = { right: 'correct', almost: 'close', wrong: 'incorrect' };
  for (const [hanzi, list] of Object.entries(lists)) {
    for (const [kind, verdict] of Object.entries(verdicts)) {
      for (const answer of list[kind]) assert.equal(check(hanzi, answer), verdict, `${hanzi}: ${answer}`);
    }
  }
});

test('every phrase of a season has its answers', () => {
  const folder = new URL('../public/data/series/', import.meta.url);
  const { series } = JSON.parse(fs.readFileSync(new URL('index.json', folder), 'utf8'));
  for (const { videoId } of series.flatMap(({ episodes }) => episodes)) {
    const { stops } = JSON.parse(fs.readFileSync(new URL(`${videoId}.json`, folder), 'utf8'));
    for (const { hanzi } of stops) assert.ok(lists[hanzi], hanzi);
  }
});

test('the way people really type it', () => {
  const cases = {
    correct: [
      ['放弃', 'He gave up!'], ['放弃', 'giving up on something'], ['放弃', 'to abondon'], ['放心', "don't worry about it"],
      ['不好意思', 'embarassed'], ['来不及', "there isn't enough time"], ['不行', "it's not ok"], ['结婚', 'getting married to someone'],
      ['拍马屁', "to kiss someone's ass"], ['没错', 'not wrong'], ['邻居', 'nieghbour'], ['请假', 'taking time off from work'],
      ['算了', 'whatever / never mind'], ['不然', 'or else'], ['要是', 'if it were'], ['有道理', 'that makes a lot of sense'],
    ],
    close: [['万一', 'if'], ['怀疑', 'to not believe'], ['放弃', 'let go'], ['放弃', 'give in']],
    incorrect: [
      ['放弃', "don't give up"], ['放心', 'worry'], ['没错', 'wrong'], ['以后', 'before'], ['有道理', "it doesn't make sense"],
      ['离婚', 'get married'], ['确定', 'not sure'], ['不在乎', 'care'], ['放弃', 'give'],
    ],
    unsure: [['放弃', 'keep walking'], ['机会', 'change'], ['突然', 'no idea'], ['突然', '?'], ['钥匙', 'monkey']],
  };
  for (const [verdict, answers] of Object.entries(cases)) {
    for (const [hanzi, answer] of answers) assert.equal(check(hanzi, answer), verdict, `${hanzi}: ${answer}`);
  }
});

test('a right word among others is not a right answer', () => {
  const cases = [
    ['小伙子', 'big fat man'], ['大哥', 'fat man'], ['老婆', 'fat wife'], ['麻烦', 'big fat problem'], ['医院', 'smelly hospital'],
    ['本来', 'go to the moon'], ['生产', 'make a big mess'], ['暂时', 'pizza time'], ['做梦', 'bad dream about fish'],
  ];
  for (const [hanzi, answer] of cases) assert.equal(check(hanzi, answer), 'unsure', `${hanzi}: ${answer}`);
  const fine = [
    ['聪明', 'very smart'], ['可惜', 'such a shame'], ['建议', 'to give advice'], ['老婆', 'I think it means wife'],
    ['浪费', 'wasting time'], ['收拾', 'to clean up the room'], ['拍马屁', 'sucking up to the boss'],
  ];
  for (const [hanzi, answer] of fine) assert.equal(check(hanzi, answer), 'correct', `${hanzi}: ${answer}`);
});

test('without a list nobody is told they are wrong', () => {
  const card = { meaning: 'to give up; to abandon', sentenceTranslation: 'We really can not give up on him now.' };
  assert.equal(gradeAnswer({ ...card, userAnswer: 'abandoning' }).verdict, 'correct');
  assert.equal(gradeAnswer({ ...card, userAnswer: "we really can't give up on him now" }).verdict, 'correct');
  assert.equal(gradeAnswer({ ...card, userAnswer: 'keep going' }).verdict, 'unsure');
  assert.equal(gradeAnswer({ ...card, userAnswer: "don't give up" }).verdict, 'unsure');
});

test('typos are repaired, and real words are left alone', () => {
  const fix = (text, ...hints) => fixTypos(text, words, hints);
  assert.equal(fix('woood', 'wood'), 'wood');
  assert.equal(fix('no wunder', 'no wonder'), 'no wonder');
  assert.equal(fix('a bussiness trip', 'business trip'), 'a business trip');
  assert.equal(fix('ofc im sure'), "of course i'm sure");
  assert.equal(fix('embarased', 'embarrassed'), 'embarrassed');
  for (const text of ['a chance to change', 'clean the monkey house', 'bragging about a chore', "it's nothing, I don't care"]) {
    assert.equal(fix(text, 'clear money horse chance'), text);
  }
});
