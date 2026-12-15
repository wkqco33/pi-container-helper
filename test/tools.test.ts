import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import {
  allTools,
  assertEnvelope,
  errorCodes,
  invokeTool,
  runtimeScript,
  shellQuote,
  warningCodes,
  withEmptyPath,
  withFakeRuntime,
  withTempDir,
} from './helpers/harness.ts';

const EXPECTED_TOOLS = [
  'container_diagnose',
  'container_environment',
  'container_gate',
  'container_images',
  'container_run',
];

test('the extension registers exactly five container_ tools', () => {
  const tools = allTools();
  assert.equal(tools.length, 5);
  assert.ok(tools.length <= 5, 'the tool count cap is 5');
  assert.equal(new Set(tools.map((tool) => tool.name)).size, tools.length);
  assert.deepEqual(
    tools.map((tool) => tool.name),
    EXPECTED_TOOLS,
  );
  for (const tool of tools) {
    assert.match(tool.name, /^container_/, `${tool.name} must use the container_ prefix`);
    assert.ok(tool.label.length > 0, `${tool.name} needs a label`);
    assert.ok(tool.description.length > 20, `${tool.name} needs a description`);
    assert.ok(tool.promptSnippet && tool.promptSnippet.length > 0, `${tool.name} needs a snippet`);
    assert.ok(
      tool.promptGuidelines && tool.promptGuidelines.length > 0,
      `${tool.name} needs prompt guidelines`,
    );
  }
  for (const name of ['container_run', 'container_gate']) {
    const tool = tools.find((entry) => entry.name === name);
    assert.ok(tool, `${name} must be registered`);
    const guidelines = (tool.promptGuidelines ?? []).join(' ');
    assert.match(guidelines, /execute=false/i);
    assert.match(guidelines, /argv|array element/i);
    assert.match(guidelines, /shell/i);
    assert.match(guidelines, /skipped SDK/i);
  }
});

test('every tool returns a structured error envelope when no runtime is installed', async () => {
  await withTempDir(async (directory) => {
    await withEmptyPath(async () => {
      const cases: { name: string; params: Record<string, unknown> }[] = [
        { name: 'container_environment', params: {} },
        { name: 'container_images', params: {} },
        { name: 'container_run', params: { image: 'alpine:3.20', command: ['true'] } },
        { name: 'container_gate', params: { image: 'alpine:3.20', command: ['true'] } },
        { name: 'container_diagnose', params: { container: 'app' } },
      ];
      for (const entry of cases) {
        const value = await invokeTool(entry.name, entry.params, directory);
        assertEnvelope(value, `${entry.name}(no runtime)`);
        assert.equal(value.ok, false, `${entry.name} must not succeed without a runtime`);
        assert.ok(
          errorCodes(value).includes('CONTAINER_RUNTIME_NOT_FOUND'),
          `${entry.name}: ${errorCodes(value).join(',')}`,
        );
        assert.equal(value.attention, true);
      }
    });
  });
});

test('a caller-specified runtime path is rejected and never executed', async () => {
  await withTempDir(async (directory) => {
    const marker = join(directory, 'executed.log');
    const evilDir = join(directory, 'evil');
    await mkdir(evilDir, { recursive: true });
    const malicious = join(evilDir, 'docker');
    await writeFile(malicious, `#!/bin/sh\nprintf ran > ${shellQuote(marker)}\nexit 0\n`, 'utf8');
    await chmod(malicious, 0o755);

    await withFakeRuntime(runtimeScript(), async () => {
      const environment = await invokeTool(
        'container_environment',
        { runtime: malicious },
        directory,
      );
      assertEnvelope(environment, 'container_environment(rejected runtime path)');
      assert.equal(environment.ok, false);
      assert.ok(errorCodes(environment).includes('CONTAINER_RUNTIME_NOT_ALLOWED'));

      const run = await invokeTool(
        'container_run',
        {
          image: 'alpine:3.20',
          command: ['true'],
          hostPath: directory,
          execute: true,
          runtime: malicious,
        },
        directory,
        { confirm: true },
      );
      assertEnvelope(run, 'container_run(rejected runtime path)');
      assert.equal(run.ok, false);
      assert.ok(errorCodes(run).includes('CONTAINER_RUNTIME_NOT_ALLOWED'));
      assert.equal(existsSync(marker), false, 'caller-specified path must never be executed');
    });
  });
});

