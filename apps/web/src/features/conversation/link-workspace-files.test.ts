/** Which links in a reply become downloads of the thread's files. */
import { describe, expect, it } from 'vitest';

import { linkWorkspaceFiles } from './normalize-assistant-markdown';

const link = (markdown: string) =>
  linkWorkspaceFiles(markdown, (file) => `/file?path=${encodeURIComponent(file)}`);

describe('links the agent writes', () => {
  it('download files of the folder', () => {
    expect(link('- [tea.docx](tea.docx) and [b](<out/my file.pdf>)')).toBe(
      '- [tea.docx](/file?path=tea.docx) and [b](/file?path=out%2Fmy%20file.pdf)',
    );
    expect(link('[a](out/my%20file.pdf)')).toBe('[a](/file?path=out%2Fmy%20file.pdf)');
    expect(link('[x](C:/work/a.csv) [y](src/a.ts:12) [z](src/a.ts#L3)')).toBe(
      '[x](/file?path=C%3A%2Fwork%2Fa.csv) [y](/file?path=src%2Fa.ts) [z](/file?path=src%2Fa.ts)',
    );
    expect(link('[r](report (1).pdf) [r](report(1).pdf)')).toBe(
      '[r](report (1).pdf) [r](/file?path=report%281%29.pdf)',
    );
  });

  it('leave web addresses, anchors, other protocols and code alone', () => {
    const same =
      '[a](https://x.dev/a) [b](#part) [c](mailto:a@b.c) [d](javascript:alert) [e](//x.dev) `[f](f.md)`\n```md\n[g](g.md)\n```';
    expect(link(same)).toBe(same);
  });
});
