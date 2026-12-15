import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifyContainerCommand,
  containerRisk,
  isReadOnlySubcommand,
} from '../src/container/risk.ts';

test('containerRisk marks version/info/images/inspect/ps/logs as read-only', () => {
  for (const subcommand of ['version', 'info', 'images', 'inspect', 'ps', 'logs']) {
    assert.equal(
      containerRisk(['docker', subcommand]),
      'read',
      `docker ${subcommand} must be read-only`,
    );
    assert.equal(isReadOnlySubcommand(subcommand), true);
  }
});

test('containerRisk marks run/exec/rm/stop/kill/build/pull/push/start/restart/compose as mutating', () => {
  for (const subcommand of [
    'run',
    'exec',
    'rm',
    'stop',
    'kill',
    'build',
    'pull',
    'push',
    'start',
    'restart',
    'compose',
  ]) {
    assert.equal(
      containerRisk(['docker', subcommand, 'target']),
      'mutating',
      `docker ${subcommand} must be mutating`,
    );
  }
});

test('containerRisk handles parent commands and unknown subcommands conservatively', () => {
  assert.equal(containerRisk(['docker', 'image', 'ls']), 'read');
  assert.equal(containerRisk(['docker', 'image', 'rm', 'sha256:abcd']), 'irreversible');
  assert.equal(containerRisk(['docker', 'system', 'prune', '-af']), 'irreversible');
  assert.equal(containerRisk(['docker', 'container', 'rm', 'app']), 'mutating');
  assert.equal(containerRisk(['docker', 'container', 'ls']), 'read');
  assert.equal(containerRisk(['docker', 'mystery']), 'mutating');
  assert.equal(containerRisk(['docker', '--version']), 'read');
});

test('classifyContainerCommand integrates the adapter rules with core classification', () => {
  assert.equal(classifyContainerCommand('docker images --format json').risk, 'read');
  assert.equal(classifyContainerCommand('docker logs --tail 20 app').risk, 'read');
  assert.equal(classifyContainerCommand('docker run --rm alpine true').risk, 'mutating');
  assert.equal(classifyContainerCommand('podman compose up -d').risk, 'mutating');
  assert.equal(classifyContainerCommand('nerdctl exec app sh').risk, 'mutating');
  assert.equal(classifyContainerCommand('docker system prune -af').risk, 'irreversible');
  assert.equal(classifyContainerCommand('sudo docker run --rm alpine true').risk, 'mutating');
});

test('quoted data is not mistaken for a mutating container command', () => {
  assert.equal(classifyContainerCommand('echo "docker run --rm alpine"').risk, 'read');
});
