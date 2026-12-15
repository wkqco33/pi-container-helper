import type { RunResult } from 'pi-helper-core';
import { CONTAINER_RUNTIMES } from './risk.ts';

export const TAIL_LIMIT = 4000;
export type GateFramework = 'pytest' | 'cargo_test' | 'go_test' | 'colcon' | 'ctest';
export type GateKind = 'command' | 'test';

export interface GateSummaryMarker {
  framework: GateFramework;
  line: string;
  status?: 'passed' | 'failed';
  passed?: number;
  failed?: number;
  skipped?: number;
  total?: number;
}

export interface TailText {
  text: string;
  truncated: boolean;
}

const ANSI_PATTERN = /\u001b\[[0-9;]*[A-Za-z]/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI_PATTERN, '');
}

/** Keep the last `limit` characters of text and report whether anything was cut. */
export function tailText(text: string, limit: number = TAIL_LIMIT): TailText {
  if (text.length <= limit) return { text, truncated: false };
  return { text: text.slice(text.length - limit), truncated: true };
}

function parsePytestLine(line: string): GateSummaryMarker | null {
  if (/test result:/i.test(line)) return null;
  const passed = /(\d+)\s+passed\b/.exec(line);
  const failed = /(\d+)\s+failed\b/.exec(line);
  const skipped = /(\d+)\s+skipped\b/.exec(line);
  if (!passed && !failed && !skipped) return null;
  const looksLikePytest =
    /^=+.*=+$/.test(line) ||
    / in \d+(?:\.\d+)?s\b/.test(line) ||
    /^\d+\s+(?:passed|failed)/.test(line);
  if (!looksLikePytest) return null;
  const failedCount = failed ? Number(failed[1]) : 0;
  const marker: GateSummaryMarker = {
    framework: 'pytest',
    line,
    status: failedCount > 0 ? 'failed' : 'passed',
  };
  if (passed) marker.passed = Number(passed[1]);
  if (failed) marker.failed = failedCount;
  if (skipped) marker.skipped = Number(skipped[1]);
  return marker;
}

/**
 * Parse generic pass/fail summary markers from pytest, cargo test, go test,
 * colcon, and ctest output when present. A missing marker is reported as an
 * empty list; the caller must not treat unparsed output as a pass.
 */
export function parseGateSummaries(stdout: string, stderr: string): GateSummaryMarker[] {
  const lines = [...stripAnsi(stdout).split(/\r?\n/), ...stripAnsi(stderr).split(/\r?\n/)]
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const markers: GateSummaryMarker[] = [];

  let colconFailedFromLabel = 0;
  for (const line of lines) {
    const label = /^(\d+)\s+packages?\s+failed:/.exec(line);
    if (label) colconFailedFromLabel = Math.max(colconFailedFromLabel, Number(label[1]));
  }
  const colconFailedFromLines = lines.filter((line) => /^Failed\s+<<<\s+\S+/.test(line)).length;
  const colconFailed = Math.max(colconFailedFromLabel, colconFailedFromLines);

  for (const line of lines) {
    const cargo =
      /^test result:\s*(ok|FAILED)\.\s+(\d+) passed;\s+(\d+) failed;\s+(\d+) ignored;/.exec(line);
    if (cargo) {
      markers.push({
        framework: 'cargo_test',
        line,
        status: cargo[1] === 'ok' ? 'passed' : 'failed',
        passed: Number(cargo[2]),
        failed: Number(cargo[3]),
        skipped: Number(cargo[4]),
      });
      continue;
    }

    const ctest = /(\d+)% tests passed,\s*(\d+) tests failed out of (\d+)/.exec(line);
    if (ctest) {
      const failed = Number(ctest[2]);
      const total = Number(ctest[3]);
      markers.push({
        framework: 'ctest',
        line,
        status: failed > 0 ? 'failed' : 'passed',
        passed: Math.max(0, total - failed),
        failed,
        total,
      });
      continue;
    }

    const colconSummary = /^Summary:\s+(\d+)\s+packages?\s+(?:finished|failed)/.exec(line);
    if (colconSummary) {
      const total = Number(colconSummary[1]);
      markers.push({
        framework: 'colcon',
        line,
        status: colconFailed > 0 ? 'failed' : 'passed',
        passed: Math.max(0, total - colconFailed),
        failed: colconFailed,
        total,
      });
      continue;
    }
    if (/^Failed\s+<<<\s+\S+/.test(line) || /^(\d+)\s+packages?\s+failed:/.test(line)) {
      continue;
    }

    const go = /^(ok|FAIL)\s+(\S+)/.exec(line);
    if (go) {
      markers.push({
        framework: 'go_test',
        line,
        status: go[1] === 'ok' ? 'passed' : 'failed',
      });
      continue;
    }

    const pytest = parsePytestLine(line);
    if (pytest) {
      markers.push(pytest);
    }
  }
  return markers;
}

