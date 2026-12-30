/**
 * Real English words that are one letter away from another real word, such as "chance" and "change".
 * Somebody who types one of them meant it, so the answer check does not read it as a typo of the other.
 */
export const LOOKALIKES = new Set(
  `
  accent accept action adapted addiction addition adopted advice advise advised adviser advisor after agreed
  agrees aimed alone along alter among angel anger angle ankle appeal appeals appear appears apple apples
  applies apply armed assess assets assume assumed assure assured attached attacked auction audio audit awake
  award aware backing backs ballet ballot balls bands banking banks banned banner bases basic basin basis battle
  battles beach beans beard bearing bears beast beating beats being beings belly bench better betting bills
  billy bitter black blacks blade blake blame blank blast bleeding blend blind block blocks blogs blown blows
  board boats bonds bones bonus books boost booth boots boring bother bottle bottles bought boxes boxing brake
  brands brave breach bread break breast breath breed breeding bring brings broad broke brooks brother brought
  bucks build built bullet bulls bunch buried burned burns burnt burst buses butler butter calls cancel cancer
  cannon cannot canon canyon capital capitol cards career cares carried carrier carries carry carter cases casey
  castle cattle cause causes cease cells chain chains chair chairs chance chances change changed changes
  changing chapter charge charged charges charging charles charm charming chart charter chase cheap cheat
  cheating check cheek cheer chess chest chick child chile chill chips chose chuck civic civil clark clash class
  clause clean cleaned cleaning clear cleared clearing clerk click clips clock close closed closer closes closet
  coach codes colombia columbia comes compete complete concept concepts concern concerns concert concerts
  consent consumed consumer contact contacts content contest context contract contracts contrast convert cooking
  cooler cooling cooper copper corps costa costs couch cough count counted counter counties countries country
  counts county course court courts crash crashed creating creek crops cross crowd crown crush crushed curry
  curse curve daily dairy dancer danger deals dealt death decade decades deceased decide decides decreased
  defend defended defender denial dental depend depth desert designed designer dessert diary dining divide
  divine diving doing drain drank drawn draws drink driven driver drives driving drone drove drunk dying easier
  easter employed employee employer eternal except expect expert experts export exports extend extent external
  faces factors factory facts failed failing fails falling falls farmer farming farms faster favor feeding
  feeling fellow fever fewer field fifth fifty fight fights filed files filing filled filling filmed filming
  films finding finds fired fires firing firms fixed fixing flame flames flash flavor flesh flies flight flights
  flood floor flour follow forced forcing formal format formed former forming forms forth forty foster founded
  founder founding fourth frame frames fresh fried front frost funded funding funds games garage garbage gates
  generic genetic gentle gently germans germany giant giants glass grace grade grand grande grant grants grasp
  grass grave greek green grind gross grove grown grows guess guest handed handled hands handy harder hardest
  harper harvest hated hatred haven headed heading healing heard hearing heart heated heating heaven hiding
  hiring holds holes holmes homes hopes horse horses house houses hunger hunter hunting hurting ideal ideas
  identify identity inner intel intend intent inter invented invested joins joint julia julie killed killer
  kinda kinds kings lakes lands lanes laser lasted lasting later latter launch lawyer lawyers layer layers
  laying leading leads lease least leave leaving leeds letter lifted lifting lighting lightning liked likes
  liking lined lines linked linking links listed listen listing lived liver lives living loading loads loans
  local locked locker locks lonely looked looks lords loser loses losing losses loved lovely lover loves loving
  lower loyal lunch lying lynch maine major maker makes making males managed manager manages march marine marked
  market marking marry massage master masters match mates matter matters mayor meals means medal medals mental
  merry message messed metal metals miles mills minds mines mining minus missed mistaken mistakes mixing model
  modes money monkey month moses mouth moves movies naked named nation nearby nearly never newer normal norman
  notable notably nothing noting notion offence offense officer offices older optical optimal order owned owner
  packed packing packs paint painted painting palace pants parent parking parks parts party passed patch patent
  patient paying peace petty phase phrase picked picking picks pills pissed pitch place placed places placing
  plane planes planet planets planned plans plant planted plants plate plates played player players playing
  plays point pointed pointing points poison poker police policy polite polls portal ports possible possibly
  postal posted poster posts powder power prayer prayers praying precious premises present pretty prevent
  previous price prices pride prime prince print printed printing prints prison prize prizes probe produce
  produced producer produces product products project promises properly property protect protest prove proved
  proven proves provided provider provides pulls pulse purse qualify quality quite quote races racing racism
  racist radio raises raising rally ranging ranking raped rapid rated rates rating ratio reach react reads ready
  really received receiver receives regard regards reign related relaxed remain remainder remained reminded
  reminder remote remove report reported reporter resign resort retail retain retained revenge revenue reward
  rewards rider riders rides riding rises rising risks river rivers roads robots rocks rocky roles rolled roller
  rolls rooms roots roses rules sacred sadly safely safety sailing sales sally sample saves saving saying scale
  scales scare scared scary scope score scored scores scout scream seats seattle seeds seeing seeking seeks
  seems seized selling sells sending sends series served server serves setting settle shade shades shake shaking
  shall shame shane shape shaped shapes share shared shares sharing shark sharks sharp sheep sheer sheet shelf
  shell shift shifts shine shipped shipping ships shirt shirts shock shoes shook shoot shooter shooting shoots
  shopping shops shore short shorter shorts shots shout shouting showed shower shown shows sides sight signing
  silly simple simply singing sites sitting sized sizes skill skirt skull slaves sleep slice slide slight
  slipped slower small smart smell smells smiling smoke snake sneak socks sorts space spare spark speak speed
  speeds spell spelling spend spending spends spike spite spoil spoke sport sports spots spring springs sprint
  stack staff stage stages stairs stake stakes staring stark starring stars start started starter starting
  starts state stated states stating stats statue status stayed staying stays steak steal stealing steam steel
  steep stepped stepping steps sterling stick sticks still stock stocks stole stone stones stopped stopping
  stops store stored stores stories storm story stranger streak stream strike string strings stroke strong
  stronger struck stuart stuck studies studios stuff style submit sucks suite summit swear sweat sweep sweet
  swift tables tablet takes taking tales talking talks tanks tasks taxes teacher teaches teams tears tends terms
  tests texts thank thanks theme there these thick thing things think thinks thorough those though thread threat
  threats three threw throat through times tired tires topic touch tough tourism tourist toxic trace track
  tracks trade trail trailer train trained trainer trains traits trans treasure treasury treat treats treaty
  trees trends trial tribal tribes trick tricks tricky tried tries trips truck trucks trunk units unity value
  valve vector vegan vegas victor viral vital voted voter votes wages waist waited waiting waking walked walker
  walking walks walls wanted wanting warming warned warner warning washed washing wasted wasting watch waves
  weight wells whale whenever wherever while whole whose widow window winds wings winner winter wished witch
  wives woods words worked worker works world worlds worse worst would wound wright wrist writer writes writing
  `
    .trim()
    .split(/\s+/)
);
