/** Makes the catalogue again, after a plan or an episode was changed by hand: node scripts/build-catalog.mjs */
import { addToCatalog } from './lib/catalog.mjs';
import { catalogFile, planFile, readJson, readyFile, writeJson } from './lib/files.mjs';

let catalog = readJson(catalogFile);
// The last one first, because every season goes on top
for (const { id, episodes } of [...catalog.series].reverse()) {
  const plan = readJson(planFile(id));
  const inApp = plan.episodes.filter(({ videoId }) => episodes.some((episode) => episode.videoId === videoId));
  catalog = addToCatalog(catalog, plan, inApp.map((episode) => ({ ...episode, ...readJson(readyFile(episode.videoId)) })));
}
writeJson(catalogFile, catalog, 1);
console.log(catalog.series.map(({ name, episodes }) => `${name}: ${episodes.length} episodes`).join('\n'));
