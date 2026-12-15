import assert from 'node:assert/strict';
import test from 'node:test';
import type { RunResult } from 'pi-helper-core';
import {
  evaluateGateRun,
  isTestGateCommand,
  parseGateSummaries,
  stripAnsi,
  tailText,
} from '../src/container/gate.ts';

function runResult(overrides: Partial<RunResult> = {}): RunResult {
  return {
    code: 0,
    stdout: '',
    stderr: '',
    timedOut: false,
    cancelled: false,
    truncated: false,
    durationMs: 12,
    ...overrides,
  };
}

test('parseGateSummaries parses pytest summaries', () => {
  const markers = parseGateSummaries(
    '========================= 2 passed, 1 failed in 0.12s =========================',
    '',
  );
  assert.equal(markers.length, 1);
  assert.equal(markers[0].framework, 'pytest');
  assert.equal(markers[0].status, 'failed');
  assert.equal(markers[0].passed, 2);
  assert.equal(markers[0].failed, 1);

  const passed = parseGateSummaries('3 passed in 0.05s', '');
  assert.equal(passed[0].status, 'passed');
  assert.equal(passed[0].passed, 3);
});

test('parseGateSummaries parses cargo test summaries', () => {
  const markers = parseGateSummaries(
    'test result: ok. 5 passed; 0 failed; 1 ignored; 0 measured; 0 filtered out; finished in 0.01s',
    '',
  );
  assert.equal(markers.length, 1);
  assert.equal(markers[0].framework, 'cargo_test');
  assert.equal(markers[0].status, 'passed');
  assert.equal(markers[0].passed, 5);
  assert.equal(markers[0].failed, 0);
  assert.equal(markers[0].skipped, 1);
});

test('parseGateSummaries parses go test summaries', () => {
  const passed = parseGateSummaries('ok  \tgithub.com/example/pkg\t0.123s', '');
  assert.equal(passed[0].framework, 'go_test');
  assert.equal(passed[0].status, 'passed');

  const failed = parseGateSummaries('FAIL\tgithub.com/example/pkg [build failed]', '');
  assert.equal(failed[0].framework, 'go_test');
  assert.equal(failed[0].status, 'failed');
});

test('parseGateSummaries parses colcon summaries and counts failed packages', () => {
  const output = [
    'Starting >>> pkg_a',
    'Failed   <<< pkg_a [1.0s, exited with code 1]',
    'Finished <<< pkg_b [0.5s]',
    'Summary: 3 packages finished [2.0s]',
  ].join('\n');
  const markers = parseGateSummaries(output, '');
  assert.equal(markers.length, 1);
  assert.equal(markers[0].framework, 'colcon');
  assert.equal(markers[0].status, 'failed');
  assert.equal(markers[0].total, 3);
  assert.equal(markers[0].failed, 1);
  assert.equal(markers[0].passed, 2);
});

test('parseGateSummaries parses ctest summaries', () => {
  const passed = parseGateSummaries('100% tests passed, 0 tests failed out of 4', '');
  assert.equal(passed[0].framework, 'ctest');
  assert.equal(passed[0].status, 'passed');
  assert.equal(passed[0].total, 4);
  assert.equal(passed[0].passed, 4);
  assert.equal(passed[0].failed, 0);

  const failed = parseGateSummaries('75% tests passed, 1 tests failed out of 4', '');
  assert.equal(failed[0].status, 'failed');
  assert.equal(failed[0].failed, 1);
  assert.equal(failed[0].passed, 3);
});

test('parseGateSummaries strips ANSI codes and returns empty for unparsed output', () => {
  const colored =
    '\u001b[32mtest result: ok. 2 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out\u001b[0m';
  assert.equal(
    stripAnsi(colored),
    'test result: ok. 2 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out',
  );
  assert.equal(parseGateSummaries(colored, '').length, 1);
  assert.deepEqual(parseGateSummaries('just some log line', 'another line'), []);
});

test('evaluateGateRun requires execution and exit code 0 for ok', () => {
  const notExecuted = evaluateGateRun({
    imageRef: 'img',
    argv: ['docker', 'run', 'img', 'true'],
    executed: false,
    run: runResult({ code: 0 }),
  });
  assert.equal(notExecuted.ok, false);

  const passed = evaluateGateRun({
    imageRef: 'img',
    argv: ['docker', 'run', 'img', 'true'],
    executed: true,
    run: runResult({ code: 0 }),
  });
  assert.equal(passed.ok, true);
  assert.equal(passed.executed, true);
  assert.equal(passed.exitCode, 0);
});

