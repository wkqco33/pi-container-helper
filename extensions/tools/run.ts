import { resolve } from 'node:path';
import { runCommand } from 'pi-helper-core';
import { Type } from 'typebox';
import { result, warn, type Diagnostic } from '../../src/core/result.ts';
import { containerRunCommand, formatArgv } from '../../src/container/commands.ts';
import { tailText } from '../../src/container/gate.ts';
import {
  locateRuntimeBinary,
  probeRuntime,
  runtimeRefOf,
  unavailableRuntimeProbe,
  type RuntimeRef,
} from '../../src/container/runtime.ts';
import { runtimeUnavailableResult, text, toolFailureFromError, type Pi } from './shared.ts';

function buildRunCommand(
  ctx: { cwd: string },
  ref: RuntimeRef,
  params: {
    image: string;
    hostPath?: string;
    workdir?: string;
    command: string[];
    env?: string[];
    network?: string;
    user?: string;
  },
) {
  const hostPath = resolve(ctx.cwd, params.hostPath ?? '.');
  const workdir = params.workdir ?? hostPath;
  return containerRunCommand(ref, {
    image: params.image,
    hostPath,
    workdir,
    commandArgs: params.command,
    env: params.env,
    network: params.network,
    user: params.user,
  });
}

export function registerRunTools(pi: Pi): void {
  pi.registerTool({
    name: 'container_run',
    label: 'Container Run',
    description:
      'Preview or run a one-shot container command (docker/podman/nerdctl run --rm) with the host project path mounted at the same path. Mutating, so execution needs execute=true and interactive confirmation.',
    promptSnippet: 'Preview or confirm a one-shot container run',
    promptGuidelines: [
      'Use container_run with execute=false first to review the exact argv; the preview does not spawn a process.',
      'Never interpolate user input into a shell string: pass each command argument as its own array element in command (for example ["bash", "-lc", "cargo test"]) and never as one joined string.',
      'A run that was not executed (PREVIEW_ONLY or not confirmed) is not evidence; do not report it as a pass.',
      'Do not treat a skipped SDK check as verified: run the gate in a container (or report it unverified) instead.',
    ],
    parameters: Type.Object({
      image: Type.String({
        description: 'Container image reference to run, for example wkqco33/condev-python:3.12.',
      }),
      command: Type.Array(Type.String(), {
        description:
          'Command argv executed inside the container. Each element is passed verbatim as a separate argument without a shell.',
      }),
      workdir: Type.Optional(
        Type.String({
          description: 'Working directory inside the container. Defaults to the resolved hostPath.',
        }),
      ),
      hostPath: Type.Optional(
        Type.String({
          description:
            'Host directory mounted at the same path inside the container (-v hostPath:hostPath). Defaults to the current directory.',
        }),
      ),
      env: Type.Optional(
        Type.Array(Type.String(), {
          description:
            'Environment entries passed as separate -e arguments (KEY or KEY=VALUE). Values appear in the preview argv.',
        }),
      ),
      network: Type.Optional(Type.String({ description: 'Value for --network.' })),
      user: Type.Optional(Type.String({ description: 'Value for --user.' })),
      execute: Type.Optional(
        Type.Boolean({
          description: 'Actually run the container. Defaults to false (preview only).',
        }),
      ),
      timeoutSeconds: Type.Optional(Type.Integer({ minimum: 1, maximum: 7200 })),
      runtime: Type.Optional(
        Type.String({
          description:
            'Preferred runtime name: docker, podman, or nerdctl (resolved from PATH). Explicit paths are not accepted here; set the trusted PI_CONTAINER_RUNTIME environment variable to pin an executable. Defaults to auto-detection.',
        }),
      ),
    }),
    async execute(_id, params, signal, _update, ctx) {
      const started = Date.now();
      try {
        if (!params.execute) {
          // Preview deliberately performs filesystem lookup only: no process is
          // spawned, so the exact argv can be reviewed without side effects.
          const located = locateRuntimeBinary({ runtime: params.runtime });
          if (!located.available || !located.runtime || !located.binaryPath) {
            return text(
              runtimeUnavailableResult(
                ctx.cwd,
                started,
                unavailableRuntimeProbe(
                  located.runtime,
                  located.error ??
                    'No container runtime (docker, podman, nerdctl) was found on PATH.',
                  located.errorCode,
                ),
                { executed: false, command: null, image: params.image },
              ),
            );
          }
          const ref: RuntimeRef = {
            name: located.runtime,
            executable: located.binaryPath,
            cwd: ctx.cwd,
          };
          const command = buildRunCommand(ctx, ref, params);
          const argv = [command.executable, ...command.args];
          return text(
            result(ctx.cwd, started, {
              ok: false,
              summary: `container run preview generated (risk: ${command.risk ?? 'unknown'}); nothing was executed.`,
              data: { executed: false, command, argv, image: params.image },
              evidence: [{ kind: 'command_preview', ...command }],
              warnings: [
                warn(
                  'PREVIEW_ONLY',
                  `container run was not executed (risk: ${command.risk ?? 'unknown'}); no container was started.`,
                ),
              ],
              errors: [],
              suggestions: [
                {
                  message:
                    'Set execute=true to run the container command; a mutating container run requires interactive confirmation.',
                  confidence: 'high',
                },
              ],
              commands: [command],
              detail: {
                runtime: located.runtime,
                risk: command.risk ?? 'unknown',
                previewNoSpawn: true,
              },
            }),
          );
        }

        const probe = await probeRuntime({ cwd: ctx.cwd, signal, runtime: params.runtime });
        if (!probe.usable) {
          return text(
            runtimeUnavailableResult(ctx.cwd, started, probe, {
              executed: false,
              command: null,
              image: params.image,
            }),
          );
        }
        const ref = runtimeRefOf(probe, ctx.cwd);
        if (!ref) {
          return text(
            runtimeUnavailableResult(ctx.cwd, started, probe, {
              executed: false,
              command: null,
              image: params.image,
            }),
          );
        }
        const command = buildRunCommand(ctx, ref, params);
        const argv = [command.executable, ...command.args];

        const confirmed =
          typeof ctx.ui?.confirm === 'function'
            ? await ctx.ui.confirm('Run container command', formatArgv(argv)).catch(() => false)
            : false;
        if (!confirmed) {
          return text(
            result(ctx.cwd, started, {
              ok: false,
              summary: 'container run was cancelled or requires interactive confirmation.',
              data: { executed: false, command, argv, image: params.image },
              evidence: [{ kind: 'command_preview', ...command }],
              warnings: [
                warn(
                  'RUN_NOT_CONFIRMED',
                  'container run mutates local container state, so it runs only after interactive confirmation.',
                ),
              ],
              errors: [],
              suggestions: [
                {
                  message: 'Re-run and confirm the prompt to run the container.',
                  confidence: 'medium',
                },
              ],
              commands: [command],
              toolchain: probe.toolchain,
            }),
          );
        }

        const run = await runCommand(command.executable, command.args, {
          cwd: ctx.cwd,
          signal,
          timeoutMs: (params.timeoutSeconds ?? 300) * 1000,
          maxBytes: 2 * 1024 * 1024,
        });
        const stdoutTail = tailText(run.stdout);
        const stderrTail = tailText(run.stderr);
        const ok = !run.timedOut && !run.cancelled && run.code === 0;
        const truncated = run.truncated || stdoutTail.truncated || stderrTail.truncated;
        const warnings: Diagnostic[] = truncated
          ? [warn('OUTPUT_TRUNCATED', 'Run output was truncated; only the tail is reported.')]
          : [];
        const errors: Diagnostic[] = ok
          ? []
          : [
              {
                code: run.timedOut ? 'RUN_TIMEOUT' : run.cancelled ? 'RUN_CANCELLED' : 'RUN_FAILED',
                message: run.timedOut
                  ? 'container run exceeded the time limit and was terminated.'
                  : run.cancelled
                    ? 'container run was cancelled.'
                    : `container run failed with exit code ${run.code ?? 'unknown'}.`,
                severity: 'error',
              },
            ];
        return text(
          result(ctx.cwd, started, {
            ok,
            summary: ok
              ? `container run completed (exit 0) in ${run.durationMs}ms.`
              : (errors[0]?.message ?? 'container run failed.'),
            data: {
              executed: true,
              exitCode: run.code,
              timedOut: run.timedOut,
              cancelled: run.cancelled,
              durationMs: run.durationMs,
              truncated,
              stdoutTail: stdoutTail.text,
              stderrTail: stderrTail.text,
              command,
              argv,
              image: params.image,
              risk: command.risk,
            },
            evidence: [
              {
                kind: 'container_run',
                image: params.image,
                argv,
                exitCode: run.code,
                timedOut: run.timedOut,
                durationMs: run.durationMs,
                truncated,
                executed: true,
                risk: command.risk ?? null,
              },
            ],
            warnings,
            errors,
            suggestions: [],
            commands: [command],
            toolchain: probe.toolchain,
            truncated,
            detail: { runtime: probe.runtime, image: params.image, exitCode: run.code },
          }),
        );
      } catch (error) {
        return text(toolFailureFromError(ctx.cwd, started, error));
      }
    },
  });
}