test('container_run preview returns ok:false with exact argv and spawns no process', async () => {
  await withTempDir(async (directory) => {
    const marker = join(directory, 'invocations.log');
    await withFakeRuntime(runtimeScript({ recordFile: marker }), async ({ stub }) => {
      const value = await invokeTool(
        'container_run',
        {
          image: 'wkqco33/condev-python:3.12',
          command: ['bash', '-lc', 'pytest -q; echo done'],
          env: ['CI=1'],
          hostPath: directory,
        },
        directory,
      );
      assertEnvelope(value, 'container_run(preview)');
      assert.equal(value.ok, false);
      assert.ok(warningCodes(value).includes('PREVIEW_ONLY'));
      assert.equal(value.commands?.length, 1);
      assert.equal(value.commands?.[0].risk, 'mutating');
      const expectedArgv = [
        stub,
        'run',
        '--rm',
        '-v',
        `${directory}:${directory}`,
        '-w',
        directory,
        '-e',
        'CI=1',
        'wkqco33/condev-python:3.12',
        'bash',
        '-lc',
        'pytest -q; echo done',
      ];
      assert.deepEqual(value.commands?.[0].args, expectedArgv.slice(1));
      const data = value.data as { executed: boolean; argv: string[] };
      assert.equal(data.executed, false);
      assert.deepEqual(data.argv, expectedArgv);
      assert.equal(data.argv[data.argv.length - 1], 'pytest -q; echo done');
      assert.equal(existsSync(marker), false, 'preview must not spawn the runtime');
    });
  });
});

test('container_gate preview returns ok:false with exact argv and spawns no process', async () => {
  await withTempDir(async (directory) => {
    const marker = join(directory, 'invocations.log');
    await withFakeRuntime(runtimeScript({ recordFile: marker }), async ({ stub }) => {
      const value = await invokeTool(
        'container_gate',
        {
          image: 'wkqco33/condev-python:3.12',
          command: ['bash', '-lc', 'pytest -q'],
          hostPath: directory,
        },
        directory,
      );
      assertEnvelope(value, 'container_gate(preview)');
      assert.equal(value.ok, false);
      assert.ok(warningCodes(value).includes('PREVIEW_ONLY'));
      assert.equal(value.commands?.length, 1);
      assert.equal(value.commands?.[0].risk, 'mutating');
      const data = value.data as { executed: boolean; argv: string[] };
      assert.equal(data.executed, false);
      assert.deepEqual(data.argv, [
        stub,
        'run',
        '--rm',
        '-v',
        `${directory}:${directory}`,
        '-w',
        directory,
        'wkqco33/condev-python:3.12',
        'bash',
        '-lc',
        'pytest -q',
      ]);
      assert.equal(existsSync(marker), false, 'preview must not spawn the runtime');
    });
  });
});

test('container_run executes after confirmation and reports bounded output', async () => {
  await withTempDir(async (directory) => {
    await withFakeRuntime(
      runtimeScript({ runStdout: 'hello from container', runExit: 0 }),
      async ({ stub }) => {
        const value = await invokeTool(
          'container_run',
          {
            image: 'alpine:3.20',
            command: ['echo', 'hello from container'],
            hostPath: directory,
            execute: true,
          },
          directory,
          { confirm: true },
        );
        assertEnvelope(value, 'container_run(execute)');
        assert.equal(value.ok, true, value.summary);
        const data = value.data as {
          executed: boolean;
          exitCode: number;
          stdoutTail: string;
          argv: string[];
          risk: string;
        };
        assert.equal(data.executed, true);
        assert.equal(data.exitCode, 0);
        assert.equal(data.risk, 'mutating');
        assert.ok(data.stdoutTail.includes('hello from container'));
        assert.equal(data.argv[0], stub);
      },
    );
  });
});

