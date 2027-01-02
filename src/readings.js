/**
 * The dictionary keeps one reading of every character, and for many everyday ones it is the rare one: 说 as shuì,
 * "to persuade". For others it starts with a rare meaning: 别 as "to leave". This is what people hear in a drama.
 */
const EVERYDAY = `
啊 a|(at the end of a sentence) softens it or shows feeling
说 shuō|to say; to speak; to talk
吗 ma|(turns a sentence into a yes or no question)
吧 ba|(at the end of a sentence) suggests something, or guesses: right?
要 yào|to want; to need; to be going to
看 kàn|to look at; to watch; to read; to think, to have an opinion
上 shàng|up; on; to go up; to go to (work or school); last, previous
呀 ya|(at the end of a sentence) softens it, like 啊
个 gè|(the most common measure word, for people and things)
个 ge|(the most common measure word, for people and things)
行 xíng|all right, OK; to be good enough; to go, to travel
着 zhe|(after a verb) shows that it is going on
着 zháo|to touch, to reach; (after a verb) managing to do it; to catch (a cold, fire)
叶 yè|leaf; (surname) Ye
厂 chǎng|factory
得 de|(after a verb) links it to how well or how much
得 děi|must; to have to; to need
谁 shuí|who (also read shéi)
打 dǎ|to hit; to fight; to make (a phone call); to play (a ball game or cards)
听 tīng|to listen; to hear; to obey
干 gàn|to do; to work
更 gèng|more; even more
冯 féng|(surname) Feng
嘛 ma|(at the end of a sentence) shows that something is obvious
跑 pǎo|to run; to run away
比 bǐ|to compare; than
弄 nòng|to do; to make; to handle, to fiddle with
为 wèi|for; because of
嗯 ǹg|(agreeing) mm, yes
嗯 ńg|(asking) hm?
几 jǐ|how many; a few
吴 wú|(surname) Wu
假 jiǎ|fake; false
假 jià|holiday; leave from work
正 zhèng|straight; proper; just now, in the middle of doing something
混 hùn|to mix; to get by, to drift along; to mess around
强 qiáng|strong; better
强 qiǎng|to force
地 dì|ground; land; place
地 de|(after a describing word) makes it say how something is done
只 zhī|(measure word for animals and for one of a pair)
待 dài|to wait for; to treat (somebody)
嘞 lei|(at the end of a sentence) sounds lively and friendly
提 tí|to lift, to carry; to bring up, to mention
累 lèi|tired
累 lěi|to pile up
读 dú|to read; to study
调 tiáo|to adjust; to mix
差 chà|to be short of; bad, poor
离 lí|to leave; away from
趟 tàng|(measure word for trips)
红 hóng|red; popular
南 nán|south
抢 qiǎng|to grab; to rob; to rush to do first
号 hào|number; day of the month; size
还 huán|to give back; to pay back
还 hái|still; also; even
吓 xià|to scare
场 chǎng|place, field; (measure word for shows, games and scenes)
喂 wèi|hey; to feed
挣 zhèng|to earn
台 tái|stage, platform; (measure word for machines)
结 jié|to tie; knot; to finish, to settle
结 jiē|(of a plant) to bear (fruit)
万 wàn|ten thousand
喽 lou|(at the end of a sentence) like 了, with more life in it
骑 qí|to ride (a horse or a bicycle)
了 liǎo|to finish; (after 不 or 得) can or cannot manage it
攒 zǎn|to save up
数 shù|number
数 shǔ|to count
无 wú|not have; without
派 pài|to send (somebody); group, faction
处 chù|place; department
处 chǔ|to get along with; to deal with
石 shí|stone
胖 pàng|fat
华 huá|China, Chinese; splendid
炸 zhà|to explode; to blow up
尽 jìn|to use up; to do all one can
追 zhuī|to chase; to run after; to court
扛 káng|to carry on the shoulder; to hold out
缝 fèng|crack; seam
缝 féng|to sew
弹 tán|to play (an instrument); to flick
占 zhàn|to take up; to occupy
重 zhòng|heavy; serious
重 chóng|again; to repeat
单 dān|single; only; list, bill
倒 dào|to pour; the other way round; (but) actually
倒 dǎo|to fall over
脏 zāng|dirty
划 huà|to draw (a line); to plan
合 hé|to close; to fit; together
汤 tāng|soup
落 luò|to fall; to drop
发 fà|hair
发 fā|to send out; to hand out; to become
卡 qiǎ|to get stuck; to choke on
卡 kǎ|card; to stop, to block
吵 chǎo|noisy; to quarrel
夹 jiá|to press between two things; to pick up with chopsticks; folder
夹 jiā|to press between two things; to pick up with chopsticks
切 qiè|close to; anxious
长 zhǎng|to grow; older; head, chief
长 cháng|long
哦 ò|(just understanding) oh
作 zuò|to do; to make; to act as
片 piàn|thin slice; (measure word for flat things and stretches of land)
鸟 niǎo|bird
背 bèi|back (of the body); to learn by heart; behind somebody's back
背 bēi|to carry on one's back
散 sàn|to scatter; to break up, to end
创 chuàng|to start; to create
好 hào|to be fond of
好 hǎo|good; well; very; all right
分 fèn|part, share
分 fēn|to divide; minute; cent; point
圈 quān|circle; ring
约 yuē|to make an appointment; to invite; about, roughly
术 shù|skill; technique
觉 jué|to feel
觉 jiào|sleep
虾 xiā|shrimp
校 xiào|school
折 zhé|to fold; to break; discount
应 yìng|to answer; to deal with
应 yīng|should; to agree
柜 guì|cupboard; counter
曲 qǔ|song; tune
奇 qí|strange; rare
价 jià|price
斗 dòu|to fight; to compete
炮 pào|cannon; firecracker
服 fú|clothes; to give in; to take (medicine)
不 bù|not; no
跟 gēn|with; and; to follow
别 bié|don't; other; to part
把 bǎ|(before a noun) brings forward what something is done to; to hold
里 lǐ|in; inside
点 diǎn|a little; o'clock; to order (food); to light
方 fāng|side; direction; square; (surname) Fang
家 jiā|home; family; (measure word for shops and companies)
过 guò|to pass; to cross; (after a verb) to have done it before
呢 ne|(at the end of a sentence) what about...?; softens a question
阿 ā|(before a name or a word like aunt) makes it familiar
费 fèi|to cost, to take (effort or time); fee
对 duì|right, correct; to, towards
让 ràng|to let; to make somebody do something; to give way
嘞 lē|(at the end of a sentence) sounds lively and friendly
踏 tā|used in 踏实, settled and at ease
底 dǐ|bottom; end
诶 ēi|(calling somebody) hey
中 zhòng|to hit (a target); to win; to fall for
泡 pào|to soak; to brew (tea); bubble
绿 lǜ|green
没 mò|to sink; to be covered by
不 bú|not; no
`;

const meanings = new Map(EVERYDAY.trim().split('\n').map((row) => row.split('|')));

/** What a character means when it is read this way, or null when only the dictionary knows. */
export const everydayMeaning = (word, pinyin) => meanings.get(`${word} ${pinyin}`) || null;

const toneless = (pinyin) => pinyin.toLowerCase().normalize('NFD').replace(/[\u0300-\u0304\u030c]/g, '');

/** The dictionary's reading is about another word. Not when one of them only lost its tone, or changed it next to another. */
export function isOtherReading(word, said, listed) {
  if (word.length > 1 || !said || !listed || '一不'.includes(word)) return false;
  const isNeutral = (pinyin) => toneless(pinyin) === pinyin.toLowerCase().normalize('NFD');
  if (toneless(said) !== toneless(listed)) return true;
  return said.toLowerCase() !== listed.toLowerCase() && !isNeutral(said) && !isNeutral(listed);
}
