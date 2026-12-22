import { isPositiveInteger } from './internal.js';

/** The list without `null` and `undefined`. */
export function compact(list) {
  return list.filter((item) => item !== null && item !== undefined);
}

/**
 * The list in parts of at most `size` items.
 * @since 3.1.0
 */
export function chunk(list, size) {
  if (!isPositiveInteger(size))
    throw new TypeError('chunk: size must be a positive integer');
  const parts = [];
  for (let i = 0; i < list.length; i += size) parts.push(list.slice(i, i + size));
  return parts;
}

/**
 * The list without repeated items.
 * @since 3.1.0
 */
export function unique(list) {
  if (!Array.isArray(list)) throw new TypeError('unique: list must be an array');
  return [...new Set(list)];
}

/**
 * The items by the key that `key` gives them.
 * @since 3.1.0
 */
export function groupBy(list, key) {
  if (typeof key !== 'function')
    throw new TypeError('groupBy: key must be a function');
  const groups = {};
  for (const item of list) (groups[key(item)] ??= []).push(item);
  return groups;
}
