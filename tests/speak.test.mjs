import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pickVoice } from '../src/speak.js';

const voice = (name, lang, localService = true) => ({ name, lang, localService });

test('picks a good Mandarin voice and never Cantonese, Taiwanese or a joke voice', () => {
  const mac = [
    voice('Samantha', 'en-US'),
    voice('Eddy (Chinese (China mainland))', 'zh-CN'),
    voice('Tingting', 'zh-CN'),
    voice('Sinji', 'zh-HK'),
    voice('Meijia', 'zh-TW'),
    voice('Google 普通话（中国大陆）', 'zh-CN', false),
  ];
  assert.equal(pickVoice(mac).name, 'Google 普通话（中国大陆）');
  assert.equal(pickVoice(mac, { localOnly: true }).name, 'Tingting');
  assert.equal(pickVoice([voice('Samantha', 'en-US'), voice('Sinji', 'zh-HK')]), undefined);
  assert.equal(pickVoice([voice('Chinese', 'zh_CN_#Hans')]).name, 'Chinese');
});
