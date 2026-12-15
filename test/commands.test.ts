import assert from 'node:assert/strict';
import test from 'node:test';
import {
  containerRunCommand,
  formatArgv,
  imagesCommand,
  infoCommand,
  inspectCommand,
  logsCommand,
  versionCommand,
} from '../src/container/commands.ts';
import type { RuntimeRef } from '../src/container/runtime.ts';

const runtime: RuntimeRef = {
  name: 'docker',
  executable: '/usr/bin/docker',
  cwd: '/work/project',
};

test('read-only argv builders use exact flags and risk read', () => {
  assert.deepEqual(versionCommand(runtime), {
    executable: '/usr/bin/docker',
    args: ['version', '--format', 'json'],
    cwd: '/work/project',
    risk: 'read',
  });
  assert.deepEqual(infoCommand(runtime).args, ['info', '--format', 'json']);
  assert.deepEqual(imagesCommand(runtime).args, ['images', '--format', '{{json .}}']);
  assert.deepEqual(inspectCommand(runtime, 'app').args, ['inspect', 'app']);
  assert.deepEqual(logsCommand(runtime, 'app', 25).args, ['logs', '--tail', '25', 'app']);
  assert.equal(imagesCommand(runtime).risk, 'read');
  assert.equal(inspectCommand(runtime, 'app').risk, 'read');
});

test('nerdctl version uses plain output', () => {
  assert.deepEqual(versionCommand({ ...runtime, name: 'nerdctl' }).args, ['version']);
});

test('containerRunCommand builds the run argv and keeps a command argument as one element', () => {
  const command = containerRunCommand(runtime, {
    image: 'wkqco33/condev-python:3.12',
    hostPath: '/work/project',
    workdir: '/work/project',
    commandArgs: ['bash', '-lc', 'pytest -q; echo done'],
    env: ['CI=1', 'PYTHONUNBUFFERED=1'],
    network: 'none',
    user: '1000:1000',
  });
  assert.equal(command.executable, '/usr/bin/docker');
  assert.deepEqual(command.args, [
    'run',
    '--rm',
    '-v',
    '/work/project:/work/project',
    '-w',
    '/work/project',
    '-e',
    'CI=1',
    '-e',
    'PYTHONUNBUFFERED=1',
    '--network',
    'none',
    '--user',
    '1000:1000',
    'wkqco33/condev-python:3.12',
    'bash',
    '-lc',
    'pytest -q; echo done',
  ]);
  assert.equal(command.args[command.args.length - 1], 'pytest -q; echo done');
  assert.equal(command.args.filter((entry) => entry.includes(';')).length, 1);
  assert.equal(command.risk, 'mutating');
});

test('containerRunCommand keeps mutating risk when a container argument looks like a safe flag', () => {
  const command = containerRunCommand(runtime, {
    image: 'alpine:3.20',
    hostPath: '/w',
    workdir: '/w',
    commandArgs: ['--check'],
  });
  assert.equal(command.risk, 'mutating');
  assert.equal(command.args[command.args.length - 1], '--check');
});

test('containerRunCommand omits optional flags when not provided', () => {
  const command = containerRunCommand(runtime, {
    image: 'alpine:3.20',
    hostPath: '/w',
    workdir: '/w',
    commandArgs: ['echo', 'hi'],
  });
  assert.deepEqual(command.args, [
    'run',
    '--rm',
    '-v',
    '/w:/w',
    '-w',
    '/w',
    'alpine:3.20',
    'echo',
    'hi',
  ]);
});

test('argv builders reject values that could be parsed as runtime options', () => {
  assert.throws(
    () =>
      containerRunCommand(runtime, {
        image: '--privileged',
        hostPath: '/w',
        workdir: '/w',
        commandArgs: ['true'],
      }),
    RangeError,
  );
  assert.throws(
    () =>
      containerRunCommand(runtime, {
        image: 'alpine',
        hostPath: '/w',
        workdir: '/w',
        commandArgs: ['true'],
        env: [''],
      }),
    RangeError,
  );
  assert.throws(
    () =>
      containerRunCommand(runtime, {
        image: 'alpine',
        hostPath: '/w:ro',
        workdir: '/w',
        commandArgs: ['true'],
      }),
    RangeError,
  );
  assert.throws(() => inspectCommand(runtime, '--help'), RangeError);
  assert.throws(() => logsCommand(runtime, 'app', -1), RangeError);
});

test('formatArgv quotes arguments containing whitespace or separators', () => {
  assert.equal(
    formatArgv(['docker', 'run', 'alpine', 'echo hi; rm -rf /']),
    "docker run alpine 'echo hi; rm -rf /'",
  );
});
