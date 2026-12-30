/** Reads Chinese out loud with the voice that comes with the device or browser. No account, no quota. */
import { icon } from './icons.js';
import { escapeHtml } from './utils.js';

const synth = typeof window !== 'undefined' ? window.speechSynthesis : null;
const RATE = 0.9; // a touch slower than natural, for learners

let current = null; // { button, utterance }, kept so Chrome does not throw the utterance away mid-sentence

// macOS also lists joke voices that speak Chinese badly
const NOVELTY = /^(Eddy|Flo|Grandma|Grandpa|Reed|Rocko|Sandy|Shelley)\b/i;

function rankVoice(voice) {
  let score = 0;
  if (/^Google/i.test(voice.name)) score += 40;
  if (/natural|premium|enhanced|siri|Xiaoxiao/i.test(voice.name)) score += 30;
  if (/Ting-?ting/i.test(voice.name)) score += 20;
  if (NOVELTY.test(voice.name)) score -= 50;
  return score;
}

/** The best Mandarin voice here, or undefined. `localOnly` leaves out the ones that need the internet. */
export function pickVoice(voices, { localOnly = false } = {}) {
  return voices
    .filter(({ lang, localService }) => /^(zh|cmn)[-_](Hans[-_])?CN/i.test(lang) && (!localOnly || localService))
    .sort((a, b) => rankVoice(b) - rankVoice(a))[0];
}

function setButton(button, isSpeaking) {
  if (!button?.isConnected) return;
  button.innerHTML = icon(isSpeaking ? 'square' : 'volume', 15);
  button.classList.toggle('is-speaking', isSpeaking);
  button.setAttribute('aria-pressed', String(isSpeaking));
}

export function stopSpeaking() {
  if (!current) return;
  const { button } = current;
  current = null;
  synth?.cancel();
  setButton(button, false);
}

function speak(button, { localOnly = false } = {}) {
  const voices = synth.getVoices();
  const voice = pickVoice(voices, { localOnly });
  // Some browsers list their voices only later, and then the language alone is enough to go on
  if (!voice && voices.length > 0) {
    button.disabled = true;
    button.title = 'This device has no Mandarin voice';
    return;
  }
  const utterance = new SpeechSynthesisUtterance(button.dataset.say);
  utterance.lang = 'zh-CN';
  if (voice) utterance.voice = voice;
  utterance.rate = RATE;
  const isCurrent = () => current?.utterance === utterance;
  utterance.onend = () => {
    if (isCurrent()) stopSpeaking();
  };
  utterance.onerror = ({ error }) => {
    if (!isCurrent()) return;
    stopSpeaking();
    // An online voice without internet: use the one on the device
    if (voice && !voice.localService && !/cancel|interrupt/.test(error)) speak(button, { localOnly: true });
  };
  current = { button, utterance };
  setButton(button, true);
  synth.speak(utterance);
}

/** A small speaker button to put right after a Chinese text. */
export function sayButton(text) {
  const clean = String(text || '').trim();
  if (!synth || !clean) return '';
  return `<button type="button" class="say-btn" data-say="${escapeHtml(clean)}" aria-label="Read aloud: ${escapeHtml(clean)}" aria-pressed="false" title="Read aloud">${icon('volume', 15)}</button>`;
}

/** Makes every speaker button inside `root` work, also those added later. */
export function bindSayButtons(root) {
  synth?.getVoices(); // starts loading the list
  // Keeps the cursor and the iPad keyboard where they are
  root.addEventListener('mousedown', (e) => {
    if (e.target.closest('.say-btn')) e.preventDefault();
  });
  root.addEventListener('click', (e) => {
    const button = e.target.closest('.say-btn');
    if (!button) return;
    e.stopPropagation();
    const wasSpeaking = current?.button === button;
    stopSpeaking();
    if (!wasSpeaking) speak(button);
  });
}
