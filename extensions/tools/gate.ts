import { resolve } from 'node:path';
import { runCommand } from 'pi-helper-core';
import { Type } from 'typebox';
import { result, warn, type Diagnostic } from '../../src/core/result.ts';
import { containerRunCommand, formatArgv } from '../../src/container/commands.ts';
import { evaluateGateRun } from '../../src/container/gate.ts';
import {
  locateRuntimeBinary,
  probeRuntime,
  runtimeRefOf,
  unavailableRuntimeProbe,
  type RuntimeRef,
} from '../../src/container/runtime.ts';
import { runtimeUnavailableResult, text, toolFailureFromError, type Pi } from './shared.ts';

function buildGateCommand(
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

export function registerGateTools(pi: Pi): void {
  pi.registerTool({
    name: 'container_gate',
    label: 'Container Gate',
    description:
      'Preview or run a validation-bundle style gate command inside a container and return structured evidence (image ref, argv, exit code, duration, truncation, bounded tails, parsed pass/fail summary markers). A generic command gate uses exit code as evidence; a test-shaped gate additionally requires parsed passing evidence (passed > 0, failed == 0), so testless, skipped-only, or unparseable test runs are not proven. Execution needs execute=true and interactive confirmation.',
    promptSnippet: 'Preview or confirm a containerized validation gate',
    promptGuidelines: [
      'Use container_gate with execute=false first to review the exact argv; the preview does not spawn a process.',
      'Never interpolate user input into a shell string: pass each command argument as its own array element in command (for example ["bash", "-lc", "pytest -q"]) and never as one joined string.',
      'ok is true only when the gate was executed with exit code 0; a preview, a cancelled confirmation, or a timeout is not a pass.',
      'Summary markers for pytest/cargo/colcon/go test/ctest are reported when present, and a test-shaped gate also requires parsed passing evidence (passed > 0, failed == 0); unparsed, testless, or skipped-only output never turns a run into a pass.',
      'Do not treat a skipped SDK check as verified: run the gate in a container or report it as unverified.',
    ],
    parameters: Type.Object({
      image: Type.String({
        description:
          'Container image reference used for the gate, for example wkqco33/condev-python:3.12.',
      }),
      command: Type.Array(Type.String(), {
        description:
          'Gate command argv executed inside the container. Each element is passed verbatim as a separate argument without a shell.',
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
        Type.Boolean({ description: 'Actually run the gate. Defaults to false (preview only).' }),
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
          const command = buildGateCommand(ctx, ref, params);
          const argv = [command.executable, ...command.args];
          return text(
            result(ctx.cwd, started, {
              ok: false,
              summary: `container gate preview generated (risk: ${command.risk ?? 'unknown'}); nothing was executed.`,
              data: { executed: false, image: params.image, imageRef: params.image, argv, command },
              evidence: [{ kind: 'command_preview', ...command }],
              warnings: [
                warn(
                  'PREVIEW_ONLY',
                  `container gate was not executed (risk: ${command.risk ?? 'unknown'}); no process was spawned and the gate is not verified.`,
                ),
              ],
              errors: [],
              suggestions: [
                {
                  message:
                    'Set execute=true to run the gate; a mutating container run requires interactive confirmation.',
                  confidence: 'high',
                },
              ],
              commands: [command],
              detail: {
                runtime: located.runtime,
                image: params.image,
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
        const command = buildGateCommand(ctx, ref, params);
        const argv = [command.executable, ...command.args];

        const confirmed =
          typeof ctx.ui?.confirm === 'function'
            ? await ctx.ui.confirm('Run container gate', formatArgv(argv)).catch(() => false)
            : false;
        if (!confirmed) {
          return text(
            result(ctx.cwd, started, {
              ok: false,
              summary: 'container gate was cancelled or requires interactive confirmation.',
              data: { executed: false, image: params.image, imageRef: params.image, argv, command },
              evidence: [{ kind: 'command_preview', ...command }],
              warnings: [
                warn(
                  'GATE_NOT_CONFIRMED',
                  'container gate mutates local container state, so it runs only after interactive confirmation.',
                ),
              ],
              errors: [],
              suggestions: [
                {
                  message: 'Re-run and confirm the prompt to execute the gate.',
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
          timeoutMs: (params.timeoutSeconds ?? 1800) * 1000,
          maxBytes: 4 * 1024 * 1024,
        });
        const evaluation = evaluateGateRun({
          imageRef: params.image,
          argv,
          commandArgs: params.command,
          executed: true,
          run,
        });
        const ok = evaluation.ok;
        const warnings: Diagnostic[] = evaluation.truncated
          ? [
              warn(
                'OUTPUT_TRUNCATED',
                'Gate output was truncated; only bounded tails are reported.',
              ),
            ]
          : [];
        const errors: Diagnostic[] = ok
          ? []
          : [
              {
                code: run.timedOut
                  ? 'GATE_TIMEOUT'
                  : run.cancelled
                    ? 'GATE_CANCELLED'
                    : evaluation.notProven
                      ? 'GATE_NOT_PROVEN'
                      : 'GATE_FAILED',
                message: run.timedOut
                  ? 'container gate exceeded the time limit and was terminated.'
                  : run.cancelled
                    ? 'container gate was cancelled.'
                    : (evaluation.notProven ??
                      `container gate exited with code ${run.code ?? 'unknown'}.`),
                severity: 'error',
              },
            ];

        return text(
          result(ctx.cwd, started, {
            ok,
            summary: ok
              ? `container gate passed (exit 0) in ${evaluation.durationMs}ms.`
              : (errors[0]?.message ?? 'container gate failed.'),
            data: {
              executed: true,
              image: params.image,
              imageRef: params.image,
              argv,
              exitCode: evaluation.exitCode,
              timedOut: evaluation.timedOut,
              cancelled: evaluation.cancelled,
              durationMs: evaluation.durationMs,
              truncated: evaluation.truncated,
              stdoutTail: evaluation.stdoutTail,
              stderrTail: evaluation.stderrTail,
              stdoutTailTruncated: evaluation.stdoutTailTruncated,
              stderrTailTruncated: evaluation.stderrTailTruncated,
              summaries: evaluation.summaries,
              gateKind: evaluation.gateKind,
              notProven: evaluation.notProven,
              risk: command.risk,
              command,
            },
            evidence: [
              {
                kind: 'container_gate',
                image: params.image,
                imageRef: params.image,
                argv,
                exitCode: evaluation.exitCode,
                timedOut: evaluation.timedOut,
                durationMs: evaluation.durationMs,
                truncated: evaluation.truncated,
                executed: true,
                risk: command.risk ?? null,
                summaries: evaluation.summaries,
                gateKind: evaluation.gateKind,
                notProven: evaluation.notProven,
              },
            ],
            warnings,
            errors,
            suggestions: [],
            commands: [command],
            toolchain: probe.toolchain,
            truncated: evaluation.truncated,
            detail: {
              runtime: probe.runtime,
              image: params.image,
              exitCode: evaluation.exitCode,
              summaryCount: evaluation.summaries.length,
              gateKind: evaluation.gateKind,
              notProven: evaluation.notProven,
            },
          }),
        );
      } catch (error) {
        return text(toolFailureFromError(ctx.cwd, started, error));
      }
    },
  });
}
