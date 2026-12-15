import type { Severity } from '../core/result.ts';

export type ContainerCauseCode =
  | 'OOM_KILLED'
  | 'NONZERO_EXIT'
  | 'RESTART_LOOP'
  | 'HEALTHCHECK_FAILING'
  | 'IMAGE_MISSING'
  | 'STUCK_TERMINATING'
  | 'NO_ISSUE_DETECTED';

export interface ContainerState {
  status: string | null;
  running: boolean | null;
  exitCode: number | null;
  oomKilled: boolean | null;
  restartCount: number | null;
  healthStatus: string | null;
  error: string | null;
}

export interface InspectParseResult {
  found: boolean;
  name: string | null;
  state: ContainerState | null;
  parseError?: string;
}

export interface CauseFinding {
  code: ContainerCauseCode;
  severity: Severity;
  message: string;
}

export const RESTART_LOOP_THRESHOLD = 3;
const MAX_LOG_CHARS = 8000;

const MISSING_IMAGE_PATTERN =
  /no such image|image .* not found|pull access denied|manifest unknown|repository does not exist|unable to find image/i;
const OOM_LOG_PATTERN = /out of memory|oomkilled|oom-kill|memory limit|killed process \d+/i;
const STUCK_TERMINATING_PATTERN =
  /removal of container|device or resource busy|still running|cannot remove|task .* is already in progress/i;

/**
 * Parse the whitelisted subset of `docker inspect` output.
 *
 * Only `Name` and the selected `State` fields are extracted. `Config.Env` and
 * every other field never enter the returned object, so potential secret env
 * values cannot leak through a diagnostic response.
 */
