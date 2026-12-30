/** Checks an answer: first against what was written down for the phrase, then with the small AI. */
import { getAnswerList, loadAnswerLists } from './answerLists.js';
import { gradeAnswer } from './grader.js';
import { smallAi } from './smallAi.js';
import { fixTypos } from './spelling.js';
import { startTutor } from './tutor.js';

const READING = {
  correct: 'Right meaning.',
  close: 'You are close. The full meaning is below.',
  incorrect: 'Here is what it means.',
};
const LISTENING = {
  correct: 'You caught what was going on.',
  close: 'You caught a part of it. Here is the whole scene.',
  incorrect: 'Something else was going on. Here is the scene.',
};

const loadWords = () => import('./englishWords.js').then((words) => words.default);

/** Everything a check needs, so that it is there by the time somebody has typed an answer. */
export function prepareAnswerCheck() {
  loadWords().catch(() => {});
  loadAnswerLists();
  smallAi.start();
  startTutor();
}

async function repair(answer, hints) {
  try {
    return fixTypos(answer, await loadWords(), hints);
  } catch {
    return answer; // offline, and never loaded before
  }
}

function whyNot() {
  const { state, progress } = smallAi.status();
  return state === 'loading' && progress > 0 ? `The answer check is still downloading (${progress}%). ` : '';
}

/** Gives { verdict, feedback }. The verdict is 'unsure' when only the learner can tell. */
export async function checkAnswer(answer, clip, { isListening = false } = {}) {
  if (isListening) {
    const scene = clip.sceneEnglish;
    const verdict = scene ? await smallAi.ask({ answer: await repair(answer, [scene]), scene }) : null;
    if (verdict) return { verdict, feedback: LISTENING[verdict] };
    return { verdict: 'unsure', feedback: `${whyNot()}Compare your answer with the scene below.` };
  }

  const list = await getAnswerList(clip.hanzi);
  const { meaning, sentenceTranslation } = clip;
  const hints = [meaning, sentenceTranslation || '', ...Object.values(list || {}).flat()];
  const said = await repair(answer, hints);
  const known = gradeAnswer({ userAnswer: said, meaning, sentenceTranslation, list });
  if (known.verdict === 'correct') return known;
  const verdict = await smallAi.ask({ answer: said, meaning, list, known: known.verdict });
  return verdict ? { verdict, feedback: READING[verdict] } : { ...known, feedback: whyNot() + known.feedback };
}
