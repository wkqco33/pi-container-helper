import { runCommand } from 'pi-helper-core';
import { Type } from 'typebox';
import {
  result,
  warn,
  type CommandPreview,
  type Diagnostic,
  type Suggestion,
} from '../../src/core/result.ts';
import { inspectCommand, logsCommand } from '../../src/container/commands.ts';
import {
  classifyContainerState,
  combineLogTail,
  maskAndTruncate,
  parseInspectOutput,
  type ContainerState,
} from '../../src/container/diagnostics.ts';
import { probeRuntime, runtimeEvidence, runtimeRefOf } from '../../src/container/runtime.ts';
import { runtimeUnavailableResult, text, toolFailureFromError, type Pi } from './shared.ts';

function suggestionsFor(codes: string[]): Suggestion[] {
  const suggestions: Suggestion[] = [];
  for (const code of codes) {
    switch (code) {
      case 'OOM_KILLED':
        suggestions.push({
          message: 'Raise the container memory limit or reduce the workload memory footprint.',
          confidence: 'high',
        });
        break;
      case 'NONZERO_EXIT':
        suggestions.push({
          message:
            'Read the log tail and rerun the failing command to reproduce the non-zero exit.',
          confidence: 'medium',
        });
        break;
      case 'RESTART_LOOP':
        suggestions.push({
          message:
            'Check the restart policy and the log tail; fix the startup command or configuration before restarting.',
          confidence: 'medium',
        });
        break;
      case 'HEALTHCHECK_FAILING':
        suggestions.push({
          message:
            'Review the container healthcheck command and the log tail for the failing probe.',
          confidence: 'medium',
        });
        break;
      case 'IMAGE_MISSING':
        suggestions.push({
          message: 'Pull or build the container image before starting the container.',
          confidence: 'high',
        });
        break;
      case 'STUCK_TERMINATING':
        suggestions.push({
          message:
            'The container is stuck terminating; propose removing it explicitly after confirmation instead of forcing removal automatically.',
          confidence: 'medium',
        });
        break;
      default:
        break;
    }
  }
  return suggestions;
}

