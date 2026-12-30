import { pinyin as compute } from 'pinyin-pro';

// pinyin-pro picks the wrong reading for some everyday characters with more than one: it reads 你得走
// as "nǐ dé zǒu" and 干活 as "gān huó". `before` and `after` are the text on either side of the character.
const GET = /^(?:到|知|意|罪|逞|手(?!写)|分(?!清|开|手|给|成)|奖|病|以|体|失|当(?!心|面|着|兵|妈|爸)|力|益|救|宠)/;
const AFTER_VERB = /(?:觉|记|懂|懒|晓|认|值|显|省|来|使|用|说|做|等|吃|听|看|走|长|写|画|过)$/;
const HAVE_TO =
  /(?:^|[\s我你您他她它们咱俩都也还就又才总非必须可只便却那这谁定肯先今明天家钱能是爸妈]|估计|恐怕|至少|起码|以后|现在|房子|的话|时候|那么|所以|但是|不过|除非|看来|反正|毕竟|早晚|迟早|眼下|当然|[真着回事车]|事情)$/;

/** 得 is dé (to get), děi (to have to), or de between a verb and how it is done. */
function readDe(before, after) {
  if (/不$/.test(before)) {
    if (/[舍怪怨恨巴顾由免少见要算记觉]不$/.test(before)) return 'de';
    // 那还不得靠你, where it means "wouldn't you have to"
    return !after || /^(?:[已不了而超\s吧啊呀]|强求|有误)/.test(after) ? 'dé' : 'děi';
  }
  if (/^慌/.test(after)) return 'de';
  if (/[获取夺争所难没焉自]$|已经$/.test(before) || /^了/.test(after) && /[的多输]$/.test(before) || /赢$/.test(before) && !/^[多很]/.test(after)) return 'dé';
  if (/^到/.test(after) && /[受找想办买拿]$/.test(before)) return 'de';
  if (AFTER_VERB.test(before)) return 'de';
  if (GET.test(after)) return 'dé';
  if (/[死坏累急疼气][你我他她]$/.test(before)) return /^了/.test(after) && /死[你我他她]$/.test(before) ? 'dé' : 'de';
  if (HAVE_TO.test(before)) return /^(?:了|不到|得)/.test(after) || /得$/.test(before) ? 'dé' : 'děi';
  return 'de';
}

const GROUND_NEXT = /^(?:[方儿点瓜震址步摊铺块位区面理下道主图狱板毯铁产球盘头契炉势带灵形窖里质基义]|上)/;
const GROUND_BEFORE =
  /(?:[这那块土场工各外当本内野墓基草雪天种原两产陆圣山遍满空田荒绿亩北南家咋斗辟经摆打占扫就异没有是把跪史余花]|(?:^|[^实])实|人生|目的|[^挨个]个|[^叽]一|在|[^潇]洒|人头|[^很极最]大|百三|我|之|了一)$/;

/** 地 is dì (ground, place), or de between a word like 好好 and what is done that way. */
function readGround(before, after) {
  const own = before.split(/\s/).pop();
  if (own.length < 2 || GROUND_BEFORE.test(own)) return 'dì';
  const isDoubled = /(.)\1$/.test(own);
  return GROUND_NEXT.test(after) && !(isDoubled && /^[上下]/.test(after)) ? 'dì' : 'de';
}

const RULES = {
  得: readDe,
  地: readGround,
  干(before, after, now) {
    if (/^(?:啥|什么|吗|嘛)/.test(after)) return 'gàn';
    if (/^(?:净|脆|杯|燥|旱|涸|枯|洗|爹|妈|妹|儿子|女儿|涉|扰|戈|瘪|巴|粮|果|货|瞪眼|着急)/.test(after)) return 'gān';
    if (/[饼晒晾擦吹烘烤喝肉笋葡萄豆风]$/.test(before)) return 'gān';
    return /^(?:啥|什|吗|嘛|活|了|这|那|完|得|不|成|事|过|出|到|起|点|一|好|掉|着|的|部|劲|吧|呢|$|\s)/.test(after) ? 'gàn' : now;
  },
  只(before, after, now) {
    if (/^(?:是|有|要|能|会|想|剩|好|不|怕|得|知|做|看|开|讲|会|管|求|为|可|够|用|当|想|写|说|认|顾|听|见)/.test(after)) return 'zhǐ';
    if (/^[眼猫狗鸡鸟鞋羊兔]/.test(after) || (now === 'zhī' && /是$/.test(before))) return 'zhī';
    return /[一二两三四五六七八九十百千万几每那这哪半船]$/.test(before) ? 'zhī' : 'zhǐ';
  },
  倒(before, after, now) {
    if (/^(?:是|不如|不是|要|好|想|还|也|挺|真|觉|没|省|有|可以|水|茶|酒|影|车|退|垃圾|数|计时)/.test(after) && !/[晕摔跌推打病倾累吓]$/.test(before)) return 'dào';
    return now;
  },
  教(before, after) {
    if (/^(?:授|师|室|育|导|训|堂|程|材|研|唆|学|练|养|官|科|徒|诲|条|会(?:里|的人))/.test(after) && !/^学(?:生|会)/.test(after)) return 'jiào';
    if (/请$|相夫$|可$/.test(before)) return 'jiào';
    return /(?:管|家|宗|佛|任|主|说|调|受|文|信|执|支|助|领|指|身)$/.test(before) && !/^[你我他她]/.test(after) ? 'jiào' : 'jiāo';
  },
  长(before, after, now) {
    return /^(?:得|大|高|这么大|那么大|胖|出|满|成|个|相|的(?:像|真|好|挺|这么|那么))/.test(after) && !/[很多不好太更最]$/.test(before) ? 'zhǎng' : now;
  },
  还(before, after, now) {
    if (/^(?:钱|债|清|账|款|给(?:[我你您他她它人]们?|爸妈)?(?:$|[\s钱账了吧啊呀的行])|不起|得起|完(?:$|钱|了)|书|手|价|礼|愿|上(?:$|[\s了吧的])|回去|回来)/.test(after) || /[偿归退]$/.test(before)) return 'huán';
    return 'hái';
  },
  着(before, after, now) {
    if (/^[急火凉迷]/.test(after)) return 'zháo';
    return now;
  },
  都(before, after, now) {
    return /[首成京故古建]$/.test(before) || /^(?:市|城|督)/.test(after) ? 'dū' : 'dōu';
  },
  行(before, after, now) {
    return /[不太]$/.test(before) && !/^[业家当]/.test(after) ? 'xíng' : now;
  },
};

/** One entry for each character, the way pinyin-pro gives them with `type: 'all'`. */
export function pinyinItems(text) {
  const items = compute(text, { type: 'all' });
  const chars = items.map((item) => item.origin);
  return items.map((item, i) => {
    const rule = RULES[item.origin];
    if (!rule || !item.isZh) return item;
    const reading = rule(chars.slice(0, i).join(''), chars.slice(i + 1).join(''), item.pinyin);
    return reading === item.pinyin ? item : { ...item, pinyin: reading };
  });
}

/** The pinyin of a word or line, with spaces between the syllables. */
export function toPinyin(text) {
  return pinyinItems(text).map((item) => item.pinyin || item.origin).join(' ').replace(/\s+/g, ' ').trim();
}