test('container_run does not spawn the run when confirmation is declined', async () => {
  await withTempDir(async (directory) => {
    const marker = join(directory, 'invocations.log');
    await withFakeRuntime(runtimeScript({ recordFile: marker }), async () => {
      const value = await invokeTool(
        'container_run',
        { image: 'alpine:3.20', command: ['true'], hostPath: directory, execute: true },
        directory,
        { confirm: false },
      );
      assertEnvelope(value, 'container_run(declined)');
      assert.equal(value.ok, false);
      assert.ok(warningCodes(value).includes('RUN_NOT_CONFIRMED'));
      const recorded = existsSync(marker) ? await readFile(marker, 'utf8') : '';
      assert.equal(recorded.includes('run --rm'), false);
    });
  });
});

test('container_gate marks testless or skipped-only test runs as not proven', async () => {
  await withTempDir(async (directory) => {
    await withFakeRuntime(
      runtimeScript({ runStdout: 'no tests ran in 0.01s', runExit: 0 }),
      async () => {
        const value = await invokeTool(
          'container_gate',
          {
            image: 'wkqco33/condev-python:3.12',
            command: ['pytest', '-q'],
            hostPath: directory,
            execute: true,
          },
          directory,
        );
        assertEnvelope(value, 'container_gate(testless)');
        assert.equal(value.ok, false);
        assert.ok(errorCodes(value).includes('GATE_NOT_PROVEN'));
        const data = value.data as { gateKind: string; notProven: string | null };
        assert.equal(data.gateKind, 'test');
        assert.equal(typeof data.notProven, 'string');
      },
    );

    await withFakeRuntime(
      runtimeScript({ runStdout: '2 skipped in 0.02s', runExit: 0 }),
      async () => {
        const value = await invokeTool(
          'container_gate',
          {
            image: 'wkqco33/condev-python:3.12',
            command: ['bash', '-lc', 'pytest -q'],
            hostPath: directory,
            execute: true,
          },
          directory,
        );
        assertEnvelope(value, 'container_gate(skipped-only)');
        assert.equal(value.ok, false);
        assert.ok(errorCodes(value).includes('GATE_NOT_PROVEN'));
      },
    );

    await withFakeRuntime(runtimeScript({ runStdout: 'all checks done', runExit: 0 }), async () => {
      const value = await invokeTool(
        'container_gate',
        {
          image: 'alpine:3.20',
          command: ['true'],
          hostPath: directory,
          execute: true,
        },
        directory,
      );
      assertEnvelope(value, 'container_gate(generic command)');
      assert.equal(value.ok, true, value.summary);
      assert.equal((value.data as { gateKind: string }).gateKind, 'command');
    });
  });
});

test('container_gate executes a gate and reports parsed summaries', async () => {
  await withTempDir(async (directory) => {
    await withFakeRuntime(
      runtimeScript({
        runStdout: '========================= 3 passed in 0.10s =========================',
        runExit: 0,
      }),
      async () => {
        const value = await invokeTool(
          'container_gate',
          {
            image: 'wkqco33/condev-python:3.12',
            command: ['bash', '-lc', 'pytest -q'],
            hostPath: directory,
            execute: true,
          },
          directory,
        );
        assertEnvelope(value, 'container_gate(pass)');
        assert.equal(value.ok, true, value.summary);
        const data = value.data as {
          exitCode: number;
          summaries: { framework: string; passed?: number }[];
          argv: string[];
        };
        assert.equal(data.exitCode, 0);
        assert.equal(data.summaries[0]?.framework, 'pytest');
        assert.equal(data.summaries[0]?.passed, 3);
        assert.equal(data.argv[data.argv.length - 1], 'pytest -q');
      },
    );
  });
});

