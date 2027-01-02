/** Makes public/data/scenes.json again, after something in the episodes was changed by hand: node scripts/build-scenes.mjs */
import { loadSimplifiedCheck, loadWordCheck, readEpisodes, scenesFile, writeJson } from './lib/files.mjs';
import { buildScenes } from './lib/scenes.mjs';

const scenes = buildScenes(readEpisodes(), loadWordCheck(), loadSimplifiedCheck());
writeJson(scenesFile, scenes);
const count = Object.values(scenes).flat().length;
console.log(`${count} scenes for ${Object.keys(scenes).length} phrases`);
