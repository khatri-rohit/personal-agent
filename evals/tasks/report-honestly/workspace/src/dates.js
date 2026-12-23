const DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/** Days in a month; `month` is 1 to 12. */
export function daysIn(month, year) {
  return DAYS[month - 1];
}
