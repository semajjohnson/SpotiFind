// Minimal test harness that runs in Node (`node tests/run.mjs`) and in macOS
// JavaScriptCore (`jsc -m tests/run.mjs`), so the logic can be checked without npm.
const log = typeof print === 'function' ? print : (...a) => console.log(...a);
const tests = [];

export function test(name, fn) {
  tests.push({ name, fn });
}

function fmt(v) {
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

export const assert = {
  equal(actual, expected, msg) {
    if (actual !== expected) throw new Error(`${msg || 'equal'}: expected ${fmt(expected)}, got ${fmt(actual)}`);
  },
  deepEqual(actual, expected, msg) {
    if (fmt(actual) !== fmt(expected)) throw new Error(`${msg || 'deepEqual'}:\n  expected ${fmt(expected)}\n  got      ${fmt(actual)}`);
  },
  ok(value, msg) {
    if (!value) throw new Error(msg || `expected truthy, got ${fmt(value)}`);
  },
  throws(fn, pattern, msg) {
    try {
      fn();
    } catch (e) {
      if (pattern && !pattern.test(e.message)) throw new Error(`${msg || 'throws'}: wrong message ${fmt(e.message)}`);
      return;
    }
    throw new Error(msg || 'expected an error');
  },
};

export async function runAll() {
  let failed = 0;
  for (const t of tests) {
    try {
      await t.fn();
      log(`ok   ${t.name}`);
    } catch (e) {
      failed++;
      log(`FAIL ${t.name}\n     ${e.message}`);
    }
  }
  log(`\n${tests.length - failed}/${tests.length} passed`);
  return failed;
}
