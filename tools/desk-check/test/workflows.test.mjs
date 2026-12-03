import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';

const shared = new URL('../', import.meta.url);
const root = existsSync(new URL('.github/workflows/desk-check.yml', shared)) ? shared : new URL('../../../', import.meta.url);
const read = (name) => readFileSync(new URL(`.github/workflows/${name}.yml`, root), 'utf8');

test('workflows use explicit read permissions, timeouts and no expressions inside scripts', () => {
  for (const name of ['desk-check', 'main']) {
    const workflow = read(name);
    assert.match(workflow, /^permissions:\n  contents: read$/m);
    assert.match(workflow, /timeout-minutes: \d+/);
    assert.doesNotMatch(workflow, /secrets\.|contents: write|continue-on-error:/);
    for (const block of workflow.matchAll(/^([ ]*)(?:- )?run: (.*)((?:\n\1 +[^\n]+)*)/gm)) {
      assert.ok(!block[0].includes('${{'), block[0]);
    }
  }
});

test('only production main builds the catalogue, and Pages deployment waits for its successful build', () => {
  const main = read('main');
  assert.match(main, /branches: \[main\]/);
  assert.match(main, /github.ref == 'refs\/heads\/main'/);
  assert.match(main, /needs: build/);
  assert.match(main, /fetch-depth: 0\n\s+persist-credentials: false/);
  assert.match(main, /!github.event.repository.private/);
});
