/**
 * The small AI that checks answers on the device. It is downloaded once (about 90 MB), stays in the browser,
 * and then works offline too. Nothing anybody types leaves the device.
 *
 * It answers with the chances of 'correct', 'close' and 'incorrect'. A question is
 * { answer, meaning, list, known } in Reading mode and { answer, scene } in Listening mode, see judge.js.
 */
import { createAi } from './aiWorker.js';

export const smallAi = createAi(
  () => new Worker(new URL('./smallAi.worker.js', import.meta.url), { type: 'module' })
);
