// A small strict JSON parser for untrusted submissions. Compared with
// JSON.parse it also rejects: nesting deeper than maxDepth, duplicate keys
// (different parsers disagree on which one wins), the keys __proto__,
// constructor and prototype, numbers that overflow to Infinity, and input
// longer than maxBytes. Errors are one line and never echo the input.
export class StrictJsonError extends Error {}

export function parseStrictJson(text, { maxDepth = 8, maxLength = 1 << 20, integersOnly = false, exactIntegers = false } = {}) {
  if (typeof text !== 'string') throw new StrictJsonError('input is not text');
  if (text.length > maxLength) throw new StrictJsonError(`input is longer than ${maxLength} characters`);
  let i = 0;
  const numberToken = /-?(0|[1-9][0-9]*)(?:\.([0-9]+))?(?:[eE]([+-]?[0-9]+))?/y;
  const fail = (msg) => {
    throw new StrictJsonError(`${msg} at character ${i}`);
  };
  const ws = () => {
    while (i < text.length && (text[i] === ' ' || text[i] === '\n' || text[i] === '\r' || text[i] === '\t')) i++;
  };
  const value = (depth) => {
    ws();
    const c = text[i];
    if (c === '{') return object(depth + 1);
    if (c === '[') return array(depth + 1);
    if (c === '"') return string();
    if (c === '-' || (c >= '0' && c <= '9')) return number();
    if (text.startsWith('true', i)) return (i += 4), true;
    if (text.startsWith('false', i)) return (i += 5), false;
    if (text.startsWith('null', i)) return (i += 4), null;
    return fail('unexpected token');
  };
  const object = (depth) => {
    if (depth > maxDepth) fail(`nesting deeper than ${maxDepth}`);
    i++;
    const out = Object.create(null);
    const seen = new Set();
    ws();
    if (text[i] === '}') return i++, toPlain(out);
    for (;;) {
      ws();
      if (text[i] !== '"') fail('expected a key');
      const key = string();
      if (seen.has(key)) fail('duplicate object key');
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') fail('forbidden key');
      seen.add(key);
      ws();
      if (text[i] !== ':') fail('expected :');
      i++;
      out[key] = value(depth);
      ws();
      if (text[i] === ',') {
        i++;
        continue;
      }
      if (text[i] === '}') return i++, toPlain(out);
      fail('expected , or }');
    }
  };
  const array = (depth) => {
    if (depth > maxDepth) fail(`nesting deeper than ${maxDepth}`);
    i++;
    const out = [];
    ws();
    if (text[i] === ']') return i++, out;
    for (;;) {
      out.push(value(depth));
      ws();
      if (text[i] === ',') {
        i++;
        continue;
      }
      if (text[i] === ']') return i++, out;
      fail('expected , or ]');
    }
  };
  const string = () => {
    const start = i;
    i++;
    for (;;) {
      if (i >= text.length) fail('unterminated string');
      const c = text.charCodeAt(i);
      if (c === 0x22) break;
      if (c < 0x20) fail('control character in string');
      if (c === 0x5c) {
        const e = text[i + 1];
        if (e === 'u') {
          if (!/^[0-9a-fA-F]{4}$/.test(text.slice(i + 2, i + 6))) fail('bad \\u escape');
          i += 6;
        } else if ('"\\/bfnrt'.includes(e) && e !== undefined) {
          i += 2;
        } else {
          fail('bad escape');
        }
        continue;
      }
      i++;
    }
    i++;
    return JSON.parse(text.slice(start, i));
  };
  const number = () => {
    numberToken.lastIndex = i;
    const m = numberToken.exec(text);
    if (!m) fail('bad number');
    if (integersOnly && (!/^(?:0|[1-9][0-9]*)$/.test(m[0]) || !Number.isSafeInteger(Number(m[0])))) {
      fail('use a nonnegative decimal integer without a sign, fraction or exponent');
    }
    i += m[0].length;
    const n = Number(m[0]);
    if (!Number.isFinite(n)) fail('number out of range');
    if (exactIntegers) {
      const [, whole, fraction = '', exponent = '0'] = m;
      const digits = whole + fraction;
      let significantLength = digits.length;
      while (significantLength && digits[significantLength - 1] === '0') significantLength--;
      if (!Number.isSafeInteger(n) || (significantLength && significantLength - whole.length > Number(exponent))) {
        fail('number must be an exact safe integer');
      }
    }
    return n;
  };
  const result = value(0);
  ws();
  if (i !== text.length) fail('trailing characters');
  return result;
}

function toPlain(nullProto) {
  const out = {};
  for (const k of Object.keys(nullProto)) out[k] = nullProto[k];
  return out;
}
