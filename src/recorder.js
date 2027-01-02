/** Lets a learner hear themselves. The sound stays in memory, goes nowhere, and is gone after close(). */
const MOST_MS = 20000;

const NOTES = {
  NotAllowedError: 'The microphone is switched off for this page. Say the line out loud anyway, or allow it in your browser and try again.',
  NotFoundError: 'There is no microphone on this device. Saying the line out loud helps all the same.',
};
const NO_LUCK = 'Recording does not work here right now. Saying the line out loud helps all the same.';

/** `onChange` is called with each new state: { status: 'idle' | 'asking' | 'recording' | 'ready' | 'playing', note }. */
export function createRecorder(onChange) {
  let status = 'idle';
  let note = '';
  let stream = null;
  let recorder = null;
  let audio = null;
  let url = '';
  let timer = null;
  let isClosed = false;

  function set(next, nextNote = '') {
    status = next;
    note = nextNote;
    if (!isClosed) onChange();
  }

  function letGo() {
    clearTimeout(timer);
    stream?.getTracks().forEach((track) => track.stop()); // the microphone light goes out
    stream = null;
    recorder = null;
  }

  function stopPlaying() {
    audio?.pause();
    audio = null;
    if (status === 'playing') set('ready');
  }

  function forget() {
    if (url) URL.revokeObjectURL(url);
    url = '';
  }

  async function start() {
    stopPlaying();
    forget();
    set('asking');
    try {
      const granted = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (isClosed || status !== 'asking') {
        granted.getTracks().forEach((track) => track.stop());
        return;
      }
      stream = granted;
      recorder = new MediaRecorder(stream);
      const parts = [];
      recorder.ondataavailable = ({ data }) => parts.push(data);
      recorder.onstop = ({ target }) => {
        letGo();
        if (isClosed) return;
        const sound = new Blob(parts, { type: target.mimeType });
        if (sound.size === 0) {
          set('idle', NO_LUCK);
          return;
        }
        url = URL.createObjectURL(sound);
        set('ready');
      };
      recorder.start();
      timer = setTimeout(stop, MOST_MS);
      set('recording');
    } catch (err) {
      letGo();
      if (!isClosed) set('idle', NOTES[err?.name] || NO_LUCK);
    }
  }

  function stop() {
    if (recorder?.state === 'recording') recorder.stop();
  }

  return {
    get status() {
      return status;
    },
    get note() {
      return note;
    },
    toggleRecording: () => (status === 'recording' ? stop() : status !== 'asking' && start()),
    togglePlaying() {
      if (status === 'playing') {
        stopPlaying();
        return;
      }
      if (status !== 'ready') return;
      const sound = new Audio(url);
      audio = sound;
      sound.onended = stopPlaying;
      set('playing');
      sound.play().catch(() => {
        if (audio !== sound) return; // stopped before it began
        stopPlaying();
        set('ready', NO_LUCK);
      });
    },
    /** Silence, for when something else is about to play. */
    hush() {
      stop();
      stopPlaying();
    },
    close() {
      isClosed = true;
      audio?.pause();
      if (recorder?.state === 'recording') recorder.stop();
      letGo();
      forget();
    },
  };
}
