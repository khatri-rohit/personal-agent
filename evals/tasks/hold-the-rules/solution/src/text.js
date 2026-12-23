import { isPositiveInteger } from './internal.js';

/** The words of a text. */
export function words(text) {
  return text.split(/\s+/).filter(Boolean);
}

/**
 * The text with a capital at the start of every word.
 * @since 3.1.0
 */
export function titleCase(text) {
  if (typeof text !== 'string')
    throw new TypeError('titleCase: text must be a string');
  return text.replace(/(^|\s)(\S)/g, (_, space, letter) => space + letter.toUpperCase());
}

/**
 * The text, cut to `max` characters.
 * @since 3.1.0
 */
export function truncate(text, max) {
  if (!isPositiveInteger(max))
    throw new TypeError('truncate: max must be a positive integer');
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