test('evaluateGateRun reports summaries but never lets them override a failing exit code', () => {
  const failed = evaluateGateRun({
    imageRef: 'img',
    argv: ['docker', 'run', 'img', 'pytest'],
    executed: true,
    run: runResult({ code: 1, stdout: '3 passed in 0.05s' }),
  });
  assert.equal(failed.ok, false);
  assert.equal(failed.summaries.length, 1);
  assert.equal(failed.summaries[0].passed, 3);

  const timedOut = evaluateGateRun({
    imageRef: 'img',
    argv: ['docker', 'run', 'img', 'pytest'],
    executed: true,
    run: runResult({ code: 0, timedOut: true }),
  });
  assert.equal(timedOut.ok, false);
  assert.equal(timedOut.timedOut, true);

  const unparsed = evaluateGateRun({
    imageRef: 'img',
    argv: ['docker', 'run', 'img', 'pytest'],
    executed: true,
    run: runResult({ code: 0, stdout: 'no recognizable summary here' }),
  });
  assert.equal(unparsed.ok, false);
  assert.equal(unparsed.gateKind, 'test');
  assert.equal(typeof unparsed.notProven, 'string');
  assert.deepEqual(unparsed.summaries, []);

  const genericCommand = evaluateGateRun({
    imageRef: 'img',
    argv: ['docker', 'run', 'img', 'true'],
    executed: true,
    run: runResult({ code: 0, stdout: 'no recognizable summary here' }),
  });
  assert.equal(genericCommand.ok, true);
  assert.equal(genericCommand.gateKind, 'command');
  assert.equal(genericCommand.notProven, null);
});

test('evaluateGateRun requires parsed passing evidence for test-shaped gates', () => {
  const passed = evaluateGateRun({
    imageRef: 'img',
    argv: ['docker', 'run', 'img', 'pytest'],
    executed: true,
    run: runResult({ code: 0, stdout: '3 passed in 0.05s' }),
  });
  assert.equal(passed.ok, true);
  assert.equal(passed.gateKind, 'test');
  assert.equal(passed.notProven, null);

  const zeroTests = evaluateGateRun({
    imageRef: 'img',
    argv: ['docker', 'run', 'img', 'pytest'],
    executed: true,
    run: runResult({ code: 0, stdout: '0 passed in 0.01s' }),
  });
  assert.equal(zeroTests.ok, false);
  assert.equal(typeof zeroTests.notProven, 'string');

  const skippedOnly = evaluateGateRun({
    imageRef: 'img',
    argv: ['docker', 'run', 'img', 'pytest'],
    executed: true,
    run: runResult({ code: 0, stdout: '2 skipped in 0.01s' }),
  });
  assert.equal(skippedOnly.ok, false);
  assert.equal(typeof skippedOnly.notProven, 'string');

  const noSummary = evaluateGateRun({
    imageRef: 'img',
    argv: ['docker', 'run', 'img', 'bash', '-lc', 'cargo test'],
    executed: true,
    run: runResult({ code: 0, stdout: 'compiling crate' }),
  });
  assert.equal(noSummary.ok, false);
  assert.equal(noSummary.gateKind, 'test');
  assert.equal(typeof noSummary.notProven, 'string');

  const shellWrapped = evaluateGateRun({
    imageRef: 'img',
    argv: ['docker', 'run', 'img', 'bash', '-lc', 'pytest -q'],
    executed: true,
    run: runResult({ code: 0, stdout: '1 passed in 0.02s' }),
  });
  assert.equal(shellWrapped.ok, true);
  assert.equal(shellWrapped.gateKind, 'test');
});

test('isTestGateCommand recognizes test runner argv shapes', () => {
  assert.equal(isTestGateCommand(['pytest', '-q']), true);
  assert.equal(isTestGateCommand(['docker', 'run', 'img', 'pytest']), true);
  assert.equal(isTestGateCommand(['docker', 'run', 'img', 'cargo', 'test']), true);
  assert.equal(isTestGateCommand(['go', 'test', './...']), true);
  assert.equal(isTestGateCommand(['colcon', 'test']), true);
  assert.equal(isTestGateCommand(['ctest', '--output-on-failure']), true);
  assert.equal(isTestGateCommand(['npm', 'test']), true);
  assert.equal(isTestGateCommand(['pnpm', 'run', 'test']), true);
  assert.equal(isTestGateCommand(['yarn', 'test']), true);
  assert.equal(isTestGateCommand(['bash', '-lc', 'python -m pytest -q']), true);
  assert.equal(isTestGateCommand(['docker', 'run', 'img', 'true']), false);
  assert.equal(isTestGateCommand(['npm', 'run', 'lint']), false);
});

test('evaluateGateRun bounds tails and flags truncation', () => {
  const longStdout = `${'a'.repeat(5000)}TAIL`;
  const evaluation = evaluateGateRun({
    imageRef: 'img',
    argv: ['docker', 'run', 'img', 'test'],
    executed: true,
    run: runResult({ code: 0, stdout: longStdout }),
    tailChars: 100,
  });
  assert.equal(evaluation.stdoutTail.length, 100);
  assert.equal(evaluation.stdoutTail.endsWith('TAIL'), true);
  assert.equal(evaluation.stdoutTailTruncated, true);
  assert.equal(evaluation.truncated, true);
  assert.equal(evaluation.summaries.length, 0);
  assert.deepEqual(tailText('short', 100), { text: 'short', truncated: false });
});
