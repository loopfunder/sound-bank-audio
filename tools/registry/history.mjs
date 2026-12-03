import { execFileSync } from 'node:child_process';

const HANDLE = '[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}';
const handlePattern = new RegExp(`^${HANDLE}(?![\\s\\S])`);
const emailPattern = new RegExp(`^(?:[0-9]+\\+)?(${HANDLE})@users\\.noreply\\.github\\.com(?![\\s\\S])`, 'i');
const trailerPattern = new RegExp(`^Builder: ~(${HANDLE})(?![\\s\\S])`);

export function handleFrom({ email, name }) {
  const handle = typeof email === 'string' ? emailPattern.exec(email)?.[1] : undefined;
  if (handle) return handle.toLowerCase();
  return typeof name === 'string' && handlePattern.test(name) ? name.toLowerCase() : null;
}

export function credit(record, deskId) {
  if (Number.isSafeInteger(deskId) && deskId > 0 &&
      record.email === `${deskId}+loopfunder-desk[bot]@users.noreply.github.com`) {
    for (const line of String(record.message ?? '').split(/\r?\n/)) {
      const author = trailerPattern.exec(line)?.[1];
      if (author) return `~${author.toLowerCase()}`;
    }
  }
  return handleFrom(record);
}

export function parseLog(out) {
  const [email, name, message] = String(out).split('\x1e', 1)[0].replace(/^\n/, '').split('\0');
  return email === '' ? {} : { email, name, message };
}

export function addedCredit(path, root) {
  try {
    const result = execFileSync('git', ['--literal-pathspecs', 'log', '-1', '--topo-order',
      '--diff-filter=A', '--format=%ae%x00%an%x00%B%x1e', '--', path], {
      cwd: root, stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000, maxBuffer: 1 << 20,
    });
    return parseLog(result);
  } catch {
    return {};
  }
}
