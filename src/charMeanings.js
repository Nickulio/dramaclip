/**
 * What single characters mean inside everyday words. The dictionary lists one reading for each, and for
 * common ones that is often a rare one: 听 as an old word for smiling, 离 as a mythical beast.
 */
const BY_READING = `
吗ma:(makes a question) 吗má:what (spoken) 听tīng:to listen 说shuō:to say 说shuì:to persuade 地dì:ground; place 地de:(makes an adverb)
么me:(ending of 什么 and 怎么) 子zi:(ending of a noun) 吧ba:(softens a sentence) 离lí:to leave; apart from 的dí:true, in 的确
的de:(links a word to what it describes) 拾shi:to pick up; to tidy 拾shí:to pick up 为wèi:for; because of 为wéi:to do; to be 了liǎo:to finish; to manage
了le:(it happened, or changed) 无wú:without 干gàn:to do 干gān:dry 据jù:according to; proof 息xi:rest; news 叔shu:uncle 足zú:foot; enough
个gè:(counts things) 个ge:(counts things) 个gě:self, in 自个儿 作zuò:to do; to make 底dǐ:bottom 底de:(old form of 的) 奇qí:strange; rare 奇jī:odd (number)
谁shuí:who 谁shéi:who 打dǎ:to hit; to do 分fèn:share; part 分fēn:to divide; minute 糊hú:muddled 糊hu:muddled 涂tu:muddled, in 糊涂 踏tā:steady, in 踏实
踏tà:to step on 要yào:to want; must 要yāo:to demand 正zhèng:straight; just now 正zhēng:first, in 正月 万wàn:ten thousand 结jié:knot; to tie 结jiē:sturdy; to bear fruit
着zháo:to touch; to reach 着zhe:(still going on) 着zhāo:a move; a trick 比bǐ:to compare 刺cì:to stab; thorn 差chà:to lack; bad 差chā:difference 差chāi:errand; to send
儿ér:son; child 儿r:(soft ending) 戚qi:relative 戚qī:relative 系xi:to connect 系xì:to connect; to tie 刚gāng:just now 刚gang:just now 模mú:mould; pattern
模mó:model 上shàng:up; on 上shang:up; on 趟tàng:a trip 重zhòng:heavy; serious 重chóng:again 熬áo:to endure; to stew 委wěi:to entrust; grievance
屈qu:wronged 屈qū:wronged; to bend 居jū:to live; to be at 钥yào:key 匙shi:key, in 钥匙 匙chí:spoon 背bèi:back; to learn by heart 背bēi:to carry on the back
假jiǎ:fake; false 假jià:holiday; time off 单dān:single; list 兴xìng:interest; joy 兴xīng:to rise 看kàn:to look 看kān:to watch over 体tǐ:body 合hé:to fit; together
合he:to fit; together 头tou:(ending of a noun) 头tóu:head 士shi:person, in a job title 大dài:big, in 大夫 得de:(links a verb to how it goes) 得dé:to get 得děi:must
行xíng:to go; okay 行háng:line; trade 仔zǐ:fine; careful 提tí:to lift; to mention 提dī:to beware 数shù:number 数shǔ:to count 伙huo:partner; group 伙huǒ:partner; group
格gé:pattern; standard 吵chǎo:noisy; to quarrel 台tái:stage; platform 切qiè:close to; eager 切qiē:to cut 里li:inside 里lǐ:inside 应yīng:should; to agree
应yìng:to answer 发fā:to send out 发fa:to send out 发fà:hair 不bu:not 好hào:to be fond of 好hǎo:good; well 少shǎo:few 少shào:young 长zhǎng:to grow; chief 长cháng:long
只zhī:(counts animals) 只zhǐ:only 种zhòng:to plant 种zhǒng:kind; seed 空kòng:free time; gap 空kōng:empty; air 当dāng:to serve as; when 当dàng:proper; to treat as
中zhòng:to hit; to win 中zhōng:middle 相xiāng:each other 相xiàng:looks; photo 难nán:difficult 难nàn:disaster 间jiān:between; room 处chù:place 处chǔ:to get along
教jiāo:to teach 教jiào:teaching; religion 觉jué:to feel 觉jiào:sleep 朝cháo:towards; dynasty 朝zhāo:morning 转zhuǎn:to turn 转zhuàn:to go around 都dōu:all; even
都dū:capital 还hái:still; also 还huán:to give back 没méi:not have; not 便biàn:convenient 便pián:cheap, in 便宜 乐lè:happy 乐yuè:music 落luò:to fall 弹tán:to bounce; to play
弹dàn:bullet 藏cáng:to hide 藏zàng:treasure 调tiáo:to adjust 调diào:tune; to transfer 解jiě:to untie; to solve 薄báo:thin 薄bó:slight 来lai:to come 去qu:to go
道dào:way; to say 道dao:way; to say 气qi:air; mood 气qì:air; anger 会huì:can; will; to meet 就jiù:then; right away 才cái:only then; talent 把bǎ:to take; to hold
一yí:one 一yì:one 一yī:one 不bú:not 不bù:not 老lǎo:old 久jiǔ:long (time) 嘛má:what (spoken) 嘛ma:(it is obvious) 咋zǎ:how; why (spoken) 视shì:to look at 家jiā:home; family 麻má:numb; hemp 第dì:(makes first, second, third)
给gěi:to give 被bèi:by (something is done to one) 让ràng:to let; to make 真zhēn:real; really 太tài:too; very 很hěn:very 再zài:again; then 又yòu:again 也yě:also
`;
const KNOWN = new Map(
  BY_READING.trim()
    .split(/\s+(?=[\u4e00-\u9fff][a-zà-üāēīōūǎěǐǒǔ]+:)/)
    .map((entry) => [entry.slice(0, entry.indexOf(':')), entry.slice(entry.indexOf(':') + 1)])
);

const toneless = (reading) => reading.normalize('NFD').replace(/[\u0300\u0301\u0304\u030c]/g, '').normalize('NFC').toLowerCase();

/** A short meaning of a character the way it is read here, or '' when the dictionary only has another reading. */
export function meaningOfChar(char, reading, lookUp) {
  const known = KNOWN.get(char + reading);
  if (known) return known;
  const entry = lookUp(char);
  if (!entry) return '';
  const own = entry.pinyin.toLowerCase();
  // A syllable that lost its tone at the end of a word is still the same one
  const isSame = own === reading || (toneless(reading) === reading && toneless(own) === reading);
  const senses = entry.meaning
    .replace(/\((?:bound form|coll\.|fig\.|literary|coverb)\)\s*/g, '')
    .split(/;\s*/)
    .filter((sense) => !/^\(|used in|variant of|surname|Taiwan|archaic|\|/.test(sense));
  return isSame ? senses.slice(0, 2).join('; ') : '';
}
