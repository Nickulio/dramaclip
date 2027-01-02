/** How much Mandarin somebody knows, what that means for their quizzes, and which show suits them. */
import { markTranscriptsStale, setSetting } from './db.js';

export const EXPERIENCES = [
  {
    id: 'none',
    label: 'None yet',
    about: 'I am starting from zero.',
    settings: { hskLevel: 1, autoStopCount: 6, minSpacingSeconds: 300, studyMode: 'reading' },
  },
  {
    id: 'little',
    label: 'A little',
    about: 'I know hello, thank you and some words.',
    settings: { hskLevel: 2, autoStopCount: 10, minSpacingSeconds: 180, studyMode: 'reading' },
  },
  {
    id: 'talk',
    label: 'I can hold a simple conversation',
    about: 'I get by with friends or on a trip.',
    settings: { hskLevel: 3, autoStopCount: 15, minSpacingSeconds: 90, studyMode: 'reading' },
  },
  {
    id: 'advanced',
    label: 'Advanced',
    about: 'I follow most shows, and want to train my ear.',
    settings: { hskLevel: 5, autoStopCount: 15, minSpacingSeconds: 90, studyMode: 'listening' },
  },
];

export const HSK_EXPLAINED = "HSK is China's official Chinese test, from 1 (beginner) to 6.";

/** Sets everything that goes with the answer. Each episode gets its new quizzes when it is opened. */
export async function applyExperience(id) {
  const { settings } = EXPERIENCES.find((experience) => experience.id === id);
  for (const [key, value] of Object.entries({ ...settings, quizModeEnabled: true })) await setSetting(key, value);
  await markTranscriptsStale();
}

/** The answer these settings come from, or null when the learner changed them one by one. */
export const experienceOf = (current) =>
  EXPERIENCES.find(({ settings }) => Object.entries(settings).every(([key, value]) => current[key] === value))?.id || null;

const DIFFICULTIES = ['Easier', 'Medium', 'Harder'];
export const describeDifficulty = (difficulty) =>
  ({ Easier: 'Easier to follow', Medium: 'Medium difficulty', Harder: 'Harder to follow' })[difficulty] || '';

const bestFor = (level) => (level <= 2 ? 0 : level <= 4 ? 1 : 2);

/** A few words on how a show or episode suits the learner. Nothing when either side is unknown. */
export function describeFit(level, difficulty) {
  const at = DIFFICULTIES.indexOf(difficulty);
  if (!level || at === -1) return '';
  const distance = at - bestFor(level);
  if (distance === 0) return 'Good for you';
  return distance > 0 ? 'A stretch for you' : 'Comfortable for you';
}

/** Where to begin: the first episode of the show that is closest to the learner. */
export function recommend(list, level) {
  const distanceOf = ({ difficulty }) => {
    const at = DIFFICULTIES.indexOf(difficulty);
    return at === -1 ? 1 : Math.abs(at - bestFor(level || 1));
  };
  const [series] = [...list].sort(
    (a, b) => distanceOf(a) - distanceOf(b) || Date.parse(a.addedAt) - Date.parse(b.addedAt)
  );
  if (!series) return null;
  const isMatch = Boolean(series.difficulty) && distanceOf(series) === 0;
  const why = !isMatch
    ? 'The first episode, so you meet everybody from the start.'
    : bestFor(level || 1) === 0
      ? 'One of the easier shows to follow, and the first episode, so you meet everybody from the start.'
      : 'This show fits your level, and the first episode is where you meet everybody.';
  return { series, episode: series.episodes[0], why };
}
