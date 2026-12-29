import assert from 'node:assert/strict';
import test from 'node:test';
import { withoutEmDashes } from '../api/_text.js';

test('takes out em-dashes without gluing words or changing meaning', () => {
  for (const [from, to] of [
    ['It means — "give up"', 'It means, "give up"'],
    ['"算了" — "forget it" — is what you say.', '"算了", "forget it", is what you say.'],
    ['He said "stop—" and left', 'He said "stop" and left'],
    ['She came back in 1975 — 2 years late.', 'She came back in 1975, 2 years late.'],
    ['5 – 10 minutes, HSK 3–4', '5-10 minutes, HSK 3-4'],
    ['a mother–daughter talk', 'a mother-daughter talk'],
    ['Wait—what? — Not quite —', 'Wait, what? Not quite'],
    ['他说——你别走', '他说，你别走'],
    ['a well-known phrase', 'a well-known phrase'],
    [' — ', ''],
    [null, ''],
  ]) {
    assert.equal(withoutEmDashes(from), to);
    assert.equal(withoutEmDashes(to), to);
  }
});
