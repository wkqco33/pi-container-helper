/**
 * End-to-end pass over a real container runtime.
 *
 *     npm run test:e2e
 */
import { assertEnvelope, containerRuntimeAvailable, invokeTool } from '../helpers/harness.ts';

async function main(): Promise<void> {
  if (!(await containerRuntimeAvailable())) {
    console.log('SKIP  no usable container runtime available; nothing to verify end to end.');
    return;
  }
  const environment = await invokeTool('container_environment', {}, process.cwd());
  assertEnvelope(environment, 'container_environment');
  console.log(
    `${environment.ok ? 'PASS' : 'FAIL'}  container_environment\n      ${environment.summary}`,
  );
  const images = await invokeTool('container_images', {}, process.cwd());
  assertEnvelope(images, 'container_images');
  console.log(`${images.ok ? 'PASS' : 'FAIL'}  container_images\n      ${images.summary}`);
  if (!environment.ok || !images.ok) process.exitCode = 1;
}

await main();
