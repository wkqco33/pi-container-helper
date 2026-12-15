import { accessSync, constants, statSync } from 'node:fs';
import { basename, delimiter, isAbsolute, join } from 'node:path';
import { runCommand } from 'pi-helper-core';
import type {
  CommandPreview,
  Diagnostic,
  Evidence,
  Suggestion,
  ToolchainInfo,
} from '../core/result.ts';
import { versionCommand } from './commands.ts';
import { CONTAINER_RUNTIMES, type ContainerRuntimeName } from './risk.ts';

export { CONTAINER_RUNTIMES };
export type { ContainerRuntimeName };

export interface RuntimeRef {
  name: ContainerRuntimeName;
  executable: string;
  cwd: string;
}

export interface RuntimeProbe {
  runtime: ContainerRuntimeName | null;
  binaryPath: string | null;
  /** True when the runtime binary exists; daemon reachability is reported separately. */
  available: boolean;
  version: string | null;
  daemonReachable: boolean | null;
  permissionError: boolean;
  rootless: boolean | null;
  /** True only when a runtime binary is present and the daemon is usable. */
  usable: boolean;
  errors: Diagnostic[];
  warnings: Diagnostic[];
  suggestions: Suggestion[];
  commands: CommandPreview[];
  toolchain?: ToolchainInfo;
}

export const TRUSTED_RUNTIME_ENV = 'PI_CONTAINER_RUNTIME';

export type RuntimeUnavailableCode =
  'CONTAINER_RUNTIME_NOT_FOUND' | 'CONTAINER_RUNTIME_NOT_ALLOWED';

export interface ProbeRuntimeOptions {
  cwd: string;
  signal?: AbortSignal;
  /** Preferred runtime name (docker, podman, nerdctl), resolved through PATH only. */
  runtime?: string;
  pathEnv?: string;
  timeoutMs?: number;
  /** Trusted session configuration override; defaults to PI_CONTAINER_RUNTIME. */
  trustedRuntime?: string;
}

export interface ParsedRuntimeVersion {
  clientVersion: string | null;
  serverVersion: string | null;
  hasServer: boolean;
}

