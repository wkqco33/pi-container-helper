import type { CommandPreview } from '../core/result.ts';
import { classifyContainerCommand } from './risk.ts';
import type { RuntimeRef } from './runtime.ts';

export interface ContainerRunInput {
  image: string;
  hostPath: string;
  workdir: string;
  commandArgs: string[];
  env?: string[];
  network?: string;
  user?: string;
}

/**
 * Argv builders for every container runtime invocation the helper makes.
 * Arguments are always separate array elements: nothing is interpolated into a
 * shell string, so a command argument containing spaces or semicolons stays one
 * argv element.
 */

export function versionCommand(runtime: RuntimeRef): CommandPreview {
  const args = runtime.name === 'nerdctl' ? ['version'] : ['version', '--format', 'json'];
  return preview(runtime, args);
}

export function infoCommand(runtime: RuntimeRef): CommandPreview {
  return preview(runtime, ['info', '--format', 'json']);
}

export function imagesCommand(runtime: RuntimeRef): CommandPreview {
  return preview(runtime, ['images', '--format', '{{json .}}']);
}

export function inspectCommand(runtime: RuntimeRef, container: string): CommandPreview {
  assertContainerRef(container);
  return preview(runtime, ['inspect', container]);
}

export function logsCommand(runtime: RuntimeRef, container: string, tail: number): CommandPreview {
  assertContainerRef(container);
  if (!Number.isInteger(tail) || tail < 0 || tail > 10_000) {
    throw new RangeError('tail must be an integer between 0 and 10000.');
  }
  return preview(runtime, ['logs', '--tail', String(tail), container]);
}

export function containerRunCommand(runtime: RuntimeRef, input: ContainerRunInput): CommandPreview {
  assertImageRef(input.image);
  assertPathValue(input.hostPath, 'hostPath');
  if (input.hostPath.includes(':')) {
    throw new RangeError(
      'hostPath must not contain ":" because it is formatted into a -v mount specification.',
    );
  }
  assertPathValue(input.workdir, 'workdir');
  const env = input.env ?? [];
  for (const entry of env) {
    if (typeof entry !== 'string' || entry.length === 0) {
      throw new RangeError('env entries must be non-empty strings.');
    }
  }

  const args = ['run', '--rm', '-v', `${input.hostPath}:${input.hostPath}`, '-w', input.workdir];
  for (const entry of env) args.push('-e', entry);
  if (input.network !== undefined) {
    assertOptionValue(input.network, 'network');
    args.push('--network', input.network);
  }
  if (input.user !== undefined) {
    assertOptionValue(input.user, 'user');
    args.push('--user', input.user);
  }
  args.push(input.image, ...input.commandArgs);
  // Risk depends on the runtime subcommand and options, not on container
  // command arguments: a command argument such as `--check` is data inside the
  // container and must not downgrade `docker run` to read-only.
  const runtimeArgs = args.slice(0, args.length - input.commandArgs.length);
  return preview(runtime, args, runtimeArgs);
}

function preview(runtime: RuntimeRef, args: string[], riskArgs: string[] = args): CommandPreview {
  return {
    executable: runtime.executable,
    args,
    cwd: runtime.cwd,
    risk: classifyContainerCommand(formatArgv([runtime.name, ...riskArgs])).risk,
  };
}

function assertImageRef(image: string): void {
  if (typeof image !== 'string' || image.trim().length === 0) {
    throw new RangeError('image must be a non-empty string.');
  }
  if (image.startsWith('-') || /\s/.test(image)) {
    throw new RangeError('image must not start with "-" and must not contain whitespace.');
  }
}

function assertContainerRef(container: string): void {
  if (typeof container !== 'string' || container.trim().length === 0) {
    throw new RangeError('container must be a non-empty name or id.');
  }
  if (container.startsWith('-') || /\s/.test(container)) {
    throw new RangeError('container must not start with "-" and must not contain whitespace.');
  }
}

function assertPathValue(value: string, label: string): void {
  if (typeof value !== 'string' || value.length === 0) {
    throw new RangeError(`${label} must be a non-empty string.`);
  }
  if (value.startsWith('-')) {
    throw new RangeError(`${label} must not start with "-".`);
  }
}

function assertOptionValue(value: string, label: string): void {
  if (value.length === 0 || value.startsWith('-')) {
    throw new RangeError(`${label} must be a non-empty value and must not start with "-".`);
  }
}

/**
 * Display a preview as a shell-like string for confirmation prompts and
 * summaries. This is for human reading only; processes always receive `argv`.
 */
export function formatArgv(argv: string[]): string {
  return argv
    .map((element) =>
      /^[A-Za-z0-9_@%+=:,./-]+$/.test(element) ? element : `'${element.replace(/'/g, `'\\''`)}'`,
    )
    .join(' ');
}
