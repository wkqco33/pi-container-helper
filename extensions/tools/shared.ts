import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import { messageOf, toolText } from 'pi-helper-core';
import { failure, result, type ToolResult } from '../../src/core/result.ts';
import { runtimeEvidence, type RuntimeProbe } from '../../src/container/runtime.ts';

export type Pi = ExtensionAPI;
export type Ctx = ExtensionContext;

export { messageOf, toolText as text };

export function errorCodeFor(error: unknown): 'INVALID_ARGUMENT' | 'INTERNAL_ERROR' {
  return error instanceof RangeError ? 'INVALID_ARGUMENT' : 'INTERNAL_ERROR';
}

/** Turn a thrown error into a structured failure envelope; tools never throw. */
export function toolFailureFromError(cwd: string, started: number, error: unknown): ToolResult {
  return failure(cwd, started, messageOf(error), errorCodeFor(error));
}

/**
 * Structured error envelope used whenever a tool needs a usable runtime and
 * none is available. Callers must not report an unexecuted gate as verified.
 */
export function runtimeUnavailableResult(
  cwd: string,
  started: number,
  probe: RuntimeProbe,
  data: Record<string, unknown>,
): ToolResult {
  const primary = probe.errors.find((entry) => entry.severity === 'error') ?? probe.errors[0];
  const errors =
    probe.errors.length > 0
      ? probe.errors
      : [
          {
            code: 'CONTAINER_RUNTIME_NOT_FOUND',
            message: 'No usable container runtime is available.',
            severity: 'error' as const,
          },
        ];
  return result(cwd, started, {
    ok: false,
    summary: primary?.message ?? 'No usable container runtime is available.',
    data: {
      runtime: probe.runtime,
      binaryPath: probe.binaryPath,
      version: probe.version,
      daemonReachable: probe.daemonReachable,
      permissionError: probe.permissionError,
      rootless: probe.rootless,
      ...data,
    },
    evidence: [runtimeEvidence(probe)],
    warnings: probe.warnings,
    errors,
    suggestions: probe.suggestions,
    commands: probe.commands,
    toolchain: probe.toolchain,
    detail: { runtime: probe.runtime, available: probe.available, usable: probe.usable },
  });
}
