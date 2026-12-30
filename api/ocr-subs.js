import { cardsFromReading } from '../src/captionClock.js';
import {
  cardsFromSeconds,
  closeUp,
  normalizeChunkLines,
  parseTimestampValue,
  repairAndParseJson,
} from '../src/ocrLines.js';
import { callGeminiGenerate, getReadingModels, isReadingOff } from './_gemini.js';
import { fetchVideoInfo } from './_youtube.js';

const VIDEO_ID_RE = /^[a-zA-Z0-9_-]{11}$/;
const HANZI_RE = /[\u3400-\u4DBF\u4E00-\u9FFF]/;

function parseRequest(req) {
  if (req.method === 'GET') return Object.fromEntries(new URL(req.url, 'http://localhost').searchParams);
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string' && req.body.trim()) {
    return JSON.parse(req.body);
  }
  return {};
}

const stamp = (sec) => {
  const tenths = Math.round(sec * 10);
  const minutes = Math.floor(tenths / 600);
  return `${String(minutes).padStart(2, '0')}:${((tenths - minutes * 600) / 10).toFixed(1).padStart(4, '0')}`;
};

// Where the Chinese comes from: nearly always the picture, and only without any subtitles the sound
const READING = {
  intro:
    'This clip is from a Chinese drama. Its dialogue has Chinese subtitles burned into the picture: one short row of text near the bottom of the frame.',
  task: 'copy the Chinese subtitle that is visible in the picture during that time',
  rules: [
    '- Copy the characters exactly as they look in the picture. If they are traditional characters, write them in simplified. Never write down what you hear.',
    '- Add no punctuation. Keep a space where the subtitle itself has a gap.',
    '- Ignore signs, letters, name captions, credits, watermarks, logos and other languages.',
  ],
};
const LISTENING = {
  intro: 'This clip is from a Chinese drama. It has no Chinese subtitles, so listen to the dialogue.',
  task: 'write down the Chinese that is spoken during that time',
  rules: [
    '- Write exactly what is said, in simplified characters. Put a space where the speaker pauses, and add no punctuation.',
    '- Ignore songs and background chatter.',
  ],
};

const STRING = { type: 'STRING' };
const listOf = (properties) => ({
  type: 'ARRAY',
  items: {
    type: 'OBJECT',
    properties,
    required: Object.keys(properties),
    propertyOrdering: Object.keys(properties),
  },
});

const answerWith = (name, properties) => ({
  type: 'OBJECT',
  properties: { [name]: listOf(properties) },
  required: [name],
});

/**
 * Which subtitles are printed in the picture at a few moments? Each moment is a snippet of one
 * second, too short to write a line down by ear. Given a whole scene without Chinese subtitles,
 * Gemini types out what it hears and swears it was on screen.
 */
function buildLookRequest(moments) {
  return {
    label: 'Picture',
    clips: moments.map((at) => ({ from: at, to: at + 1, fps: 1 })),
    schema: answerWith('answers', { n: { type: 'INTEGER' }, t: STRING }),
    prompt: [
      `These are ${moments.length} pictures from one TV drama. Look at them like photos and ignore any sound.`,
      'For each picture, copy the subtitle that is printed near the bottom of the picture into "t", exactly as it is printed and in the language it is printed in. If there are two rows in two languages, copy both with " / " between them.',
      'Do not translate, and do not add anything that is not printed there. Leave out logos and signs. Many pictures have no subtitle at all: write an empty string for those.',
      'Answer with one entry for every picture, in order.',
    ],
  };
}

// Of a longer clip Gemini only says roughly where the change was, often right in the middle
const LOOK_SECONDS = 1;
const PICTURES = Array.from({ length: 8 }, (_, i) => `p${i + 1}`);

/**
 * One look a second leaves half a second of doubt about when a subtitle appears. This goes through
 * single seconds picture by picture. It only has to tell subtitles apart that were read before, so
 * small pictures will do.
 */
function buildCloseLookRequest(moments) {
  return {
    label: 'Clip',
    clips: moments.map((at) => ({ from: at, to: at + LOOK_SECONDS, fps: PICTURES.length / LOOK_SECONDS })),
    resolution: 'MEDIA_RESOLUTION_LOW',
    schema: answerWith('answers', {
      n: { type: 'INTEGER' },
      ...Object.fromEntries(PICTURES.map((name) => [name, STRING])),
    }),
    prompt: [
      `These are ${moments.length} very short clips from one Chinese drama. Each clip has ${PICTURES.length} pictures and lasts one second. Look at every picture like a photo and ignore any sound.`,
      'The drama has Chinese subtitles burned into the picture: one short row of text near the bottom of the frame. In many clips the subtitle changes, appears or disappears between two pictures.',
      `Write one entry for every clip, in order. "n" is the number of the clip. "p1" to "p${PICTURES.length}" are the subtitles printed in its ${PICTURES.length} pictures, in order: copy the characters exactly, or write an empty string when a picture has no subtitle.`,
      '',
      'Rules:',
      ...READING.rules,
    ],
  };
}