export interface GateRunEvaluation {
  ok: boolean;
  executed: boolean;
  imageRef: string;
  argv: string[];
  exitCode: number | null;
  timedOut: boolean;
  cancelled: boolean;
  durationMs: number;
  truncated: boolean;
  stdoutTail: string;
  stderrTail: string;
  stdoutTailTruncated: boolean;
  stderrTailTruncated: boolean;
  summaries: GateSummaryMarker[];
  gateKind: GateKind;
  notProven: string | null;
}

export interface GateRunInput {
  imageRef: string;
  argv: string[];
  executed: boolean;
  run: RunResult;
  tailChars?: number;
  /** Container command argv (after the image); defaults to deriving it from the full argv. */
  commandArgs?: string[];
  /** Explicit override for whether this gate is a test gate. */
  testGate?: boolean;
}

const SHELL_BINARIES = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh']);
const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const RUNTIME_RUN_VALUE_OPTIONS = new Set([
  '-v',
  '--volume',
  '-w',
  '--workdir',
  '-e',
  '--env',
  '--network',
  '--user',
  '--name',
  '--entrypoint',
  '--mount',
]);

function commandName(token: string): string {
  const unquoted = token.replace(/^['"]|['"]$/g, '');
  const slash = unquoted.lastIndexOf('/');
  return slash === -1 ? unquoted : unquoted.slice(slash + 1);
}

function isTestRunnerAt(tokens: string[], index: number): boolean {
  const name = commandName(tokens[index] ?? '');
  if (name === 'pytest' || name === 'ctest') return true;
  if (name === 'cargo') {
    const next = tokens[index + 1];
    return next === 'test' || (next === 'nextest' && tokens[index + 2] === 'run');
  }
  if (name === 'go') return tokens[index + 1] === 'test';
  if (name === 'colcon') return tokens[index + 1] === 'test';
  if (name === 'npm' || name === 'pnpm' || name === 'yarn') {
    const next = tokens[index + 1];
    if (!next) return false;
    if (next === 'test') return true;
    if (next === 'run') {
      const script = tokens[index + 2];
      return (
        typeof script === 'string' &&
        (script === 'test' || script.startsWith('test:') || script.startsWith('test-'))
      );
    }
    return false;
  }
  if (name === 'uv') {
    return tokens[index + 1] === 'run' && isTestRunnerAt(tokens, index + 2);
  }
  if (name === 'python' || name === 'python3') {
    let cursor = index + 1;
    while (cursor < tokens.length && tokens[cursor].startsWith('-')) {
      if (tokens[cursor] === '-m' && tokens[cursor + 1] === 'pytest') return true;
      cursor += 1;
    }
  }
  return false;
}

function detectShellScript(script: string, depth: number): boolean {
  for (const part of script.split(/(?:&&|\|\||[;&|\n])/)) {
    const tokens = part
      .trim()
      .split(/\s+/)
      .map((token) => token.replace(/^['"]|['"]$/g, ''))
      .filter((token) => token.length > 0);
    if (tokens.length > 0 && detectCommandTokens(tokens, depth)) return true;
  }
  return false;
}

function detectCommandTokens(tokens: string[], depth: number): boolean {
  if (depth > 4) return false;
  let index = 0;
  while (index < tokens.length) {
    const token = tokens[index];
    if (!token || token === '--' || ENV_ASSIGNMENT.test(token)) {
      index += 1;
      continue;
    }
    const name = commandName(token);
    if (
      name === 'sudo' ||
      name === 'env' ||
      name === 'time' ||
      name === 'nohup' ||
      name === 'nice' ||
      name === 'ionice' ||
      name === 'command' ||
      name === 'exec'
    ) {
      index += 1;
      while (index < tokens.length && tokens[index].startsWith('-')) {
        const option = tokens[index];
        index += 1;
        if (
          (name === 'sudo' && (option === '-u' || option === '-g')) ||
          (name === 'nice' && option === '-n') ||
          (name === 'env' && option === '-u')
        ) {
          index += 1;
        }
      }
      continue;
    }
    if (name === 'timeout') {
      index += 1;
      while (index < tokens.length && tokens[index].startsWith('-')) {
        const option = tokens[index];
        index += 1;
        if (option === '-s' || option === '-k') index += 1;
      }
      if (index < tokens.length) index += 1;
      continue;
    }
    if (SHELL_BINARIES.has(name)) {
      for (let cursor = index + 1; cursor < tokens.length; cursor += 1) {
        const value = tokens[cursor];
        if (value === '--') return false;
        if (/^-[A-Za-z]*c[A-Za-z]*$/.test(value)) {
          const script = tokens[cursor + 1];
          return script ? detectShellScript(script, depth + 1) : false;
        }
        if (!value.startsWith('-')) return false;
        if (value === '-o' || value === '+o' || value === '--rcfile' || value === '--init-file') {
          cursor += 1;
        }
      }
      return false;
    }
    return isTestRunnerAt(tokens, index);
  }
  return false;
}

function extractContainerCommand(argv: string[]): string[] {
  if (
    argv.length >= 2 &&
    CONTAINER_RUNTIMES.includes(commandName(argv[0]) as (typeof CONTAINER_RUNTIMES)[number]) &&
    argv[1] === 'run'
  ) {
    let index = 2;
    while (index < argv.length) {
      const token = argv[index];
      if (token === '--') {
        index += 1;
        break;
      }
      if (!token.startsWith('-')) break;
      index += 1;
      if (RUNTIME_RUN_VALUE_OPTIONS.has(token) && index < argv.length) index += 1;
    }
    return index < argv.length ? argv.slice(index + 1) : [];
  }
  return argv;
}

/** True when the command argv shape is a recognized test runner (pytest, cargo test, go test, colcon test, ctest, npm/pnpm/yarn test). */
export function isTestGateCommand(argv: string[]): boolean {
  return detectCommandTokens(extractContainerCommand(argv), 0);
}

function markerHasPassingEvidence(marker: GateSummaryMarker): boolean {
  if (marker.status !== 'passed') return false;
  if (marker.framework === 'go_test') return true;
  return (marker.passed ?? 0) > 0;
}

/**
 * Build gate evidence from a container run. `ok` is true only when the gate was
 * actually executed, finished without timing out, and exited 0. A generic
 * command gate uses the exit code as its evidence; a test gate additionally
 * requires parsed passing evidence (passed > 0, failed == 0), so a testless,
 * skipped-only, or unparseable test run is reported as not proven instead of a
 * pass. Parsed markers are reported as evidence but never upgrade a failed or
 * unexecuted run.
 */
export function evaluateGateRun(input: GateRunInput): GateRunEvaluation {
  const limit = input.tailChars ?? TAIL_LIMIT;
  const stdoutTail = tailText(input.run.stdout, limit);
  const stderrTail = tailText(input.run.stderr, limit);
  const summaries = parseGateSummaries(input.run.stdout, input.run.stderr);
  const testGate = input.testGate ?? isTestGateCommand(input.commandArgs ?? input.argv);
  const executedOk =
    input.executed && !input.run.timedOut && !input.run.cancelled && input.run.code === 0;
  let notProven: string | null = null;
  if (testGate && executedOk) {
    const failedMarkers = summaries.filter((marker) => marker.status === 'failed');
    const passingMarkers = summaries.filter(markerHasPassingEvidence);
    if (failedMarkers.length > 0) {
      notProven = 'test gate exited 0 but its summary reports failed tests; the run is not proven.';
    } else if (summaries.length === 0) {
      notProven =
        'test gate exited 0 but produced no recognized test summary; a testless or unparseable run is not proven.';
    } else if (passingMarkers.length === 0) {
      notProven =
        'test gate exited 0 but reported no passing tests (zero or skipped-only); the run is not proven.';
    }
  }
  return {
    ok: executedOk && notProven === null,
    executed: input.executed,
    imageRef: input.imageRef,
    argv: input.argv,
    exitCode: input.run.code,
    timedOut: input.run.timedOut,
    cancelled: input.run.cancelled,
    durationMs: input.run.durationMs,
    truncated: input.run.truncated || stdoutTail.truncated || stderrTail.truncated,
    stdoutTail: stdoutTail.text,
    stderrTail: stderrTail.text,
    stdoutTailTruncated: stdoutTail.truncated,
    stderrTailTruncated: stderrTail.truncated,
    summaries,
    gateKind: testGate ? 'test' : 'command',
    notProven,
  };
}
