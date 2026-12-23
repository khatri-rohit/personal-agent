/** The list without its empty items. */
export function compact(list) {
  return list.filter(Boolean);
}
