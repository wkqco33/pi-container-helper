import { Type } from 'typebox';
import { result, type Diagnostic } from '../../src/core/result.ts';
import { probeRuntime, runtimeEvidence } from '../../src/container/runtime.ts';
import { probeHostSdks } from '../../src/container/sdk-probe.ts';
import { text, toolFailureFromError, type Pi } from './shared.ts';

export function registerEnvironmentTools(pi: Pi): void {
  pi.registerTool({
    name: 'container_environment',
    label: 'Container Environment',
    description:
      'Inspect the container runtime (docker, podman, nerdctl), daemon reachability, socket permission errors, rootless mode where cheap, and host SDK availability (uv, uvx, cargo, go, colcon, npm, python3). Read-only.',
    promptSnippet: 'Inspect the container runtime and host SDKs',
    promptGuidelines: [
      'Use container_environment before deciding between a host gate and a container gate.',
      'A missing host SDK does not make a skipped SDK check verified: run the gate in a container with container_gate instead of reporting it as passed.',
      'When the daemon is unreachable or the socket permission is denied, report the gate as unverified rather than retrying blindly.',
      'Runtime selections are restricted to docker/podman/nerdctl names resolved from PATH; only the trusted PI_CONTAINER_RUNTIME environment variable may pin an explicit executable path.',
      'Preview container_run and container_gate with execute=false before requesting execute=true.',
    ],
    parameters: Type.Object({
      runtime: Type.Optional(
        Type.String({
          description:
            'Preferred runtime name: docker, podman, or nerdctl (resolved from PATH). Explicit paths are not accepted here; set the trusted PI_CONTAINER_RUNTIME environment variable to pin an executable. Defaults to auto-detection in that order.',
        }),
      ),
    }),
    async execute(_id, params, signal, _update, ctx) {
      const started = Date.now();
      try {
        const probe = await probeRuntime({ cwd: ctx.cwd, signal, runtime: params.runtime });
        const sdk = probeHostSdks();
        const warnings: Diagnostic[] = [...probe.warnings];
        if (sdk.missing.length > 0) {
          warnings.push({
            code: 'HOST_SDKS_MISSING',
            message: `Host SDKs not found on PATH: ${sdk.missing.join(', ')}. Run gates that need them in a container instead of installing on the host.`,
            severity: 'info',
          });
        }
        const ok = probe.usable;
        const summary = ok
          ? `${probe.runtime} ${probe.version ?? 'unknown'} · daemon reachable · host SDKs ${sdk.detected.length}/${sdk.tools.length} detected`
          : (probe.errors[0]?.message ?? 'No usable container runtime is available.');

        return text(
          result(ctx.cwd, started, {
            ok,
            summary,
            data: {
              detected: probe.available,
              runtime: probe.runtime,
              binaryPath: probe.binaryPath,
              version: probe.version,
              daemonReachable: probe.daemonReachable,
              permissionError: probe.permissionError,
              rootless: probe.rootless,
              hostSdk: {
                tools: sdk.tools,
                detected: sdk.detected,
                missing: sdk.missing,
                recommendation: sdk.recommendation,
                message: sdk.message,
              },
              recommendation:
                sdk.recommendation === 'container'
                  ? 'Prefer host toolchains for SDKs that are available; run gates for missing SDKs in a container with container_gate.'
                  : 'Host SDKs are available; prefer host toolchains for gates unless isolation is requested.',
            },
            evidence: [
              runtimeEvidence(probe),
              {
                kind: 'host_sdk_probe',
                detection: 'filesystem',
                detected: sdk.detected,
                missing: sdk.missing,
              },
            ],
            warnings,
            errors: probe.errors,
            suggestions: probe.suggestions,
            commands: probe.commands,
            toolchain: probe.toolchain,
            detail: { runtime: probe.runtime, available: probe.available, usable: probe.usable },
          }),
        );
      } catch (error) {
        return text(toolFailureFromError(ctx.cwd, started, error));
      }
    },
  });
}