function isExecutable(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Filesystem PATH lookup, equivalent to `command -v` without spawning a shell.
 * An explicit path (containing a separator or absolute) is checked directly.
 */
export function findExecutable(
  name: string,
  pathEnv: string | undefined = process.env.PATH,
): string | undefined {
  if (!name) return undefined;
  if (name.includes('/') || isAbsolute(name)) {
    return isExecutable(name) ? name : undefined;
  }
  const entries = (pathEnv ?? '').split(delimiter).filter((entry) => entry.length > 0);
  for (const entry of entries) {
    const candidate = join(entry, name);
    if (isExecutable(candidate)) return candidate;
  }
  return undefined;
}

/** Parse `docker version --format json` / `podman version --format json`. */
export function parseRuntimeVersionJson(output: string): ParsedRuntimeVersion | null {
  const trimmed = output.trim();
  if (!trimmed) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  const client =
    record.Client && typeof record.Client === 'object' && !Array.isArray(record.Client)
      ? (record.Client as Record<string, unknown>)
      : undefined;
  const server =
    record.Server && typeof record.Server === 'object' && !Array.isArray(record.Server)
      ? (record.Server as Record<string, unknown>)
      : undefined;
  const clientVersion =
    typeof client?.Version === 'string' && client.Version.length > 0 ? client.Version : null;
  const serverVersion =
    typeof server?.Version === 'string' && server.Version.length > 0 ? server.Version : null;
  if (!clientVersion && !serverVersion && !server) return null;
  return {
    clientVersion,
    serverVersion,
    hasServer: server !== undefined && (serverVersion !== null || Object.keys(server).length > 0),
  };
}

/** Parse `nerdctl version` plain output. */
export function parseNerdctlVersionText(output: string): ParsedRuntimeVersion | null {
  const serverMatch = /Server:[\s\S]*?Version:\s*(\S+)/.exec(output);
  const clientMatch = /Client:[\s\S]*?Version:\s*(\S+)/.exec(output);
  if (!serverMatch && !clientMatch) return null;
  const serverVersion = serverMatch?.[1] ?? null;
  const clientVersion = clientMatch?.[1] ?? null;
  return { clientVersion, serverVersion, hasServer: serverVersion !== null };
}

function detectRootless(runtimeName: ContainerRuntimeName): boolean | null {
  if (runtimeName === 'podman') {
    // Rootless is podman's default whenever the invoking user is not root.
    const uid = typeof process.getuid === 'function' ? process.getuid() : 1;
    return uid !== 0;
  }
  if (runtimeName === 'docker') {
    const host = process.env.DOCKER_HOST ?? '';
    if (host.includes('/run/user/') || /rootless/i.test(host)) return true;
    return null;
  }
  return null;
}

export interface RuntimeBinaryProbe {
  runtime: ContainerRuntimeName | null;
  binaryPath: string | null;
  available: boolean;
  error?: string;
  errorCode?: RuntimeUnavailableCode;
}

function rejectedRuntime(requested: string): RuntimeBinaryProbe {
  return {
    runtime: null,
    binaryPath: null,
    available: false,
    errorCode: 'CONTAINER_RUNTIME_NOT_ALLOWED',
    error: `Requested runtime "${requested}" is not allowed; use one of docker, podman, or nerdctl resolved from PATH. Explicit paths are accepted only through the trusted ${TRUSTED_RUNTIME_ENV} environment variable.`,
  };
}

/**
 * Locate a runtime binary without spawning anything. Used for previews, which
 * must show the exact argv without starting a process.
 *
 * A caller-supplied runtime is restricted to an allowlisted name resolved
 * through PATH, so an unconfirmed tool call can never execute an arbitrary
 * host path. Explicit paths are honoured only from trusted session
 * configuration (`PI_CONTAINER_RUNTIME`, or `trustedRuntime` for tests).
 */
export function locateRuntimeBinary(
  options: { runtime?: string; pathEnv?: string; trustedRuntime?: string } = {},
): RuntimeBinaryProbe {
  const pathEnv = options.pathEnv ?? process.env.PATH;
  if (options.runtime) {
    const requested = options.runtime;
    if (!CONTAINER_RUNTIMES.includes(requested as ContainerRuntimeName)) {
      return rejectedRuntime(requested);
    }
    const runtimeName = requested as ContainerRuntimeName;
    const resolved = findExecutable(runtimeName, pathEnv);
    if (!resolved) {
      return {
        runtime: runtimeName,
        binaryPath: null,
        available: false,
        errorCode: 'CONTAINER_RUNTIME_NOT_FOUND',
        error: `Container runtime "${requested}" was not found or is not executable.`,
      };
    }
    return { runtime: runtimeName, binaryPath: resolved, available: true };
  }

  const trusted = (options.trustedRuntime ?? process.env[TRUSTED_RUNTIME_ENV] ?? '').trim();
  if (trusted) {
    if (CONTAINER_RUNTIMES.includes(trusted as ContainerRuntimeName)) {
      const runtimeName = trusted as ContainerRuntimeName;
      const resolved = findExecutable(runtimeName, pathEnv);
      if (!resolved) {
        return {
          runtime: runtimeName,
          binaryPath: null,
          available: false,
          errorCode: 'CONTAINER_RUNTIME_NOT_FOUND',
          error: `Container runtime "${trusted}" from ${TRUSTED_RUNTIME_ENV} was not found or is not executable.`,
        };
      }
      return { runtime: runtimeName, binaryPath: resolved, available: true };
    }
    const candidate = CONTAINER_RUNTIMES.find((name) => basename(trusted) === name);
    if (!candidate) {
      return {
        runtime: null,
        binaryPath: null,
        available: false,
        errorCode: 'CONTAINER_RUNTIME_NOT_ALLOWED',
        error: `${TRUSTED_RUNTIME_ENV} must name docker, podman, or nerdctl, or be a path whose basename is one of those runtimes.`,
      };
    }
    const resolved = findExecutable(trusted, pathEnv);
    if (!resolved) {
      return {
        runtime: candidate,
        binaryPath: null,
        available: false,
        errorCode: 'CONTAINER_RUNTIME_NOT_FOUND',
        error: `Container runtime "${trusted}" from ${TRUSTED_RUNTIME_ENV} was not found or is not executable.`,
      };
    }
    return { runtime: candidate, binaryPath: resolved, available: true };
  }

  for (const name of CONTAINER_RUNTIMES) {
    const found = findExecutable(name, pathEnv);
    if (found) return { runtime: name, binaryPath: found, available: true };
  }
  return {
    runtime: null,
    binaryPath: null,
    available: false,
    errorCode: 'CONTAINER_RUNTIME_NOT_FOUND',
    error: 'No container runtime (docker, podman, nerdctl) was found on PATH.',
  };
}

function unavailableProbe(
  runtime: ContainerRuntimeName | null,
  message: string,
  code: RuntimeUnavailableCode = 'CONTAINER_RUNTIME_NOT_FOUND',
): RuntimeProbe {
  return {
    runtime,
    binaryPath: null,
    available: false,
    version: null,
    daemonReachable: null,
    permissionError: false,
    rootless: null,
    usable: false,
    errors: [{ code, message, severity: 'error' }],
    warnings: [],
    suggestions: [
      { message: 'Install docker or podman and make sure it is on PATH.', confidence: 'high' },
      {
        message:
          'A gate that could not run in a container is unverified; do not report it as passed.',
        confidence: 'high',
      },
    ],
    commands: [],
  };
}

export function unavailableRuntimeProbe(
  runtime: ContainerRuntimeName | null,
  message: string,
  code: RuntimeUnavailableCode = 'CONTAINER_RUNTIME_NOT_FOUND',
): RuntimeProbe {
  return unavailableProbe(runtime, message, code);
}

export function runtimeEvidence(probe: RuntimeProbe): Evidence {
  return {
    kind: 'container_runtime',
    runtime: probe.runtime,
    binaryPath: probe.binaryPath,
    version: probe.version,
    available: probe.available,
    daemonReachable: probe.daemonReachable,
    permissionError: probe.permissionError,
    rootless: probe.rootless,
    detection: 'filesystem',
  };
}

export function runtimeRefOf(probe: RuntimeProbe, cwd: string): RuntimeRef | undefined {
  if (!probe.runtime || !probe.binaryPath) return undefined;
  return { name: probe.runtime, executable: probe.binaryPath, cwd };
}

/**
 * Detect a container runtime binary and probe its version and daemon state with
 * a bounded command. The probe never throws for a missing runtime: the absence
 * is reported as a structured diagnostic so tools can return an envelope.
 */
export async function probeRuntime(options: ProbeRuntimeOptions): Promise<RuntimeProbe> {
  const located = locateRuntimeBinary({
    runtime: options.runtime,
    pathEnv: options.pathEnv,
    trustedRuntime: options.trustedRuntime,
  });
  if (!located.available || !located.runtime || !located.binaryPath) {
    return unavailableProbe(
      located.runtime,
      located.error ?? 'No container runtime (docker, podman, nerdctl) was found on PATH.',
      located.errorCode,
    );
  }
  const runtimeName = located.runtime;
  const binaryPath = located.binaryPath;

  const ref: RuntimeRef = { name: runtimeName, executable: binaryPath, cwd: options.cwd };
  const command = versionCommand(ref);
  const run = await runCommand(command.executable, command.args, {
    cwd: options.cwd,
    signal: options.signal,
    timeoutMs: options.timeoutMs ?? 15_000,
    maxBytes: 64 * 1024,
  });

  const errors: Diagnostic[] = [];
  const warnings: Diagnostic[] = [];
  const suggestions: Suggestion[] = [];
  const toolchain: ToolchainInfo = {
    kind: 'container',
    source: 'path',
    host: process.platform,
    detail: {
      runtime: runtimeName,
      daemonReachable: 'unknown',
      rootless: 'unknown',
    },
  };
  const rootless = detectRootless(runtimeName);
  const probe: RuntimeProbe = {
    runtime: runtimeName,
    binaryPath,
    available: true,
    version: null,
    daemonReachable: null,
    permissionError: false,
    rootless,
    usable: false,
    errors,
    warnings,
    suggestions,
    commands: [command],
    toolchain,
  };

  if (run.cancelled) {
    errors.push({
      code: 'RUNTIME_PROBE_CANCELLED',
      message: 'Container runtime probe was cancelled.',
      severity: 'error',
    });
    toolchain.detail = { ...toolchain.detail, daemonReachable: 'unknown' };
    return probe;
  }
  if (run.timedOut) {
    errors.push({
      code: 'RUNTIME_PROBE_TIMEOUT',
      message: `Container runtime probe (${runtimeName} ${command.args.join(' ')}) exceeded the time limit.`,
      severity: 'error',
    });
    toolchain.detail = { ...toolchain.detail, daemonReachable: 'unknown' };
    return probe;
  }
  if (run.spawnErrorCode !== undefined) {
    errors.push({
      code: 'RUNTIME_PROBE_FAILED',
      message: `Container runtime probe could not start ${binaryPath} (${run.spawnErrorCode}).`,
      severity: 'error',
    });
    toolchain.detail = { ...toolchain.detail, daemonReachable: 'unknown' };
    return probe;
  }

  const combined = `${run.stdout}\n${run.stderr}`;
  const permissionError = /permission denied|operation not permitted|EACCES/i.test(run.stderr);
  const connectionError =
    /cannot connect|is the (?:docker|podman) daemon running|failed to connect|connection refused|error during connect|unable to connect/i.test(
      combined,
    );
  const parsed =
    runtimeName === 'nerdctl'
      ? parseNerdctlVersionText(run.stdout)
      : parseRuntimeVersionJson(run.stdout);

  probe.permissionError = permissionError;
  if (parsed) {
    probe.version = parsed.serverVersion ?? parsed.clientVersion;
  }

  let daemonReachable: boolean | null;
  if (permissionError || connectionError) {
    daemonReachable = false;
  } else if (!parsed) {
    // Exit code 0 with unparseable output is not proof that the daemon is up.
    daemonReachable = null;
  } else if (parsed.hasServer) {
    daemonReachable = true;
  } else {
    daemonReachable = run.code === 0;
  }
  probe.daemonReachable = daemonReachable;

  if (daemonReachable === false) {
    if (permissionError) {
      errors.push({
        code: 'CONTAINER_SOCKET_PERMISSION_DENIED',
        message:
          'Permission denied while connecting to the container daemon socket; the current user cannot access it.',
        severity: 'error',
      });
      suggestions.push({
        message:
          'Grant the user access to the daemon socket (for example the docker group) or run rootless podman, then retry.',
        confidence: 'high',
      });
    } else {
      const detail = (run.stderr.trim() || run.stdout.trim()).slice(0, 400);
      errors.push({
        code: 'CONTAINER_DAEMON_UNREACHABLE',
        message: detail
          ? `Container daemon is not reachable: ${detail}`
          : `Container daemon is not reachable (${runtimeName} exited with code ${run.code ?? 'unknown'}).`,
        severity: 'error',
      });
      suggestions.push({
        message: `Start the container daemon (for example start Docker Desktop or the ${runtimeName} service) and retry.`,
        confidence: 'high',
      });
    }
  } else if (daemonReachable === null) {
    errors.push({
      code: 'RUNTIME_OUTPUT_UNPARSEABLE',
      message: `Could not parse the version output from ${runtimeName}; the runtime and daemon state could not be verified.`,
      severity: 'error',
    });
    suggestions.push({
      message: `Verify the ${runtimeName} installation, or set ${TRUSTED_RUNTIME_ENV} to a trusted executable path.`,
      confidence: 'medium',
    });
  }

  probe.usable =
    probe.available &&
    probe.daemonReachable === true &&
    !probe.permissionError &&
    !errors.some((entry) => entry.severity === 'error');
  toolchain.version = probe.version ?? undefined;
  toolchain.detail = {
    runtime: runtimeName,
    daemonReachable: String(probe.daemonReachable),
    rootless: rootless === null ? 'unknown' : String(rootless),
  };
  return probe;
}
