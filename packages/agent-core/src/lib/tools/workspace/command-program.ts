/** What one command of a line runs, and which of its words can be paths. */
import type { CommandSegment, Redirect } from './command-tokenizer';

/** Words in front of a program: `do kill 42`, `… | xargs kill -9`, `CI=1 npm test`. */
const IN_FRONT =
  /^(do|then|else|if|while|!|time|nohup|exec|env|xargs|timeout|[A-Za-z_]\w*=.*)$/i;

export type Program = {
  /** Lower case, without its folder or `.exe`. */
  name: string;
  args: string[];
};

export function programOf({ tokens }: CommandSegment): Program {
  let i = 0;
  while (IN_FRONT.test(tokens[i] ?? '')) {
    i++;
    while (/^(-.*|\d+[smh]?)$/.test(tokens[i] ?? '')) i++;
  }
  const name = (tokens[i] ?? '').split(/[\\/]/).at(-1) ?? '';
  return {
    name: name.toLowerCase().replace(/\.(exe|cmd)$/, ''),
    args: tokens.slice(i + 1),
  };
}

const PRINTS = /^(echo|printf)$/;
const SEARCHES = /^([ef]?grep|rg|findstr|sed|g?awk|jq)$/;
const PATTERN_OPTION = /^(-e|--regexp|--expression)$/;

/** The arguments that can name a path: not printed text, and not a search pattern. */
export function pathWords({ name, args }: Program): string[] {
  if (PRINTS.test(name)) return [];
  if (!SEARCHES.test(name)) return args;
  const option = args.findIndex((word) => PATTERN_OPTION.test(word));
  const pattern =
    option < 0 ? args.findIndex((word) => !word.startsWith('-')) : option + 1;
  return args.filter((_, i) => i !== pattern);
}

/** A target with no file behind it: another stream, or the null device. */
export function isSink(target: string): boolean {
  return /^(&(\d|-)|\/dev\/(null|std(in|out|err)|tty)|nul|\$null)$/i.test(target);
}

/** `cat a.txt` and `tail -5 < a.txt`; not `npm test | tail -5`, which reads no file. */
export function readsAFile({ name, args }: Program, redirects: readonly Redirect[]): boolean {
  if (!/^(cat|head|tail|less|more)$/.test(name)) return false;
  return (
    redirects.some(({ op, target }) => op === '<' && !isSink(target)) ||
    args.some((word) => !/^(-.*|\+?\d+[a-z]*)$/i.test(word) && !isSink(word))
  );
}
