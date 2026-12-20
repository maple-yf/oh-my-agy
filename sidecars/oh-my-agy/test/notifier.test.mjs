import test from 'node:test';
import assert from 'node:assert/strict';
import { NotificationService, buildNotificationCommand } from '../platform/notifier.mjs';

test('macOS leaves completion and approval notifications to Antigravity', async () => {
  const calls = [];
  const svc = new NotificationService({
    platform: 'darwin',
    runner: async (...args) => calls.push(args)
  });
  for (const [convId, title] of [['a', '回合已完成'], ['b', '等待工具审批']]) {
    assert.equal(await svc.notify({ convId, title, body: '同名中文会话 ✅' }), false);
  }
  assert.deepEqual(calls, []);
});

test('Windows keeps notification text out of the PowerShell script', () => {
  const win = buildNotificationCommand({ platform: 'win32', title: '完成 "test"', body: '中文 $(test) ✅' });
  assert.equal(win.bin, 'powershell.exe');
  assert.equal(win.args.includes('-NoProfile'), true);
  assert.equal(win.envPatch.OMA_NOTIFY_TITLE, '完成 "test"');
  assert.equal(win.envPatch.OMA_NOTIFY_BODY, '中文 $(test) ✅');
  assert.equal(win.args.join(' ').includes('$(test)'), false);

  assert.equal(buildNotificationCommand({ platform: 'linux', title: 'x', body: 'y' }), null);
});

test('NotificationService enforces mute toggle, per-conversation throttling, and safe error fallback', async () => {
  let fakeNow = 10_000;
  const calls = [];
  const svc = new NotificationService({
    platform: 'win32',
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
    platform: 'win32',
    runner: async () => { throw new Error('permission denied'); }
  });
  assert.equal(await broken.notify({ convId: 'c9', title: 'T', body: 'B', enabled: true }), false);
});