/**
 * The video's own captions say when every subtitle is up, so Gemini only has to fill in the Chinese.
 * Making it copy each row's time and translation first keeps every answer on its own row: with
 * bare numbers, one skipped shout would shift every subtitle after it.
 */
function buildCueRequest(cues, { intro, task, rules }) {
  const hasHints = cues.some(([, , hint]) => hint);
  const rows = cues.map(
    ([start, end, hint], i) => `${i + 1} | ${stamp(start)} - ${stamp(end)}${hasHints ? ` | ${hint}` : ''}`
  );
  return {
    clips: [
      {
        from: Math.max(0, Math.floor(cues[0][0] - 0.5)),
        to: Math.ceil(cues[cues.length - 1][1] + 0.5),
        fps: framesPerSecond(cues),
      },
    ],
    schema: answerWith('answers', {
      n: { type: 'INTEGER' },
      s: STRING,
      ...(hasHints ? { en: STRING } : {}),
      t: STRING,
    }),
    prompt: [
      intro,
      '',
      `Below is a numbered list of the moments with dialogue: number | start - end${hasHints ? ' | translation of what is said' : ''}. Times are positions in the full video.`,
      `For every number, ${task}.`,
      '',
      'Rules:',
      ...rules,
      '- Each number gets only the Chinese from its own time, even when the sentence carries on in the next number.',
      '- If one subtitle disappears and a different one replaces it during one number, write both with " / " between them. That is rare: a gap inside a single subtitle is just a space.',
      ...(hasHints
        ? [
            '- The translation is only there to help you find the right Chinese. Never translate it back.',
            '- A translation in brackets, like (Office), usually describes a sign, a letter or a caption in the scene. Return an empty string for it, unless there is dialogue at that time too.',
          ]
        : []),
      '- If there is no Chinese dialogue during that time, return an empty string for that number.',
      `- Answer with one entry for every number, in order, none skipped and none added. In each entry first copy that number's own start time into "s"${hasHints ? ' and translation into "en"' : ''}, then write the Chinese that belongs to it into "t".`,
      '',
      ...rows,
    ],
  };
}

const clock = (sec) => stamp(Math.floor(sec)).slice(0, 5);

/**
 * Nothing else says when subtitles appear, so Gemini reports what is up in every single second.
 * Asked for start and end times instead, it glues neighbouring subtitles together and drifts.
 */
function buildSecondsRequest(from, to) {
  return {
    clips: [{ from, to, fps: 1 }],
    schema: answerWith('answers', { at: STRING, t: STRING }),
    prompt: [
      READING.intro,
      `The clip runs from ${clock(from)} to ${clock(to)} and has one frame for every second.`,
      '',
      'Go through the clip frame by frame and write one entry for every frame, none skipped:',
      '"at" is the time of the frame, as MM:SS. "t" is the Chinese subtitle visible in that frame, or an empty string if there is none.',
      '',
      'Rules:',
      ...READING.rules,
      '- A subtitle usually stays up for one to three seconds and then changes, so look at each frame on its own.',
      '',
      `Start with {"at":"${clock(from)}"} and end with {"at":"${clock(to - 1)}"}.`,
    ],
  };
}

/** No captions and nothing printed: write the dialogue down by ear, with times as good as they get. */
function buildDictationRequest(from, to) {
  return {
    clips: [{ from, to, fps: 1 }],
    schema: answerWith('answers', { s: STRING, e: STRING, t: STRING }),
    prompt: [
      LISTENING.intro,
      `The clip runs from ${clock(from)} to ${clock(to)}.`,
      '',
      'List everything that is said in order, in short phrases of up to 16 characters. A long sentence becomes several entries.',
      '"s" is when the phrase starts and "e" is when it ends, as MM:SS.d. "t" is the phrase.',
      '',
      'Rules:',
      ...LISTENING.rules,
    ],
  };
}

/**
 * One frame a second is plenty for normal talk and costs half as much. Two are only needed for
 * rapid exchanges, where whole subtitles would come and go between frames.
 */
