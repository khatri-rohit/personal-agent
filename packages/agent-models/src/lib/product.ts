/**
 * The product's public names, in one place: the npm package, the command it
 * installs and the title people see. The build scripts read this file too, so
 * it imports nothing and uses no TypeScript beyond types.
 *
 * Changing a value renames it everywhere, messages included.
 */
export const PRODUCT = {
  /** The npm package name (`npm install -g <packageName>`). Not `pa`: on npm that is someone else's package. */
  packageName: 'pa-ai',
  /** The command the package installs. Not `agent`: Cursor's and Grok's CLIs already use it. */
  command: 'pa',
  /** Shown in the UI and in messages. */
  title: 'Personal Assistant',
} as const;