export function registerDiagnoseTools(pi: Pi): void {
  pi.registerTool({
    name: 'container_diagnose',
    label: 'Container Diagnose',
    description:
      'Diagnose a local container: whitelisted inspect state (status, exit code, OOMKilled, restart count, health, error), bounded log tail with secret masking, and likely cause classification. Read-only.',
    promptSnippet: 'Diagnose a local container state and log tail',
    promptGuidelines: [
      'Use container_diagnose for container state questions instead of reading raw docker inspect output; Config.Env is never returned.',
      'container_diagnose is read-only: never restart, stop, or remove containers in this call; propose a state-mutating command separately when diagnosis calls for it.',
      'Treat a cause code as a diagnosis, not proof of the fix; verify with a rerun after changing configuration.',
      'The container name is passed as a single argv element, never interpolated into a shell string.',
      'Diagnosis never verifies a skipped SDK check; run the gate in a container with container_gate or report it as unverified.',
    ],
    parameters: Type.Object({
      container: Type.String({ description: 'Container name or id to inspect.' }),
      tail: Type.Optional(
        Type.Integer({
          minimum: 0,
          maximum: 1000,
          description: 'Number of recent log lines to capture (default 50).',
        }),
      ),
      includeLogs: Type.Optional(
        Type.Boolean({ description: 'Collect the masked log tail. Defaults to true.' }),
      ),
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
        const probe = await probeRuntime({ cwd: ctx.cwd, signal, runtime: params.runtime });
        if (!probe.usable) {
          return text(
            runtimeUnavailableResult(ctx.cwd, started, probe, {
              container: params.container,
              inspected: false,
              state: null,
              causes: [],
            }),
          );
        }
        const ref = runtimeRefOf(probe, ctx.cwd);
        if (!ref) {
          return text(
            runtimeUnavailableResult(ctx.cwd, started, probe, {
              container: params.container,
              inspected: false,
              state: null,
              causes: [],
            }),
          );
        }

        const inspect = inspectCommand(ref, params.container);
        const commands: CommandPreview[] = [inspect];
        const inspectRun = await runCommand(inspect.executable, inspect.args, {
          cwd: ctx.cwd,
          signal,
          timeoutMs: 15_000,
          maxBytes: 512 * 1024,
        });

        let inspected = false;
        let state: ContainerState | null = null;
        let name: string | null = null;
        let inspectError: string | undefined;
        if (inspectRun.timedOut) {
          inspectError = 'container inspect exceeded the time limit.';
        } else if (inspectRun.cancelled) {
          inspectError = 'container inspect was cancelled.';
        } else if (inspectRun.code !== 0) {
          // Never echo failed inspect stdout: it can contain Config.Env secrets.
          const stderr = inspectRun.stderr.trim();
          inspectError =
            (stderr ? maskAndTruncate(stderr, 500) : '') ||
            `container inspect exited with code ${inspectRun.code ?? 'unknown'}.`;
        } else {
          const parsed = parseInspectOutput(inspectRun.stdout);
          if (parsed.found && parsed.state) {
            inspected = true;
            state = parsed.state;
            name = parsed.name;
          } else {
            inspectError =
              parsed.parseError ?? 'inspect output did not include a container State object.';
          }
        }

        const warnings: Diagnostic[] = [];
        let logTail = '';
        let logLines = 0;
        let logExitCode: number | null = null;
        let logCommand: CommandPreview | undefined;
        const includeLogs = params.includeLogs ?? true;
        if (includeLogs && inspected) {
          const tailLines = params.tail ?? 50;
          logCommand = logsCommand(ref, params.container, tailLines);
          commands.push(logCommand);
          const logsRun = await runCommand(logCommand.executable, logCommand.args, {
            cwd: ctx.cwd,
            signal,
            timeoutMs: 15_000,
            maxBytes: 512 * 1024,
          });
          logExitCode = logsRun.code;
          if (logsRun.timedOut || logsRun.cancelled || logsRun.code !== 0) {
            const detail = logsRun.timedOut
              ? 'exceeded the time limit'
              : logsRun.cancelled
                ? 'was cancelled'
                : maskAndTruncate(logsRun.stderr.trim() || logsRun.stdout.trim(), 300) ||
                  `exit code ${logsRun.code ?? 'unknown'}`;
            warnings.push(
              warn('LOGS_UNAVAILABLE', `container logs could not be collected: ${detail}`),
            );
          } else {
            logTail = combineLogTail(logsRun.stdout, logsRun.stderr, tailLines);
            logLines = logTail ? logTail.split('\n').length : 0;
          }
        }

        const causes = classifyContainerState(state, { inspectError, logs: logTail });
        const issueCauses = causes.filter((cause) => cause.code !== 'NO_ISSUE_DETECTED');
        const errors: Diagnostic[] = [];
        if (!inspected) {
          const imageMissing = issueCauses.find((cause) => cause.code === 'IMAGE_MISSING');
          const notFound = /no such (?:container|object)|not found/i.test(inspectError ?? '');
          if (imageMissing) {
            errors.push({
              code: 'IMAGE_MISSING',
              message: `${imageMissing.message} ${inspectError ?? ''}`.trim(),
              severity: 'error',
            });
          } else {
            errors.push({
              code: notFound ? 'CONTAINER_NOT_FOUND' : 'INSPECT_FAILED',
              message: inspectError ?? 'container inspection failed.',
              severity: 'error',
            });
          }
        } else {
          for (const cause of issueCauses) {
            errors.push({ code: cause.code, message: cause.message, severity: 'error' });
          }
        }
        const ok = inspected && issueCauses.length === 0;
        const summary = ok
          ? `container ${params.container} looks healthy (${state?.status ?? 'unknown'}${state?.healthStatus ? `, health ${state.healthStatus}` : ''}).`
          : inspected
            ? `container ${params.container} issues: ${issueCauses.map((cause) => cause.code).join(', ')}.`
            : `container ${params.container} could not be inspected: ${errors[0]?.message ?? 'unknown error'}`;

        return text(
          result(ctx.cwd, started, {
            ok,
            summary,
            data: {
              container: params.container,
              runtime: probe.runtime,
              inspected,
              name,
              state,
              causes,
              logTail,
              logLines,
              logExitCode,
            },
            evidence: [
              runtimeEvidence(probe),
              {
                kind: 'container_inspect',
                container: params.container,
                inspected,
                name,
                state,
                error: inspectError ?? null,
                exitCode: inspectRun.code,
              },
              ...(logCommand
                ? [
                    {
                      kind: 'container_logs',
                      container: params.container,
                      exitCode: logExitCode,
                      lines: logLines,
                      tail: logTail,
                    },
                  ]
                : []),
            ],
            warnings,
            errors,
            suggestions: suggestionsFor(issueCauses.map((cause) => cause.code)),
            commands,
            toolchain: probe.toolchain,
            detail: {
              runtime: probe.runtime,
              container: params.container,
              inspected,
              causeCodes: causes.map((cause) => cause.code),
            },
          }),
        );
      } catch (error) {
        return text(toolFailureFromError(ctx.cwd, started, error));
      }
    },
  });
}
