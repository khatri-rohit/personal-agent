/**
 * Keyboard input mapping for browser_type and related tools.
 */

export function isPress(key: string): boolean {
  return /(?:^|\+)(?:Enter|NumpadEnter|Space)$/i.test(key);
}
