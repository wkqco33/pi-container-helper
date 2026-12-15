import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import type { ExtensionContext } from '@earendil-works/pi-coding-agent';
import { isActionable, type ToolResult } from 'pi-helper-core';
import { captureTools, type CapturedTool } from '../../scripts/tool-manifest.ts';
import { probeRuntime, type ContainerRuntimeName } from '../../src/container/runtime.ts';

const tools = captureTools();
const byName = new Map(tools.map((tool) => [tool.name, tool]));

export function allTools(): CapturedTool[] {
  return tools;
}

export function fakeContext(cwd: string, options: { confirm?: boolean } = {}): ExtensionContext {
  return {
    cwd,
    hasUI: true,
    mode: 'json',
    ui: {
      confirm: async () => options.confirm ?? true,
      notify: () => undefined,
    },
  } as unknown as ExtensionContext;
}

/** Call a registered tool exactly the way the agent would. */
export async function invokeTool<T = unknown>(
  name: string,
  params: unknown,
  cwd: string,
  options: { confirm?: boolean } = {},
): Promise<ToolResult<T>> {
  const tool = byName.get(name);
  if (!tool) throw new Error(`tool ${name} is not registered`);
  const call = tool.execute as unknown as (
    id: string,
    params: unknown,
    signal: AbortSignal | undefined,
    update: undefined,
    ctx: ExtensionContext,
  ) => Promise<{ details?: unknown }>;
  const result = await call('test-call', params, undefined, undefined, fakeContext(cwd, options));
  return result.details as ToolResult<T>;
}

