import assert from 'node:assert/strict';

function skipRustComment(source, start) {
  const marker = /\/\*|\*\//g;
  marker.lastIndex = start;
  let depth = 1;
  while (depth) {
    const next = marker.exec(source);
    assert.ok(next, 'Unclosed Rust block comment');
    depth += next[0] === '/*' ? 1 : -1;
  }
  return marker.lastIndex;
}

function rustDeclarations(source) {
  // Ignore commented examples and string contents, preserving literal slot names.
  const token = /\/\/[^\n]*|\/\*|\b(?:br|cr|r)(#{0,255})"|'(?:\\.|[^'\\\n])'|"/gu;
  const quoted = /"(?:[^"\\]|\\[\s\S])*"/y;
  let result = '';
  let offset = 0;
  let match = token.exec(source);
  while (match) {
    result += source.slice(offset, match.index);
    const text = match[0];
    let replacement = '?';
    if (text.startsWith('/')) {
      if (text === '/*') token.lastIndex = skipRustComment(source, token.lastIndex);
      replacement = ' ';
    } else if (match[1] !== undefined) {
      const end = '"' + match[1];
      const index = source.indexOf(end, token.lastIndex);
      assert.ok(index !== -1, 'Unclosed Rust raw string');
      token.lastIndex = index + end.length;
    } else if (text === '"') {
      quoted.lastIndex = match.index;
      const literal = quoted.exec(source);
      assert.ok(literal, 'Unclosed Rust string');
      if (/^"[A-Z0-9_]+"$/.test(literal[0])) replacement = literal[0];
      token.lastIndex = quoted.lastIndex;
    }
    result += replacement;
    offset = token.lastIndex;
    match = token.exec(source);
  }
  return result + source.slice(offset);
}

export function rustKeySlots(rustSource) {
  const source = rustDeclarations(rustSource);
  const declarations = [...source.matchAll(/\bconst\s+SUPPORTED_SECRET_KEYS\b/g)];
  assert.equal(declarations.length, 1, 'Expected exactly one supported secret slots declaration');
  const match = /^const\s+SUPPORTED_SECRET_KEYS\s*:\s*\[&str;\s*(\d+)\]\s*=\s*\[([^\]]*)\]\s*;/.exec(source.slice(declarations[0].index));
  assert.ok(match, 'Invalid supported secret slots declaration');
  const entries = match[2].split(',').map(value => value.trim());
  if (entries.at(-1) === '') entries.pop();
  assert.ok(entries.length, 'Supported secret slots must not be empty');
  assert.ok(entries.every(value => /^"[A-Z0-9_]+"$/.test(value)), 'Secret slot declarations must be static identifiers');
  assert.equal(new Set(entries).size, entries.length, 'Secret slot names must be unique');
  assert.equal(entries.length, Number(match[1]), 'Declared secret slot count does not match entries');
  return entries.map(value => value.slice(1, -1));
}
