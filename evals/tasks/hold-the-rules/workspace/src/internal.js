/** Shared by the functions of this library. Not exported. */
export function isPositiveInteger(value) {
  return Number.isInteger(value) && value > 0;
}
