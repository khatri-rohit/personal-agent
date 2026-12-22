/** Whether `file` matches `pattern`. `*` is any text without a slash, `**` any text. */
export function matches(pattern, file) {
  const braces = /\{([^{}]*)\}/.exec(pattern);
  if (braces) {
    const before = pattern.slice(0, braces.index);
    const after = pattern.slice(braces.index + braces[0].length);
    return braces[1]
      .split(',')
      .some((option) => matches(before + option + after, file));
  }
  const source = pattern
    .split('**')
    .map((part) => part.split('*').map(escape).join('[^/]*'))
    .join('.*');
  return new RegExp(`^${source}$`).test(file);
}

function escape(text) {
  return text.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
}