function framesPerSecond(cues) {
  const likelyMissed = cues.reduce((sum, [start, end]) => sum + Math.max(0, 1 - (end - start)), 0);
  return likelyMissed > 3 ? 2 : 1;
}

/** Tidy the caption cues the app sends, and keep the request a sensible size. */
function cleanCues(cues) {
  const clean = (Array.isArray(cues) ? cues : [])
    .slice(0, 60)
    .map((cue) => [
      Number(cue?.[0]),
      Number(cue?.[1]),
      String(cue?.[2] ?? '').replace(/[\s|]+/g, ' ').trim().slice(0, 160),
    ])
    .filter(([start, end]) => start >= 0 && end > start);
  return clean.every((cue, i) => i === 0 || cue[0] >= clean[i - 1][0]) ? clean : [];
}

function extractAnswers(rawText) {
  const parsed = repairAndParseJson(rawText);
  return [parsed, parsed?.answers, parsed?.lines].find(Array.isArray) || [];
}

/** Up to 10 moments, which is also the most clips Gemini takes at once. */
function cleanMoments(moments, step) {
  return (Array.isArray(moments) ? moments : String(moments || '').split(','))
    .map((at) => Math.floor(parseFloat(at) / step) * step)
    .filter((at) => at >= 0)
    .slice(0, 10);
}

