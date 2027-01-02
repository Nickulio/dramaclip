import assert from 'node:assert/strict';
import test from 'node:test';
import { describeFit, EXPERIENCES, experienceOf, recommend } from '../src/experience.js';

const show = (id, difficulty, addedAt) => ({ id, difficulty, addedAt, episodes: [{ num: 1 }, { num: 2 }] });

test('a beginner starts with the first episode of the easiest show', () => {
  const list = [show('new', 'Harder', '2026-12-30'), show('old', 'Medium', '2026-12-01'), show('easy', 'Easier', '2026-12-31')];
  const { series, episode, why } = recommend(list, 1);
  assert.equal(series.id, 'easy');
  assert.equal(episode.num, 1);
  assert.match(why, /easier/);
  assert.equal(recommend(list, 5).series.id, 'new');
});

test('without difficulties it is the show that came first, and no claim about the level', () => {
  const { series, why } = recommend([show('new', undefined, '2026-12-30'), show('old', undefined, '2026-12-01')], 1);
  assert.equal(series.id, 'old');
  assert.doesNotMatch(why, /easier|level/);
  assert.equal(recommend([], 1), null);
});

test('says how an episode suits somebody only when both are known', () => {
  assert.equal(describeFit(1, 'Easier'), 'Good for you');
  assert.equal(describeFit(2, 'Harder'), 'A stretch for you');
  assert.equal(describeFit(6, 'Easier'), 'Comfortable for you');
  assert.equal(describeFit(0, 'Easier'), '');
  assert.equal(describeFit(3, undefined), '');
});

test('knows an answer again by its settings, and not once one of them was changed', () => {
  for (const { id, settings } of EXPERIENCES) assert.equal(experienceOf(settings), id);
  assert.equal(experienceOf({ ...EXPERIENCES[0].settings, autoStopCount: 30 }), null);
});