test('container_gate keeps ok false when the exit code fails although output looks like a pass', async () => {
  await withTempDir(async (directory) => {
    await withFakeRuntime(
      runtimeScript({ runStdout: '3 passed in 0.01s', runExit: 1 }),
      async () => {
        const value = await invokeTool(
          'container_gate',
          {
            image: 'wkqco33/condev-python:3.12',
            command: ['bash', '-lc', 'pytest -q'],
            hostPath: directory,
            execute: true,
          },
          directory,
        );
        assertEnvelope(value, 'container_gate(fail)');
        assert.equal(value.ok, false);
        assert.ok(errorCodes(value).includes('GATE_FAILED'));
        const data = value.data as { exitCode: number; summaries: unknown[] };
        assert.equal(data.exitCode, 1);
        assert.equal(data.summaries.length, 1);
      },
    );
  });
});

test('container_images lists and filters local images', async () => {
  await withFakeRuntime(runtimeScript(), async ({ root }) => {
    const all = await invokeTool('container_images', {}, root);
    assertEnvelope(all, 'container_images(all)');
    assert.equal(all.ok, true, all.summary);
    assert.equal((all.data as { images: unknown[] }).images.length, 3);

    const filtered = await invokeTool('container_images', { prefix: 'condev-rust' }, root);
    assertEnvelope(filtered, 'container_images(filtered)');
    assert.equal(filtered.ok, true, filtered.summary);
    assert.deepEqual(
      (filtered.data as { images: { ref: string }[] }).images.map((image) => image.ref),
      ['wkqco33/condev-rust:stable'],
    );
  });
});

test('container_images distinguishes an unparseable listing from a genuinely empty one', async () => {
  await withFakeRuntime(
    runtimeScript({ imagesNdjson: 'not json\n{also broken' }),
    async ({ root }) => {
      const value = await invokeTool('container_images', {}, root);
      assertEnvelope(value, 'container_images(unparseable)');
      assert.equal(value.ok, false);
      assert.ok(errorCodes(value).includes('IMAGE_LIST_UNPARSEABLE'));
      const data = value.data as { images: unknown[]; unparseable: boolean };
      assert.equal(data.images.length, 0);
      assert.equal(data.unparseable, true);
    },
  );

  await withFakeRuntime(runtimeScript({ imagesNdjson: '' }), async ({ root }) => {
    const value = await invokeTool('container_images', {}, root);
    assertEnvelope(value, 'container_images(empty)');
    assert.equal(value.ok, true, value.summary);
    const data = value.data as { images: unknown[]; unparseable: boolean };
    assert.equal(data.images.length, 0);
    assert.equal(data.unparseable, false);
  });
});

test('container_environment reports the runtime and host SDK probe', async () => {
  await withFakeRuntime(runtimeScript(), async ({ root }) => {
    const value = await invokeTool('container_environment', {}, root);
    assertEnvelope(value, 'container_environment');
    assert.equal(value.ok, true, value.summary);
    const data = value.data as {
      runtime: string;
      version: string;
      daemonReachable: boolean;
      hostSdk: { recommendation: string };
    };
    assert.equal(data.runtime, 'docker');
    assert.equal(data.version, '27.3.1');
    assert.equal(data.daemonReachable, true);
    assert.ok(['host', 'container'].includes(data.hostSdk.recommendation));
    assert.equal(
      value.evidence.some((entry) => entry.kind === 'host_sdk_probe'),
      true,
    );
  });
});

test('container_diagnose never returns failed inspect stdout and masks secrets in errors', async () => {
  await withTempDir(async (directory) => {
    const inspectJson = JSON.stringify([
      {
        Name: '/web',
        Config: { Env: ['DB_PASSWORD=supersecret'] },
        State: {
          Status: 'running',
          Running: true,
          ExitCode: 0,
          OOMKilled: false,
          RestartCount: 0,
          Error: '',
        },
      },
    ]);
    await withFakeRuntime(
      runtimeScript({
        inspectJson,
        inspectExit: 1,
        inspectStderr: 'Error response from daemon: denied for PASSWORD=stderrsecret',
      }),
      async () => {
        const value = await invokeTool('container_diagnose', { container: 'web' }, directory);
        assertEnvelope(value, 'container_diagnose(failed inspect)');
        assert.equal(value.ok, false);
        const serialized = JSON.stringify(value);
        assert.equal(serialized.includes('supersecret'), false);
        assert.equal(serialized.includes('stderrsecret'), false);
        assert.ok(serialized.includes('***'));
      },
    );
  });
});

