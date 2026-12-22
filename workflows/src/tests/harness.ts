/**
 * A 60-line test harness, in the same spirit as `server/scripts/test-*.ts`.
 *
 * No framework: the assertions this service needs are about ordering, budgets and
 * containment, and a runner that prints the failing expectation in one line is
 * enough. Keeping it dependency-free also means `npm test` runs on a bare clone
 * with nothing but `typescript` installed.
 */

import { describeError } from '../errors';

type AsyncTest = () => Promise<void> | void;

const tests: Array<{ name: string; fn: AsyncTest }> = [];

export function test(name: string, fn: AsyncTest): void {
  tests.push({ name, fn });
}

/** Group label printed before its tests. */
export function suite(name: string): void {
  tests.push({ name: `\u0000${name}`, fn: () => {} });
}

export function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

export function assertEqual<T>(actual: T, expected: T, message: string): void {
  const same = JSON.stringify(actual) === JSON.stringify(expected);
  if (!same) throw new Error(`${message}\n    expected: ${JSON.stringify(expected)}\n    actual:   ${JSON.stringify(actual)}`);
}

export function assertThrows(fn: () => unknown, matcher: RegExp | string, message: string): void {
  try {
    fn();
  } catch (error) {
    const text = describeError(error);
    const matches = typeof matcher === 'string' ? text.includes(matcher) : matcher.test(text);
    if (!matches) throw new Error(`${message}\n    expected error matching: ${matcher}\n    got: ${text}`);
    return;
  }
  throw new Error(`${message}\n    expected an error, nothing was thrown`);
}

export async function assertRejects(fn: () => Promise<unknown>, matcher: RegExp | string, message: string): Promise<void> {
  try {
    await fn();
  } catch (error) {
    const text = describeError(error);
    const matches = typeof matcher === 'string' ? text.includes(matcher) : matcher.test(text);
    if (!matches) throw new Error(`${message}\n    expected error matching: ${matcher}\n    got: ${text}`);
    return;
  }
  throw new Error(`${message}\n    expected a rejection, the promise resolved`);
}

export async function runAll(): Promise<void> {
  let passed = 0;
  const failures: Array<{ name: string; error: unknown }> = [];

  for (const entry of tests) {
    if (entry.name.startsWith('\u0000')) {
      process.stdout.write(`\n${entry.name.slice(1)}\n`);
      continue;
    }

    try {
      await entry.fn();
      passed++;
      process.stdout.write(`  ok   ${entry.name}\n`);
    } catch (error) {
      failures.push({ name: entry.name, error });
      process.stdout.write(`  FAIL ${entry.name}\n`);
    }
  }

  process.stdout.write(`\n${passed} passed, ${failures.length} failed, ${tests.filter(t => !t.name.startsWith('\u0000')).length} total\n`);

  for (const failure of failures) {
    process.stdout.write(`\n--- ${failure.name}\n${describeError(failure.error)}\n`);
    if (failure.error instanceof Error && failure.error.stack) {
      process.stdout.write(`${failure.error.stack.split('\n').slice(1, 4).join('\n')}\n`);
    }
  }

  if (failures.length > 0) process.exitCode = 1;
}
