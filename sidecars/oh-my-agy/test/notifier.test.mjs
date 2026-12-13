import test from 'node:test';
import assert from 'node:assert/strict';
import { NotificationService, buildNotificationCommand } from '../platform/notifier.mjs';

test('buildNotificationCommand builds safe env-based commands for macOS and Windows', () => {
  const mac = buildNotificationCommand({ platform: 'darwin', title: 'Blocked "test"', body: 'Run $(rm -rf)' });
  assert.equal(mac.bin, 'osascript');
  assert.equal(mac.envPatch.OMA_NOTIFY_TITLE, 'Blocked "test"');
  assert.equal(mac.envPatch.OMA_NOTIFY_BODY, 'Run $(rm -rf)');
  assert.equal(mac.args[1].includes('$(rm'), false);

  const win = buildNotificationCommand({ platform: 'win32', title: 'Done', body: 'Tests passed' });
  assert.equal(win.bin, 'powershell.exe');
  assert.equal(win.args.includes('-NoProfile'), true);
  assert.equal(win.envPatch.OMA_NOTIFY_BODY, 'Tests passed');

  assert.equal(buildNotificationCommand({ platform: 'linux', title: 'x', body: 'y' }), null);
});

test('NotificationService enforces mute toggle, per-conversation throttling, and safe error fallback', async () => {
  let fakeNow = 10_000;
  const calls = [];
  const svc = new NotificationService({
    platform: 'darwin',
    throttleMs: 5000,
    nowFn: () => fakeNow,
    runner: async (bin, args, envPatch) => {
      calls.push({ bin, args, envPatch });
    }
  });

  // Disabled suppresses notifications
  assert.equal(await svc.notify({ convId: 'c1', title: 'A', body: 'B', enabled: false }), false);
  assert.equal(calls.length, 0);

  // First enabled call delivers
  assert.equal(await svc.notify({ convId: 'c1', title: 'Approval', body: 'run_command', enabled: true }), true);
  assert.equal(calls.length, 1);

  // Throttled within 5000ms for same convId
  fakeNow += 2000;
  assert.equal(await svc.notify({ convId: 'c1', title: 'Approval', body: 'again', enabled: true }), false);

  // Independent convId is not throttled
  assert.equal(await svc.notify({ convId: 'c2', title: 'Done', body: 'finished', enabled: true }), true);
  assert.equal(calls.length, 2);

  // Throttle window expires after 5000ms
  fakeNow += 4000;
  assert.equal(await svc.notify({ convId: 'c1', title: 'Done', body: 'c1 finished', enabled: true }), true);
  assert.equal(calls.length, 3);

  // Failing runner never throws
  const broken = new NotificationService({
    platform: 'darwin',
    runner: async () => { throw new Error('permission denied'); }
  });
  assert.equal(await broken.notify({ convId: 'c9', title: 'T', body: 'B', enabled: true }), false);
});