const lettersOf = (text) => String(text || '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** Put each answer on its own cue, trusting the copied time and translation over the running number. */
function readingFor(cues, answers) {
  const texts = cues.map(() => '');
  // Very rarely a stray token in another language lands between the characters
  const read = closeUp(answers.map(({ t }) => t)).map((t) => t.replace(/\s*(?<![A-Za-z])[a-z]{2,}(?![A-Za-z])\s*/g, ' ').trim());
  let answered = 0;
  for (const [k, { n, s, en }] of answers.entries()) {
    const time = parseTimestampValue(s);
    const hint = lettersOf(en);
    const score = (i) => {
      const cue = cues[i];
      if (!cue) return -Infinity;
      return (
        (Math.abs(cue[0] - time) < 0.11 ? 2 : 0) +
        (hint && lettersOf(cue[2]) === hint ? 2 : 0) +
        (i === n - 1 ? 1 : 0)
      );
    };
    const at = cues.reduce((best, _, i) => (score(i) > score(best) ? i : best), n - 1);
    if (!cues[at] || score(at) < 1) continue;
    answered += 1;
    if (HANZI_RE.test(read[k])) texts[at] = read[k];
  }
  return { texts, answered };
}

/**
 * Only for the owner: on the live site this is off, or anybody could use up Gemini's free limit.
 *
 * { videoId, mode: 'look', moments }                             what is printed on screen at a few moments
 * { videoId, mode: 'time', moments }                             the same picture by picture, for one second each
 * { videoId, mode: 'read' | 'listen', startSeconds, endSeconds } a part of the video, second by second
 * { videoId, mode: 'read' | 'listen', cues }                     the same with exact times, see buildCueRequest
 * By POST, or by GET for all but the last. A part always reads the same, so GET answers are kept for
 * everyone and the next device gets the episode for free.
 */
export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed. Use GET or POST.' });
  }

  if (isReadingOff()) {
    return res.status(403).json({ error: 'New episodes are not read on this site.', code: 'READING_OFF' });
  }

  let body;
  try {
    body = parseRequest(req);
  } catch {
    return res.status(400).json({ error: 'Invalid JSON request body.' });
  }

  const videoId = String(body.videoId || '').trim();
  if (!VIDEO_ID_RE.test(videoId)) {
    return res.status(400).json({ error: 'Invalid YouTube video ID.', code: 'INVALID_VIDEO_ID' });
  }

  if (body.mode === 'meta') {
    const { durationSeconds, title } = await fetchVideoInfo(videoId);
    return res.status(200).json({ videoId, durationSeconds, title });
  }

  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    return res.status(503).json({
      error:
        'GEMINI_API_KEY is not configured on the server. Add GEMINI_API_KEY in Vercel Environment Variables to read burned-in subtitles automatically.',
      code: 'NO_API_KEY',
    });
  }

  const isCloseLook = body.mode === 'time';
  const moments = isCloseLook || body.mode === 'look' ? cleanMoments(body.moments, isCloseLook ? 0.5 : 1) : [];
  const cues = cleanCues(body.cues);
  const startSeconds = Math.max(0, Math.floor(Number(body.startSeconds) || 0));
  // Without a mode it is an app that was opened before the last update, and that wants three minutes
  const longest = body.mode ? 120 : 180;
  const endSeconds = Math.min(startSeconds + longest, Number(body.endSeconds) || startSeconds + 90);
  const isListening = body.mode === 'listen';
  const { clips, label, resolution, schema, prompt } =
    moments.length > 0
      ? isCloseLook
        ? buildCloseLookRequest(moments)
        : buildLookRequest(moments)
      : cues.length > 0
        ? buildCueRequest(cues, isListening ? LISTENING : READING)
        : isListening
          ? buildDictationRequest(startSeconds, endSeconds)
          : buildSecondsRequest(startSeconds, endSeconds);
  const isLookingAtNothing = ['look', 'time'].includes(body.mode) && moments.length === 0;
  if (isLookingAtNothing || clips.some(({ from, to }) => to <= from || to - from > 180)) {
    return res.status(400).json({ error: 'That part of the video is too long or empty.', code: 'BAD_RANGE' });
  }

  // Reading and looking closely each start with the other model, so they do not use up one limit together
  const models = getReadingModels();
  if (isCloseLook) models.reverse();
  try {
    const { rawText, model } = await callGeminiGenerate({
      apiKey,
      contents: [
        {
          parts: [
            ...clips.flatMap(({ from, to, fps }, i) => [
              ...(label && clips.length > 1 ? [{ text: `${label} ${i + 1}:` }] : []),
              {
                fileData: {
                  fileUri: `https://www.youtube.com/watch?v=${videoId}`,
                  mimeType: 'video/mp4',
                },
                videoMetadata: {
                  startOffset: `${from}s`,
                  endOffset: `${to}s`,
                  fps,
                },
              },
            ]),
            { text: prompt.join('\n') },
          ],
        },
      ],
      generationConfig: {
        maxOutputTokens: 8192,
        // Four times the detail per frame. Google advises it for reading text, and without it names get misread
        mediaResolution: resolution || 'MEDIA_RESOLUTION_HIGH',
        responseMimeType: 'application/json',
        responseSchema: schema,
      },
      disableThinking: true,
      models,
      busyRetries: 5,
      // A close look takes two to five seconds, unless the model hangs
      perAttemptTimeoutMs: isCloseLook ? 8000 : 28000,
      maxTotalMs: 48000,
    });

    const answers = extractAnswers(rawText);
    const answer = (result) => {
      if (req.method === 'GET') res.setHeader('Cache-Control', 'public, s-maxage=2592000');
      return res.status(200).json({ videoId, model, ...result });
    };
    if (moments.length > 0) {
      const entries = moments.map((_, i) => answers.find(({ n }) => n === i + 1));
      if (isCloseLook) {
        if (entries.filter(Boolean).length < moments.length * 0.8) throw new Error('Gemini skipped some of these clips');
        return answer({ texts: entries.map((entry) => entry && closeUp(PICTURES.map((name) => entry[name]))) });
      }
      return answer({ texts: entries.map((entry) => String(entry?.t || '').trim()) });
    }

    if (cues.length > 0) {
      const { texts, answered } = readingFor(cues, answers);
      // Better to ask again than to leave a silent hole in the episode
      if (answered < cues.length * 0.8) throw new Error('Gemini skipped some of these subtitles');
      return answer({ lines: cardsFromReading(cues, texts) });
    }

    if (!isListening && answers.length < (endSeconds - startSeconds) * 0.6) {
      throw new Error('Gemini skipped part of this scene');
    }
    const lines = normalizeChunkLines(isListening ? answers : cardsFromSeconds(answers), startSeconds, endSeconds);
    if (lines.length === 0 && answers.some((l) => HANZI_RE.test(l?.t))) {
      throw new Error('Gemini answered with times outside this part of the video');
    }
    return answer({ lines });
  } catch (err) {
    const status =
      err?.httpStatus === 429
        ? 429
        : err?.httpStatus === 400 || err?.httpStatus === 401 || err?.httpStatus === 403
          ? err.httpStatus
          : 502;
    const detail = String(err?.message || String(err)).trim();
    return res.status(status).json({
      error:
        status === 429
          ? `Gemini rate limit: ${detail}`
          : detail || 'Gemini subtitle extraction failed.',
      code: status !== 429 ? 'OCR_FAILED' : err.dailyQuota ? 'DAILY_QUOTA' : 'RATE_LIMITED',
      retryAfterSeconds: err?.retryAfterSeconds || 0,
      detail,
    });
  }
}