export async function withTempDir<T>(run: (directory: string) => Promise<T>): Promise<T> {
  const directory = await mkdtemp(join(tmpdir(), 'pi-container-helper-'));
  try {
    return await run(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export interface RuntimeScriptOptions {
  versionJson?: string;
  versionStderr?: string;
  versionExit?: number;
  imagesNdjson?: string;
  imagesStderr?: string;
  imagesExit?: number;
  inspectJson?: string;
  inspectStderr?: string;
  inspectExit?: number;
  logsStdout?: string;
  logsStderr?: string;
  logsExit?: number;
  runStdout?: string;
  runStderr?: string;
  runExit?: number;
  recordFile?: string;
}

const DEFAULT_VERSION_JSON = '{"Client":{"Version":"27.3.1"},"Server":{"Version":"27.3.1"}}';
const DEFAULT_IMAGES = [
  '{"Repository":"wkqco33/condev-python","Tag":"3.12","ID":"sha256:aaaa","Size":"1.2GB","CreatedAt":"2026-01-01 00:00:00 +0000 UTC"}',
  '{"Repository":"wkqco33/condev-rust","Tag":"stable","ID":"sha256:bbbb","Size":"2.0GB","CreatedAt":"2026-01-02 00:00:00 +0000 UTC"}',
  '{"Repository":"postgres","Tag":"16","ID":"sha256:cccc","Size":"400MB","CreatedAt":"2026-01-03 00:00:00 +0000 UTC"}',
].join('\n');
const DEFAULT_INSPECT = JSON.stringify([
  {
    Name: '/app',
    State: {
      Status: 'running',
      Running: true,
      ExitCode: 0,
      OOMKilled: false,
      RestartCount: 0,
      Health: { Status: 'healthy' },
      Error: '',
    },
  },
]);

/** Build a deterministic fake runtime stub script. Only shell builtins are used. */
export function runtimeScript(options: RuntimeScriptOptions = {}): string {
  const lines: string[] = ['#!/bin/sh'];
  if (options.recordFile) {
    lines.push(`printf '%s\\n' "$*" >> ${shellQuote(options.recordFile)}`);
  }
  lines.push('case "$1" in');
  lines.push('  version)');
  lines.push(`    printf '%s\\n' ${shellQuote(options.versionJson ?? DEFAULT_VERSION_JSON)}`);
  if (options.versionStderr) {
    lines.push(`    printf '%s\\n' ${shellQuote(options.versionStderr)} >&2`);
  }
  lines.push(`    exit ${options.versionExit ?? 0}`);
  lines.push('    ;;');
  lines.push('  images)');
  lines.push(`    printf '%s\\n' ${shellQuote(options.imagesNdjson ?? DEFAULT_IMAGES)}`);
  if (options.imagesStderr) {
    lines.push(`    printf '%s\\n' ${shellQuote(options.imagesStderr)} >&2`);
  }
  lines.push(`    exit ${options.imagesExit ?? 0}`);
  lines.push('    ;;');
  lines.push('  inspect)');
  lines.push(`    printf '%s\\n' ${shellQuote(options.inspectJson ?? DEFAULT_INSPECT)}`);
  if (options.inspectStderr) {
    lines.push(`    printf '%s\\n' ${shellQuote(options.inspectStderr)} >&2`);
  }
  lines.push(`    exit ${options.inspectExit ?? 0}`);
  lines.push('    ;;');
  lines.push('  logs)');
  lines.push(`    printf '%s\\n' ${shellQuote(options.logsStdout ?? 'line one\nline two')}`);
  if (options.logsStderr) {
    lines.push(`    printf '%s\\n' ${shellQuote(options.logsStderr)} >&2`);
  }
  lines.push(`    exit ${options.logsExit ?? 0}`);
  lines.push('    ;;');
  lines.push('  run)');
  lines.push(
    `    printf '%s\\n' ${shellQuote(options.runStdout ?? 'pytest output: 2 passed in 0.05s')}`,
  );
  if (options.runStderr) {
    lines.push(`    printf '%s\\n' ${shellQuote(options.runStderr)} >&2`);
  }
  lines.push(`    exit ${options.runExit ?? 0}`);
  lines.push('    ;;');
  lines.push('esac');
  lines.push('echo "unexpected invocation: $*" >&2');
  lines.push('exit 1');
  return `${lines.join('\n')}\n`;
}

/**
 * Place a fake runtime stub first on PATH. By default PATH is isolated to the
 * stub directory (the stub uses shell builtins only), so a real docker binary
 * installed on the machine cannot leak into a deterministic test.
 */
export async function withFakeRuntime<T>(
  script: string,
  run: (paths: { root: string; bin: string; stub: string }) => Promise<T>,
  options: { runtimeName?: ContainerRuntimeName; appendPath?: boolean } = {},
): Promise<T> {
  const root = await mkdtemp(join(tmpdir(), 'pi-container-helper-'));
  const bin = join(root, 'bin');
  await mkdir(bin, { recursive: true });
  const runtimeName = options.runtimeName ?? 'docker';
  const stub = join(bin, runtimeName);
  await writeFile(stub, script, 'utf8');
  await chmod(stub, 0o755);
  const previous = process.env.PATH;
  const current = process.env.PATH ?? '';
  process.env.PATH = options.appendPath ? `${bin}${delimiter}${current}` : bin;
  try {
    return await run({ root, bin, stub });
  } finally {
    if (previous === undefined) delete process.env.PATH;
    else process.env.PATH = previous;
    await rm(root, { recursive: true, force: true });
  }
}

export async function withEmptyPath<T>(run: () => Promise<T>): Promise<T> {
  const previous = process.env.PATH;
  process.env.PATH = '';
  try {
    return await run();
  } finally {
    if (previous === undefined) delete process.env.PATH;
    else process.env.PATH = previous;
  }
}

let runtimeChecked: boolean | undefined;

export async function containerRuntimeAvailable(): Promise<boolean> {
  // `PI_CONTAINER_HELPER_NO_RUNTIME=1` lets CI exercise the explicit skip path
  // on a runner that already has Docker installed.
  if (process.env.PI_CONTAINER_HELPER_NO_RUNTIME === '1') return false;
  if (runtimeChecked !== undefined) return runtimeChecked;
  const probe = await probeRuntime({ cwd: process.cwd(), timeoutMs: 5000 });
  runtimeChecked = probe.usable;
  return runtimeChecked;
}

/**
 * The envelope contract the core promises every tool obeys. Asserting it here,
 * at the tool boundary, is what keeps a helper from inventing a second shape.
 */
export function assertEnvelope(value: ToolResult, label: string): void {
  assert.equal(typeof value.ok, 'boolean', `${label}: ok must be a boolean`);
  assert.equal(typeof value.attention, 'boolean', `${label}: attention must be a boolean`);
  assert.equal(
    value.attention,
    !value.ok || isActionable(value),
    `${label}: attention must be derived from ok, warnings, and errors`,
  );
  if (!value.ok) {
    assert.ok(
      isActionable(value),
      `${label}: ok:false must carry at least one actionable diagnostic`,
    );
  }
  assert.ok(Array.isArray(value.evidence), `${label}: evidence must be an array`);
  assert.ok(value.metadata, `${label}: metadata is required`);
  assert.equal(typeof value.metadata.toolVersion, 'string');
  assert.equal(typeof value.metadata.durationMs, 'number');
  for (const entry of [...value.warnings, ...value.errors]) {
    assert.ok(['info', 'warning', 'error'].includes(entry.severity), `${label}: bad severity`);
    assert.equal(typeof entry.message, 'string');
  }
}

export function warningCodes(value: ToolResult): string[] {
  return value.warnings.map((entry) => entry.code ?? '');
}

export function errorCodes(value: ToolResult): string[] {
  return value.errors.map((entry) => entry.code ?? '');
}
