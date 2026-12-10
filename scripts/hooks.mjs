// Turns on the repository's git hooks (.githooks): `pnpm run hooks`. Off again with `git config --unset core.hooksPath`.
import { execFileSync } from 'node:child_process';

try {
  execFileSync('git', ['config', 'core.hooksPath', '.githooks'], { stdio: 'inherit' });
  console.log('Git hooks on: a push runs `pnpm run check:fast` first.');
} catch {
  console.error('Not a git checkout, or git is not installed: nothing to turn on.');
  process.exitCode = 1;
}
