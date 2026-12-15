import { runCommand } from 'pi-helper-core';
import { Type } from 'typebox';
import { result, warn, type Diagnostic } from '../../src/core/result.ts';
import { imagesCommand } from '../../src/container/commands.ts';
import { filterImagesByPrefix, imageRef, parseImagesNdjson } from '../../src/container/images.ts';
import { probeRuntime, runtimeEvidence, runtimeRefOf } from '../../src/container/runtime.ts';
import { runtimeUnavailableResult, text, toolFailureFromError, type Pi } from './shared.ts';

export function registerImageTools(pi: Pi): void {
  pi.registerTool({
    name: 'container_images',
    label: 'Container Images',
    description:
      'List local container images (repository, tag, id, size, created) with an optional prefix filter, for example condev-rust or wkqco33/condev-. Read-only.',
    promptSnippet: 'List local container images',
    promptGuidelines: [
      'Use container_images to confirm a locally available image before container_run or container_gate; do not assume an image exists.',
      'Prefix filtering matches the repository, the full reference, or the repository basename (for example condev-rust matches wkqco33/condev-rust:stable).',
      'The prefix filter is passed as an argv element and is never interpolated into a shell string.',
      'Preview container_run and container_gate with execute=false before requesting execute=true; a locally present image does not verify a skipped SDK check.',
    ],
    parameters: Type.Object({
      prefix: Type.Optional(
        Type.String({
          description:
            'Only return images whose repository, reference, or last repository path segment starts with this prefix.',
        }),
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
              images: [],
              totalCount: 0,
              prefix: params.prefix ?? null,
            }),
          );
        }
        const ref = runtimeRefOf(probe, ctx.cwd);
        if (!ref) {
          return text(
            runtimeUnavailableResult(ctx.cwd, started, probe, {
              images: [],
              totalCount: 0,
              prefix: params.prefix ?? null,
            }),
          );
        }
        const command = imagesCommand(ref);
        const run = await runCommand(command.executable, command.args, {
          cwd: ctx.cwd,
          signal,
          timeoutMs: 15_000,
          maxBytes: 1024 * 1024,
        });
        const parsed = parseImagesNdjson(run.stdout);
        const images = params.prefix
          ? filterImagesByPrefix(parsed.images, params.prefix)
          : parsed.images;
        const baseOk = run.code === 0 && !run.timedOut && !run.cancelled;
        const unparseable = baseOk && parsed.images.length === 0 && parsed.skippedLines > 0;
        const ok = baseOk && !unparseable;
        const warnings: Diagnostic[] = [];
        if (parsed.skippedLines > 0 && !unparseable) {
          warnings.push(
            warn(
              'IMAGE_LINE_UNPARSED',
              `${parsed.skippedLines} image output line(s) could not be parsed.`,
            ),
          );
        }
        if (run.truncated) {
          warnings.push(warn('OUTPUT_TRUNCATED', 'Image listing output was truncated.'));
        }
        const errors: Diagnostic[] = !baseOk
          ? [
              {
                code: run.timedOut ? 'IMAGES_TIMEOUT' : 'IMAGES_FAILED',
                message: run.timedOut
                  ? 'container images exceeded the time limit and was terminated.'
                  : run.cancelled
                    ? 'container images was cancelled.'
                    : `container images failed with exit code ${run.code ?? 'unknown'}: ${(run.stderr.trim() || run.stdout.trim()).slice(0, 300)}`,
                severity: 'error',
              },
            ]
          : unparseable
            ? [
                {
                  code: 'IMAGE_LIST_UNPARSEABLE',
                  message:
                    'container images output could not be parsed; the image list is unknown, not an empty result.',
                  severity: 'error',
                },
              ]
            : [];
        const refs = images.map(imageRef);
        return text(
          result(ctx.cwd, started, {
            ok,
            summary: ok
              ? `${refs.length} image(s) listed${params.prefix ? ` matching "${params.prefix}"` : ''} (${parsed.images.length} local total).`
              : (errors[0]?.message ?? 'container images failed.'),
            data: {
              runtime: probe.runtime,
              version: probe.version,
              images: images.map((image) => ({ ...image, ref: imageRef(image) })),
              totalCount: parsed.images.length,
              skippedLines: parsed.skippedLines,
              unparseable,
              prefix: params.prefix ?? null,
              exitCode: run.code,
              timedOut: run.timedOut,
            },
            evidence: [
              runtimeEvidence(probe),
              {
                kind: 'container_images',
                runtime: probe.runtime,
                exitCode: run.code,
                prefix: params.prefix ?? null,
                totalCount: parsed.images.length,
                count: images.length,
                images: refs,
                skippedLines: parsed.skippedLines,
              },
            ],
            warnings,
            errors,
            suggestions: [],
            commands: [command],
            toolchain: probe.toolchain,
            truncated: run.truncated,
            detail: { runtime: probe.runtime },
          }),
        );
      } catch (error) {
        return text(toolFailureFromError(ctx.cwd, started, error));
      }
    },
  });
}
