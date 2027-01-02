/** Checks an answer: first against what was written down for the phrase, then with the small AI. */
import { getAnswerList, loadAnswerLists } from './answerLists.js';
import { gradeAnswer } from './grader.js';
import { decide, judgeTogether } from './judge.js';
import { smallAi } from './smallAi.js';
import { fixTypos } from './spelling.js';
import { askTutorToJudge, startTutor } from './tutor.js';

const READING = {
  correct: 'Right meaning.',
  close: 'You are close. The full meaning is below.',
  incorrect: 'A good try. Here is what it means.',
};
const LISTENING = {
  correct: 'You caught what was going on.',
  close: 'You caught a part of it. Here is the whole scene.',
  incorrect: 'Something else was going on. Here is the scene.',
};

const UNSURE = { verdict: 'unsure', feedback: 'Compare your answer with the meaning below. Did you have it?' };

const loadWords = () => import('./englishWords.js').then((words) => words.default);

/** Everything a check needs, so that it is there by the time somebody has typed an answer. */
export async function prepareAnswerCheck({ isQuiz = false } = {}) {
  loadWords().catch(() => {});
  loadAnswerLists();
  smallAi.start();
  await smallAi.settled(); // every check needs the small AI, so the big download does not slow it down
  startTutor({ mayDownload: isQuiz });
}

async function repair(answer, hints) {
  try {
    return fixTypos(answer, await loadWords(), hints);
  } catch {
    return answer; // offline, and never loaded before
  }
}

/** The small AI's verdict, with the tutor as a second judge if there is one. Null when there is no AI yet. */
async function askAi(question, clip, typed) {
  const [chances, lean] = await Promise.all([
    smallAi.ask(question),
    askTutorToJudge(clip, { ...question, answer: typed }),
  ]);
  if (!chances) return null;
  return decide(lean ? judgeTogether(question, chances, lean) : chances, Boolean(question.scene));
}

function whyNot() {
  const { state, progress } = smallAi.status();
  return state === 'loading' && progress > 0 ? `The answer check is still downloading (${progress}%). ` : '';
}

/** Gives { verdict, feedback }. The verdict is 'unsure' when only the learner can tell. */
export async function checkAnswer(answer, clip, { isListening = false } = {}) {
  if (isListening) {
    const scene = clip.sceneEnglish;
    const verdict = scene ? await askAi({ answer: await repair(answer, [scene]), scene }, clip, answer) : null;
    if (LISTENING[verdict]) return { verdict, feedback: LISTENING[verdict] };
    return { verdict: 'unsure', feedback: `${whyNot()}Compare your answer with the scene below.` };
  }

  const list = await getAnswerList(clip.hanzi);
  const { meaning, sentenceTranslation } = clip;
  const hints = [meaning, sentenceTranslation || '', ...Object.values(list || {}).flat()];
  const said = await repair(answer, hints);
  const known = gradeAnswer({ userAnswer: said, meaning, sentenceTranslation, list });
  if (known.verdict === 'correct') return known;
  const verdict = await askAi({ answer: said, meaning, list, known: known.verdict }, clip, answer);
  if (READING[verdict]) return { verdict, feedback: READING[verdict] };
  return verdict ? UNSURE : { ...known, feedback: whyNot() + known.feedback };
}