export function parseInspectOutput(output: string): InspectParseResult {
  const trimmed = output.trim();
  if (!trimmed) {
    return { found: false, name: null, state: null, parseError: 'inspect output was empty.' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return {
      found: false,
      name: null,
      state: null,
      parseError: 'inspect output was not valid JSON.',
    };
  }
  const record = Array.isArray(parsed) ? parsed[0] : parsed;
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    return {
      found: false,
      name: null,
      state: null,
      parseError: 'inspect output did not contain a container object.',
    };
  }
  const container = record as Record<string, unknown>;
  const name = typeof container.Name === 'string' ? container.Name.replace(/^\//, '') : null;
  const stateRecord =
    container.State && typeof container.State === 'object' && !Array.isArray(container.State)
      ? (container.State as Record<string, unknown>)
      : undefined;
  if (!stateRecord) {
    return { found: true, name, state: null };
  }
  const healthRecord =
    stateRecord.Health &&
    typeof stateRecord.Health === 'object' &&
    !Array.isArray(stateRecord.Health)
      ? (stateRecord.Health as Record<string, unknown>)
      : undefined;
  const state: ContainerState = {
    status: typeof stateRecord.Status === 'string' ? stateRecord.Status : null,
    running: typeof stateRecord.Running === 'boolean' ? stateRecord.Running : null,
    exitCode: typeof stateRecord.ExitCode === 'number' ? stateRecord.ExitCode : null,
    oomKilled: typeof stateRecord.OOMKilled === 'boolean' ? stateRecord.OOMKilled : null,
    restartCount: typeof stateRecord.RestartCount === 'number' ? stateRecord.RestartCount : null,
    healthStatus: typeof healthRecord?.Status === 'string' ? healthRecord.Status : null,
    error: typeof stateRecord.Error === 'string' ? maskSecrets(stateRecord.Error) : null,
  };
  return { found: true, name, state };
}

/**
 * Classify failing container states into likely cause codes. `NO_ISSUE_DETECTED`
 * is emitted only for an inspected state with no other finding; an uninspectable
 * container produces no cause at all and is reported by the caller.
 */
export function classifyContainerState(
  state: ContainerState | null,
  options: { inspectError?: string; logs?: string } = {},
): CauseFinding[] {
  const findings: CauseFinding[] = [];
  const inspectError = options.inspectError ?? '';
  const logs = options.logs ?? '';
  const stateError = state?.error ?? '';
  const combined = [inspectError, stateError, logs].join('\n');

  if (MISSING_IMAGE_PATTERN.test(combined)) {
    findings.push({
      code: 'IMAGE_MISSING',
      severity: 'error',
      message: 'The container image is missing locally or could not be pulled.',
    });
  }

  const oom =
    state?.oomKilled === true || (state?.exitCode === 137 && OOM_LOG_PATTERN.test(combined));
  if (oom) {
    findings.push({
      code: 'OOM_KILLED',
      severity: 'error',
      message: 'The container was killed for exceeding its memory limit (exit 137 / OOMKilled).',
    });
  }

  const stuck =
    state?.status === 'dead' ||
    state?.status === 'removing' ||
    (state?.status === 'exited' && STUCK_TERMINATING_PATTERN.test(stateError));
  if (stuck) {
    findings.push({
      code: 'STUCK_TERMINATING',
      severity: 'error',
      message: `The container is stuck in the "${state?.status ?? 'unknown'}" state and may need explicit removal.`,
    });
  }

  const restartLoop =
    state?.status === 'restarting' || (state?.restartCount ?? 0) >= RESTART_LOOP_THRESHOLD;
  if (restartLoop) {
    findings.push({
      code: 'RESTART_LOOP',
      severity: 'error',
      message: `The container is restarting repeatedly (restartCount=${state?.restartCount ?? 'unknown'}).`,
    });
  }

  if (state?.healthStatus === 'unhealthy') {
    findings.push({
      code: 'HEALTHCHECK_FAILING',
      severity: 'error',
      message: 'The container healthcheck is reporting unhealthy.',
    });
  }

  if (!oom && typeof state?.exitCode === 'number' && state.exitCode !== 0) {
    findings.push({
      code: 'NONZERO_EXIT',
      severity: 'error',
      message: `The container exited with a non-zero code (${state.exitCode}).`,
    });
  }

  if (findings.length === 0 && state !== null) {
    findings.push({
      code: 'NO_ISSUE_DETECTED',
      severity: 'info',
      message: 'No failing container state condition was detected.',
    });
  }
  return findings;
}

const SECRET_ASSIGNMENT =
  /\b([A-Za-z0-9_.-]*(?:password|passwd|pwd|token|secret|api[_-]?key|access[_-]?key|private[_-]?key|credential|authorization)[A-Za-z0-9_.-]*)(\s*[:=]\s*)("[^"]*"|'[^']*'|\S+)/gi;
const BEARER_TOKEN = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi;
const URL_CREDENTIALS = /(\/\/)[^/\s:@]+:[^/\s@]+@/g;

/** Mask likely secret values in log text before returning it. */
export function maskSecrets(text: string): string {
  return text
    .replace(BEARER_TOKEN, '$1***')
    .replace(URL_CREDENTIALS, '$1***@')
    .replace(SECRET_ASSIGNMENT, '$1$2***');
}

/** Mask secrets before bounding the text so truncation cannot split a key from its value. */
export function maskAndTruncate(text: string, limit: number): string {
  return maskSecrets(text).slice(0, limit);
}

/** Combine stdout/stderr log output, mask secrets, and keep the last `maxLines` lines. */
export function combineLogTail(stdout: string, stderr: string, maxLines: number): string {
  const merged = [stdout.trimEnd(), stderr.trimEnd()].filter((part) => part.length > 0).join('\n');
  if (!merged) return '';
  const masked = maskSecrets(merged);
  const lines = masked.split(/\r?\n/);
  const limit = Math.max(0, Math.min(maxLines, 2000));
  const selected = limit === 0 ? [] : lines.slice(-limit);
  const text = selected.join('\n');
  return text.length > MAX_LOG_CHARS ? text.slice(-MAX_LOG_CHARS) : text;
}
