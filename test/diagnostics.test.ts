import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifyContainerState,
  combineLogTail,
  maskSecrets,
  parseInspectOutput,
  type ContainerState,
} from '../src/container/diagnostics.ts';

function state(overrides: Partial<ContainerState> = {}): ContainerState {
  return {
    status: 'running',
    running: true,
    exitCode: 0,
    oomKilled: false,
    restartCount: 0,
    healthStatus: 'healthy',
    error: '',
    ...overrides,
  };
}

test('parseInspectOutput extracts only whitelisted State fields and never Config.Env', () => {
  const raw = JSON.stringify([
    {
      Name: '/web',
      Config: {
        Image: 'app:latest',
        Env: ['DB_PASSWORD=supersecret', 'API_TOKEN=tok-123'],
      },
      State: {
        Status: 'exited',
        Running: false,
        ExitCode: 137,
        OOMKilled: true,
        RestartCount: 2,
        Health: { Status: 'unhealthy' },
        Error: 'oom kill',
      },
    },
  ]);
  const parsed = parseInspectOutput(raw);
  assert.equal(parsed.found, true);
  assert.equal(parsed.name, 'web');
  assert.deepEqual(parsed.state, {
    status: 'exited',
    running: false,
    exitCode: 137,
    oomKilled: true,
    restartCount: 2,
    healthStatus: 'unhealthy',
    error: 'oom kill',
  });
  assert.deepEqual(Object.keys(parsed.state ?? {}).sort(), [
    'error',
    'exitCode',
    'healthStatus',
    'oomKilled',
    'restartCount',
    'running',
    'status',
  ]);
  const serialized = JSON.stringify(parsed);
  assert.equal(serialized.includes('supersecret'), false);
  assert.equal(serialized.includes('DB_PASSWORD'), false);
  assert.equal(serialized.includes('API_TOKEN'), false);
});

test('parseInspectOutput reports invalid and empty output as not found', () => {
  assert.equal(parseInspectOutput('').found, false);
  const invalid = parseInspectOutput('not json');
  assert.equal(invalid.found, false);
  assert.equal(typeof invalid.parseError, 'string');
  assert.equal(parseInspectOutput('[]').found, false);
});

test('parseInspectOutput masks secrets in State.Error', () => {
  const raw = JSON.stringify([
    {
      Name: '/web',
      State: {
        Status: 'exited',
        Running: false,
        ExitCode: 1,
        OOMKilled: false,
        RestartCount: 0,
        Error: 'failed to start with PASSWORD=hunter2 and token: abc123',
      },
    },
  ]);
  const parsed = parseInspectOutput(raw);
  assert.equal(parsed.found, true);
  assert.equal(parsed.state?.error?.includes('hunter2'), false);
  assert.equal(parsed.state?.error?.includes('abc123'), false);
  assert.ok(parsed.state?.error?.includes('***'));
});

test('classifyContainerState detects OOM_KILLED and does not double-report NONZERO_EXIT', () => {
  const causes = classifyContainerState(
    state({ status: 'exited', running: false, exitCode: 137, oomKilled: true, healthStatus: null }),
  );
  const codes = causes.map((cause) => cause.code);
  assert.ok(codes.includes('OOM_KILLED'));
  assert.equal(codes.includes('NONZERO_EXIT'), false);
  assert.equal(codes.includes('NO_ISSUE_DETECTED'), false);
});

test('classifyContainerState detects NONZERO_EXIT', () => {
  const causes = classifyContainerState(
    state({ status: 'exited', running: false, exitCode: 1, healthStatus: null }),
  );
  assert.deepEqual(
    causes.map((cause) => cause.code),
    ['NONZERO_EXIT'],
  );
});

test('classifyContainerState detects RESTART_LOOP from status and restart count', () => {
  const restarting = classifyContainerState(state({ status: 'restarting' }));
  assert.ok(restarting.some((cause) => cause.code === 'RESTART_LOOP'));

  const manyRestarts = classifyContainerState(state({ restartCount: 5 }));
  assert.ok(manyRestarts.some((cause) => cause.code === 'RESTART_LOOP'));

  const occasional = classifyContainerState(state({ restartCount: 1 }));
  assert.equal(
    occasional.some((cause) => cause.code === 'RESTART_LOOP'),
    false,
  );
});

test('classifyContainerState detects HEALTHCHECK_FAILING', () => {
  const causes = classifyContainerState(state({ healthStatus: 'unhealthy' }));
  assert.deepEqual(
    causes.map((cause) => cause.code),
    ['HEALTHCHECK_FAILING'],
  );
});

test('classifyContainerState detects IMAGE_MISSING from State.Error and inspect errors', () => {
  const fromState = classifyContainerState(
    state({ status: 'created', error: 'No such image: wkqco33/condev-go:missing' }),
  );
  assert.ok(fromState.some((cause) => cause.code === 'IMAGE_MISSING'));

  const fromInspect = classifyContainerState(null, {
    inspectError: 'pull access denied for missing-image, repository does not exist',
  });
  assert.ok(fromInspect.some((cause) => cause.code === 'IMAGE_MISSING'));
});

test('classifyContainerState detects STUCK_TERMINATING from dead/removing status', () => {
  const dead = classifyContainerState(state({ status: 'dead', running: false, exitCode: 1 }));
  assert.ok(dead.some((cause) => cause.code === 'STUCK_TERMINATING'));
  const removing = classifyContainerState(state({ status: 'removing' }));
  assert.ok(removing.some((cause) => cause.code === 'STUCK_TERMINATING'));
});

test('classifyContainerState reports NO_ISSUE_DETECTED only for a healthy inspected state', () => {
  const healthy = classifyContainerState(state());
  assert.deepEqual(healthy, [
    {
      code: 'NO_ISSUE_DETECTED',
      severity: 'info',
      message: 'No failing container state condition was detected.',
    },
  ]);
  assert.deepEqual(classifyContainerState(null, { inspectError: 'No such container: app' }), []);
});

test('combineLogTail keeps the last lines and masks likely secrets', () => {
  const tail = combineLogTail(
    ['PASSWORD=hunter2', 'API_TOKEN=abc123', 'line three', 'line four'].join('\n'),
    'Authorization: Bearer xyz.123',
    3,
  );
  assert.equal(tail.includes('hunter2'), false);
  assert.equal(tail.includes('abc123'), false);
  assert.equal(tail.includes('xyz.123'), false);
  assert.ok(tail.includes('***'));
  assert.ok(tail.includes('line four'));
  assert.equal(tail.split('\n').length, 3);

  assert.equal(combineLogTail('a\nb\nc', '', 0), '');
  assert.equal(combineLogTail('', '', 10), '');
});

test('combineLogTail masks secrets before truncating the character bound', () => {
  // The secret's key straddles the 8000-character tail boundary; masking after
  // truncation would cut the key off and leave the value visible.
  const line = `${'a'.repeat(195)}PASSWORD=hunter2${'b'.repeat(7989)}`;
  const tail = combineLogTail(line, '', 10);
  assert.equal(tail.includes('hunter2'), false);
  assert.ok(tail.includes('***'));
});

test('maskSecrets keeps non-secret text intact', () => {
  assert.equal(maskSecrets('compiling crate foo'), 'compiling crate foo');
  assert.equal(maskSecrets('token: abcdef'), 'token: ***');
});
