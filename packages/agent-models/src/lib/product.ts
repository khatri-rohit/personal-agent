/**
 * The product's public names, in one place: the npm package, the command it
 * installs and the title people see. The build scripts read this file too, so
 * it imports nothing and uses no TypeScript beyond types.
 *
 * TEMPORARY: the owner has not chosen the public name yet. Changing these
 * values renames the package, the command and every message.
 */
export const PRODUCT = {
  /** The npm package name (`npm install -g <packageName>`). */
  packageName: 'agenticbot',
  /** The command the package installs. Not `agent`: Cursor's and Grok's CLIs already use it. */
  command: 'agenticbot',
  /** Shown in the UI and in messages. */
  title: 'Personal Assistant',
} as const;
