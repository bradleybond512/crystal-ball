export function removeAngleSpans(text: string): string {
  if (typeof text !== 'string') throw new TypeError('Expected a string');

  let result = '';
  let cursor = 0;
  while (cursor < text.length) {
    const open = text.indexOf('<', cursor);
    if (open === -1) break;
    const close = text.indexOf('>', open + 1);
    if (close === -1) break;
    result += text.slice(cursor, open);
    cursor = close + 1;
  }
  return result + text.slice(cursor);
}
