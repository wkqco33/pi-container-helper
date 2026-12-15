import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { HOST_SDK_TOOLS, probeHostSdks } from '../src/container/sdk-probe.ts';

async function withSdkDir(
  names: string[],
  run: (directory: string) => void | Promise<void>,
): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), 'pi-container-sdk-'));
  const bin = join(directory, 'bin');
  await mkdir(bin, { recursive: true });
  try {
    for (const name of names) {
      const file = join(bin, name);
      await writeFile(file, '#!/bin/sh\nexit 0\n', 'utf8');
      await chmod(file, 0o755);
    }
    await run(bin);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test('probeHostSdks reports detected and missing SDKs from PATH lookup', async () => {
  await withSdkDir(['cargo', 'go', 'python3'], (bin) => {
    const probe = probeHostSdks(bin);
    assert.equal(probe.tools.length, HOST_SDK_TOOLS.length);
    assert.deepEqual(probe.detected, ['cargo', 'go', 'python3']);
    assert.deepEqual(probe.missing, ['uv', 'uvx', 'colcon', 'npm']);
    assert.equal(probe.recommendation, 'container');
    assert.ok(probe.message.includes('uv'));
    const cargo = probe.tools.find((entry) => entry.name === 'cargo');
    assert.equal(cargo?.detected, true);
    assert.equal(cargo?.path, join(bin, 'cargo'));
  });
});

test('probeHostSdks recommends host when every probed SDK is on PATH', async () => {
  await withSdkDir([...HOST_SDK_TOOLS], (bin) => {
    const probe = probeHostSdks(bin);
    assert.deepEqual(probe.missing, []);
    assert.deepEqual(probe.detected, [...HOST_SDK_TOOLS]);
    assert.equal(probe.recommendation, 'host');
  });
});

test('probeHostSdks ignores non-executable files', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pi-container-sdk-'));
  try {
    const bin = join(directory, 'bin');
    await mkdir(bin, { recursive: true });
    await writeFile(join(bin, 'uv'), '#!/bin/sh\nexit 0\n', 'utf8');
    const probe = probeHostSdks(bin);
    assert.equal(probe.missing.includes('uv'), true);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
