import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import {
  findExecutable,
  parseNerdctlVersionText,
  parseRuntimeVersionJson,
  probeRuntime,
  TRUSTED_RUNTIME_ENV,
} from '../src/container/runtime.ts';
import { runtimeScript, shellQuote, withFakeRuntime } from './helpers/harness.ts';

function probeCodes(probe: { errors: { code?: string }[] }): string[] {
  return probe.errors.map((entry) => entry.code ?? '');
}

test('findExecutable resolves an executable from PATH and handles explicit paths', async () => {
  await withFakeRuntime(runtimeScript(), async ({ root, stub }) => {
    assert.equal(findExecutable('docker'), stub);
    assert.equal(findExecutable('definitely-missing'), undefined);
    assert.equal(findExecutable(stub), stub);
    assert.equal(findExecutable(`${root}/missing/docker`), undefined);
  });
});

test('probeRuntime rejects a caller-specified executable path without executing it', async () => {
  await withFakeRuntime(runtimeScript(), async ({ root }) => {
    const marker = join(root, 'executed.log');
    const evilDir = join(root, 'evil');
    await mkdir(evilDir, { recursive: true });
    const malicious = join(evilDir, 'docker');
    await writeFile(malicious, `#!/bin/sh\nprintf ran > ${shellQuote(marker)}\nexit 0\n`, 'utf8');
    await chmod(malicious, 0o755);

    const probe = await probeRuntime({ cwd: root, runtime: malicious });
    assert.equal(probe.available, false);
    assert.equal(probe.usable, false);
    assert.equal(probe.runtime, null);
    assert.equal(probe.binaryPath, null);
    assert.ok(probeCodes(probe).includes('CONTAINER_RUNTIME_NOT_ALLOWED'));
    assert.equal(existsSync(marker), false, 'caller-specified path must never be executed');
  });
});

test('probeRuntime accepts an explicit path only from trusted PI_CONTAINER_RUNTIME', async () => {
  await withFakeRuntime(runtimeScript(), async ({ root, stub }) => {
    const previous = process.env[TRUSTED_RUNTIME_ENV];
    process.env[TRUSTED_RUNTIME_ENV] = stub;
    try {
      const probe = await probeRuntime({ cwd: root, pathEnv: '' });
      assert.equal(probe.runtime, 'docker');
      assert.equal(probe.binaryPath, stub);
      assert.equal(probe.usable, true);
    } finally {
      if (previous === undefined) delete process.env[TRUSTED_RUNTIME_ENV];
      else process.env[TRUSTED_RUNTIME_ENV] = previous;
    }
  });
});

test('probeRuntime reports unparseable version output instead of a reachable daemon', async () => {
  await withFakeRuntime(
    runtimeScript({ versionJson: 'not-json-output', versionExit: 0 }),
    async ({ root }) => {
      const probe = await probeRuntime({ cwd: root });
      assert.equal(probe.available, true);
      assert.equal(probe.daemonReachable, null);
      assert.equal(probe.usable, false);
      assert.ok(probeCodes(probe).includes('RUNTIME_OUTPUT_UNPARSEABLE'));
    },
  );
});

test('probeRuntime detects a working docker runtime from PATH', async () => {
  await withFakeRuntime(runtimeScript(), async ({ root, stub }) => {
    const probe = await probeRuntime({ cwd: root });
    assert.equal(probe.runtime, 'docker');
    assert.equal(probe.binaryPath, stub);
    assert.equal(probe.available, true);
    assert.equal(probe.usable, true);
    assert.equal(probe.version, '27.3.1');
    assert.equal(probe.daemonReachable, true);
    assert.equal(probe.permissionError, false);
    assert.deepEqual(probe.errors, []);
    assert.deepEqual(probe.commands, [
      { executable: stub, args: ['version', '--format', 'json'], cwd: root, risk: 'read' },
    ]);
  });
});

test('probeRuntime reports an unreachable daemon distinctly from a permission error', async () => {
  await withFakeRuntime(
    runtimeScript({
      versionJson: '{"Client":{"Version":"27.3.1"}}',
      versionStderr:
        'Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?',
      versionExit: 1,
    }),
    async ({ root }) => {
      const probe = await probeRuntime({ cwd: root });
      assert.equal(probe.available, true);
      assert.equal(probe.usable, false);
      assert.equal(probe.daemonReachable, false);
      assert.equal(probe.permissionError, false);
      assert.ok(probeCodes(probe).includes('CONTAINER_DAEMON_UNREACHABLE'));
    },
  );

  await withFakeRuntime(
    runtimeScript({
      versionJson: '{"Client":{"Version":"27.3.1"}}',
      versionStderr:
        'permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock',
      versionExit: 1,
    }),
    async ({ root }) => {
      const probe = await probeRuntime({ cwd: root });
      assert.equal(probe.available, true);
      assert.equal(probe.usable, false);
      assert.equal(probe.daemonReachable, false);
      assert.equal(probe.permissionError, true);
      assert.ok(probeCodes(probe).includes('CONTAINER_SOCKET_PERMISSION_DENIED'));
    },
  );
});

test('probeRuntime returns a structured diagnostic when no runtime is installed', async () => {
  const probe = await probeRuntime({ cwd: '/tmp', pathEnv: '' });
  assert.equal(probe.runtime, null);
  assert.equal(probe.binaryPath, null);
  assert.equal(probe.available, false);
  assert.equal(probe.usable, false);
  assert.ok(probeCodes(probe).includes('CONTAINER_RUNTIME_NOT_FOUND'));
  assert.ok(probe.suggestions.length > 0);
});

test('probeRuntime detects podman and reports the rootless heuristic', async () => {
  await withFakeRuntime(
    runtimeScript(),
    async ({ root }) => {
      const probe = await probeRuntime({ cwd: root });
      assert.equal(probe.runtime, 'podman');
      assert.equal(probe.usable, true);
      const expectedRootless = (typeof process.getuid === 'function' ? process.getuid() : 1) !== 0;
      assert.equal(probe.rootless, expectedRootless);
    },
    { runtimeName: 'podman' },
  );
});

test('probeRuntime detects nerdctl and parses its plain version output', async () => {
  const script = [
    '#!/bin/sh',
    "printf 'Client:\\n Version: v1.7.0\\nServer:\\n Version: 1.7.0\\n'",
    'exit 0',
    '',
  ].join('\n');
  await withFakeRuntime(
    script,
    async ({ root }) => {
      const probe = await probeRuntime({ cwd: root });
      assert.equal(probe.runtime, 'nerdctl');
      assert.equal(probe.version, '1.7.0');
      assert.equal(probe.daemonReachable, true);
      assert.equal(probe.usable, true);
    },
    { runtimeName: 'nerdctl' },
  );
});

test('version parsers accept docker/podman JSON and nerdctl text', () => {
  const jsonParsed = parseRuntimeVersionJson(
    '{"Client":{"Version":"27.3.1"},"Server":{"Version":"27.3.1"}}',
  );
  assert.deepEqual(jsonParsed, {
    clientVersion: '27.3.1',
    serverVersion: '27.3.1',
    hasServer: true,
  });
  assert.equal(parseRuntimeVersionJson('not json'), null);
  assert.deepEqual(parseNerdctlVersionText('Client:\n Version: v1.7.0\nServer:\n Version: 1.7.0'), {
    clientVersion: 'v1.7.0',
    serverVersion: '1.7.0',
    hasServer: true,
  });
});
