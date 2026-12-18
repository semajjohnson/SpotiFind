import { runAll } from './harness.mjs';
import './core.test.mjs';
import './worker-lib.test.mjs';

const failed = await runAll();
if (failed) {
  if (typeof process !== 'undefined') process.exitCode = 1;
  else throw new Error(`${failed} test(s) failed`);
}