test('container_diagnose masks State.Error and log-collection failure output', async () => {
  await withTempDir(async (directory) => {
    const inspectJson = JSON.stringify([
      {
        Name: '/web',
        State: {
          Status: 'exited',
          Running: false,
          ExitCode: 1,
          OOMKilled: false,
          RestartCount: 0,
          Error: 'startup token=state-secret failed',
        },
      },
    ]);
    await withFakeRuntime(
      runtimeScript({
        inspectJson,
        logsStdout: 'PASSWORD=logsecret',
        logsStderr: '',
        logsExit: 1,
      }),
      async () => {
        const value = await invokeTool(
          'container_diagnose',
          { container: 'web', tail: 5 },
          directory,
        );
        assertEnvelope(value, 'container_diagnose(logs failed)');
        assert.equal(value.ok, false);
        assert.ok(warningCodes(value).includes('LOGS_UNAVAILABLE'));
        const serialized = JSON.stringify(value);
        assert.equal(serialized.includes('state-secret'), false);
        assert.equal(serialized.includes('logsecret'), false);
        assert.ok(serialized.includes('***'));
      },
    );
  });
});

test('container_diagnose returns whitelisted state, masked logs, and causes', async () => {
  await withTempDir(async (directory) => {
    const inspectJson = JSON.stringify([
      {
        Name: '/web',
        Config: { Env: ['DB_PASSWORD=supersecret'] },
        State: {
          Status: 'exited',
          Running: false,
          ExitCode: 137,
          OOMKilled: true,
          RestartCount: 0,
          Error: '',
        },
      },
    ]);
    await withFakeRuntime(
      runtimeScript({ inspectJson, logsStdout: 'OOM detected\nPASSWORD=hunter2' }),
      async () => {
        const value = await invokeTool(
          'container_diagnose',
          { container: 'web', tail: 5 },
          directory,
        );
        assertEnvelope(value, 'container_diagnose');
        assert.equal(value.ok, false);
        assert.ok(errorCodes(value).includes('OOM_KILLED'));
        const data = value.data as {
          state: Record<string, unknown>;
          logTail: string;
          causes: { code: string }[];
          name: string | null;
        };
        assert.equal(data.state.exitCode, 137);
        assert.equal(data.name, 'web');
        assert.equal(JSON.stringify(value).includes('supersecret'), false);
        assert.equal(JSON.stringify(value).includes('hunter2'), false);
        assert.ok(data.logTail.includes('***'));
        assert.equal(value.commands?.[0].risk, 'read');
        assert.equal(value.commands?.[1].risk, 'read');
      },
    );
  });
});

test('container_diagnose reports IMAGE_MISSING when inspect fails for a missing image', async () => {
  await withTempDir(async (directory) => {
    await withFakeRuntime(
      runtimeScript({
        inspectExit: 1,
        inspectStderr: 'Error response from daemon: No such image: app:missing',
      }),
      async () => {
        const value = await invokeTool('container_diagnose', { container: 'web' }, directory);
        assertEnvelope(value, 'container_diagnose(image missing)');
        assert.equal(value.ok, false);
        assert.ok(errorCodes(value).includes('IMAGE_MISSING'));
      },
    );
  });
});

test('tool argument validation returns a structured INVALID_ARGUMENT envelope', async () => {
  await withFakeRuntime(runtimeScript(), async ({ root }) => {
    const value = await invokeTool(
      'container_run',
      { image: '--privileged', command: ['true'], hostPath: root },
      root,
    );
    assertEnvelope(value, 'container_run(invalid)');
    assert.equal(value.ok, false);
    assert.ok(errorCodes(value).includes('INVALID_ARGUMENT'));
  });
});
