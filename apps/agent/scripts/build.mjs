/**
 * Builds the app into `dist/`: the bundle, the skills, the chat UI
 * (`apps/web/dist`, built first) and the stamp. Never cached: it takes about
 * a second, and the stamp must name the checkout it ran in.
 */
import { cpSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { build } from 'esbuild';

import {
  appRoot,
  bundleOptions,
  copySkills,
  dist,
  writeStamp,
} from './bundle.mjs';

const ui = path.resolve(appRoot, '../web/dist');
if (!existsSync(path.join(ui, 'index.html'))) {
  console.error(`build: no chat UI at ${ui} (run npm run build:agent)`);
  process.exit(1);
}

rmSync(dist, { recursive: true, force: true });
const { metafile } = await build(bundleOptions);
// The packaging step reads it for the third-party notices.
writeFileSync(path.join(dist, 'meta.json'), JSON.stringify(metafile));
copySkills();
cpSync(ui, path.join(dist, 'ui'), { recursive: true });
writeStamp();
