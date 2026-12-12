/** The key presses what has the focus (a button, a form), so a page can follow. */
export function isPress(key: string): boolean {
  return /(?:^|\+)(?:Enter|NumpadEnter|Space)$/i.test(key);
}
