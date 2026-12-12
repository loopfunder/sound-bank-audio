import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';

const html = readFileSync('index.html', 'utf8');
const assets = './src/studio/';

test('the project board, stylesheet, local type and licences ship together', () => {
  assert.ok(html.includes('href="https://loopfunder.com/help-build/sound-bank-audio"'));
  assert.ok(html.includes('href="' + assets + 'theme.css"'));
  const css = readFileSync(assets + 'theme.css', 'utf8');
  assert.doesNotMatch(css, /@import|url\(\s*['"]?https?:/i);
  const notices = readFileSync(assets + 'FONTS.txt', 'utf8');
  for (const file of ['fraunces.woff2', 'outfit.woff2', 'plex-mono-500.woff2']) {
    assert.ok(css.includes('url(./' + file + ')'));
    assert.equal(readFileSync(assets + file).toString('ascii', 0, 4), 'wOF2');
    assert.ok(notices.includes(file));
  }
  for (const family of ['fraunces', 'outfit', 'ibmplexmono']) {
    assert.match(readFileSync(assets + family + '-OFL.txt', 'utf8'), /SIL OPEN FONT LICENSE/i);
  }
  if ((html + css).includes('cover.webp')) {
    assert.equal(readFileSync(assets + 'cover.webp').toString('ascii', 8, 12), 'WEBP');
  }
});
