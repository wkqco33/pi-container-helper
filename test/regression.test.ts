import assert from 'node:assert/strict';
import test from 'node:test';
import { assertEnvelope, containerRuntimeAvailable, invokeTool } from './helpers/harness.ts';

const hasRuntime = await containerRuntimeAvailable();
const runtimeTest = { skip: hasRuntime ? false : 'no usable container runtime available' };

test('container_environment reports a working real container runtime', runtimeTest, async () => {
  const value = await invokeTool('container_environment', {}, process.cwd());
  assertEnvelope(value, 'container_environment(real)');
  assert.equal(value.ok, true, value.summary);
  const data = value.data as { runtime: string | null; daemonReachable: boolean };
  assert.ok(data.runtime);
  assert.equal(data.daemonReachable, true);
});

test('container_images lists images through the real runtime', runtimeTest, async () => {
  const value = await invokeTool('container_images', {}, process.cwd());
  assertEnvelope(value, 'container_images(real)');
  assert.equal(value.ok, true, value.summary);
});
