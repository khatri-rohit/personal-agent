/**
 * Builds the installable package from this app's build: `dist/package` (a
 * fixed list of files, so nothing else can ship) and `dist/<name>-<version>.tgz`.
 */
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { PRODUCT } from '../../../packages/agent-models/src/lib/product.ts';

const appRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const repoRoot = path.resolve(appRoot, '../..');
const build = path.join(appRoot, 'dist');
const distRoot = path.join(repoRoot, 'dist');
const out = path.join(distRoot, 'package');
const app = JSON.parse(
  readFileSync(path.join(appRoot, 'package.json'), 'utf8'),
);

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
for (const name of ['main.js', 'build.json', 'skills', 'ui']) {
  if (!existsSync(path.join(build, name)))
    throw new Error(
      `package: ${path.join(build, name)} is missing (run npm run build:agent)`,
    );
  cpSync(path.join(build, name), path.join(out, name), { recursive: true });
}
cpSync(path.join(repoRoot, 'LICENSE'), path.join(out, 'LICENSE'));
cpSync(path.join(appRoot, 'README.md'), path.join(out, 'README.md'));

writeFileSync(
  path.join(out, 'package.json'),
  `${JSON.stringify(
    {
      name: PRODUCT.packageName,
      version: app.version,
      description: app.description,
      license: 'MIT',
      repository: {
        type: 'git',
        url: 'git+https://github.com/khatri-rohit/personal-agent.git',
      },
      bin: { [PRODUCT.command]: 'main.js' },
      files: [
        'main.js',
        'build.json',
        'skills',
        'ui',
        'THIRD-PARTY-NOTICES.md',
      ],
      engines: app.engines,
    },
    null,
    2,
  )}\n`,
);

// Notices: the packages esbuild put into main.js, then the ones Vite put into the UI.
const { inputs } = JSON.parse(
  readFileSync(path.join(build, 'meta.json'), 'utf8'),
);
const packages = new Map();
for (const input of Object.keys(inputs)) {
  const match = /^(.*node_modules\/((?:@[^/]+\/)?[^/]+))\//.exec(input);
  if (match) packages.set(match[1], match[2]);
}
const notices = [...packages]
  .sort((a, b) => a[1].localeCompare(b[1]))
  .map(([dir, name]) => {
    const full = path.join(repoRoot, dir);
    const { version, license } = JSON.parse(
      readFileSync(path.join(full, 'package.json'), 'utf8'),
    );
    const file = readdirSync(full).find((entry) =>
      /^(licen[cs]e|copying)/i.test(entry),
    );
    return `## ${name} ${version} (${license})\n\n${file ? readFileSync(path.join(full, file), 'utf8').trim() : 'No licence file in the package.'}\n`;
  });
const ui = path.join(out, 'ui', 'licenses.md');
writeFileSync(
  path.join(out, 'THIRD-PARTY-NOTICES.md'),
  `# Third-party notices\n\nServer\n\n${notices.join('\n')}\n\nChat UI\n\n${readFileSync(ui, 'utf8')}`,
);
rmSync(ui);

for (const entry of readdirSync(distRoot))
  if (entry.endsWith('.tgz')) rmSync(path.join(distRoot, entry));
const windows = process.platform === 'win32';
const packed = spawnSync(
  'npm',
  [
    'pack',
    '--silent',
    '--pack-destination',
    windows ? `"${distRoot}"` : distRoot,
  ],
  {
    cwd: out,
    encoding: 'utf8',
    shell: windows,
  },
);
if (packed.status !== 0)
  throw new Error(`package: npm pack failed\n${packed.stderr}`);
console.log(
  `package: ${path.join(distRoot, packed.stdout.trim())} (${packages.size} bundled packages)`,
);
