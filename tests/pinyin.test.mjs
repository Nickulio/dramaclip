import test from 'node:test';
import assert from 'node:assert/strict';
import { pinyinItems, toPinyin } from '../src/pinyin.js';

const CASES = {
  得: {
    děi: ['但是你得答应我', '我还得赶紧去', '房子得自己盖', '那还不得靠你', '你真得注意', '你可得当心'],
    de: ['我觉得呀', '你说得对', '怪不得', '舍不得花钱', '受得了吗', '他伤得那么重', '还记得我吗'],
    dé: ['万不得已', '不得不去', '可是不得了', '得罪谁', '我得不到', '取得了突破', '洋洋自得'],
  },
  地: {
    de: ['好好地生活', '努力地追求', '彻底地康复', '踏踏实实地过日子', '偷偷地看', '潇洒地过日子'],
    dì: ['什么地方', '卖烤地瓜', '这块地要改', '实地考察', '在原地等我', '天经地义', '出人头地', '洒满大地'],
  },
  干: { gàn: ['你干啥呀', '活干完了', '你干吗去', '这是谁干的'], gān: ['一来干净', '饼干盒', '干脆不去'] },
  只: { zhǐ: ['我只知道', '就只剩一个', '只是想'], zhī: ['那只猫', '一只眼', '有只猫'] },
  还: { huán: ['把钱还给我', '你必须还钱', '还上了'], hái: ['你还记得', '医生还要忙', '他还给我买了'] },
  教: { jiāo: ['谁教你的', '我教过你'], jiào: ['吴教授', '青年教师', '请教你'] },
  长: { zhǎng: ['你长得像她', '厂长'], cháng: ['这么长时间', '时间长了'] },
  倒: { dào: ['我倒是想', '你倒好'], dǎo: ['晕倒了', '倒大霉'] },
};

for (const [char, readings] of Object.entries(CASES)) {
  test(`${char} is read the way each line needs`, () => {
    for (const [reading, lines] of Object.entries(readings)) {
      for (const line of lines) {
        assert.equal(pinyinItems(line).find((item) => item.origin === char).pinyin, reading, line);
      }
    }
  });
}

test('every character keeps its own entry and other words are left alone', () => {
  assert.equal(pinyinItems('你好，世界 A').map((item) => item.origin).join(''), '你好，世界 A');
  assert.equal(toPinyin('误会'), 'wù huì');
});
