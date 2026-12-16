// Regression test cho iss-6ea81311:
// /api/machine/software/install phải chờ apt/dpkg lock (unattended-upgrade) và trả
// thông báo thân thiện + HTTP 409/400 thay vì lỗi thô 'Could not get lock ...'.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  APT_LOCK_FILES,
  APT_LOCK_TIMEOUT_SECONDS,
  createAptLockBusyError,
  friendlyAptLockMessage,
  isAptLockBusyError,
  isAptLockBusyText,
  isAptPackageCommand,
  toSoftwareInstallHttpResponse,
  waitForAptLocks,
  withAptLockTimeoutOptions
} from '../src/machine-setup.mjs';

const UNATTENDED_UPGRADE_STDERR = [
  'E: Could not get lock /var/lib/dpkg/lock-frontend - open (11: Resource temporarily unavailable)',
  'E: Unable to acquire the dpkg frontend lock (/var/lib/dpkg/lock-frontend), is another process using it?'
].join(' | ');

test('danh sách lock cần chờ gồm apt lists lock và dpkg lock-frontend', () => {
  assert.ok(APT_LOCK_FILES.includes('/var/lib/apt/lists/lock'));
  assert.ok(APT_LOCK_FILES.includes('/var/lib/dpkg/lock-frontend'));
  assert.equal(APT_LOCK_TIMEOUT_SECONDS, 60);
});

test('helper chung chèn -o DPkg::Lock::Timeout=60 vào lệnh apt-get', () => {
  const cmd = withAptLockTimeoutOptions('sudo apt-get install -y scrot xdotool xclip');
  assert.ok(cmd.includes('apt-get -o DPkg::Lock::Timeout=60 install'), cmd);
  assert.equal(withAptLockTimeoutOptions('sudo apt-get update'), 'sudo apt-get -o DPkg::Lock::Timeout=60 update');
  assert.equal(
    withAptLockTimeoutOptions('sudo apt-get install -y ./rustdesk.deb && sudo apt-get -f install'),
    'sudo apt-get -o DPkg::Lock::Timeout=60 install -y ./rustdesk.deb && sudo apt-get -o DPkg::Lock::Timeout=60 -f install'
  );
  // Không phá hỏng lệnh chỉ kiểm tra apt-get có tồn tại
  assert.equal(withAptLockTimeoutOptions('command -v apt-get >/dev/null 2>&1 && echo ok'), 'command -v apt-get >/dev/null 2>&1 && echo ok');
  // Idempotent
  assert.equal(withAptLockTimeoutOptions(cmd), cmd);
});

test('chỉ lệnh apt/dpkg mới đi qua helper chờ lock', () => {
  assert.equal(isAptPackageCommand('sudo apt-get install -y git curl'), true);
  assert.equal(isAptPackageCommand('apt-get update && apt-get install -y ./crossdesk.deb'), true);
  assert.equal(isAptPackageCommand('sudo dpkg -i ./crossdesk.deb'), true);
  assert.equal(isAptPackageCommand('ufw allow 48788/tcp'), false);
  assert.equal(isAptPackageCommand('gsettings set org.gnome.desktop.screensaver lock-enabled false'), false);
});

test('nhận diện lỗi apt/dpkg lock bận do unattended-upgrade', () => {
  assert.equal(isAptLockBusyText(UNATTENDED_UPGRADE_STDERR), true);
  assert.equal(isAptLockBusyText('E: Could not get lock /var/lib/apt/lists/lock - open (11: Resource temporarily unavailable)'), true);
  assert.equal(isAptLockBusyText('dpkg frontend is locked by another process'), true);
  assert.equal(isAptLockBusyText('E: Unable to locate package scrot'), false);
  assert.equal(isAptLockBusyText(''), false);
  assert.equal(isAptLockBusyError(new Error(UNATTENDED_UPGRADE_STDERR)), true);
  assert.equal(isAptLockBusyError(createAptLockBusyError('boom')), true);
  assert.equal(isAptLockBusyError(new Error('sudo: a password is required')), false);
});

test('lỗi lock là lỗi thân thiện, có status 409 và retryable', () => {
  const err = createAptLockBusyError(UNATTENDED_UPGRADE_STDERR);
  assert.equal(err.code, 'APT_LOCK_BUSY');
  assert.equal(err.status, 409);
  assert.equal(err.retryable, true);
  assert.equal(err.aptLockBusy, true);
  assert.ok(err.message.includes('apt/dpkg'));
  assert.ok(err.message.includes('unattended-upgrade'));
  assert.ok(err.message.includes('DPkg::Lock::Timeout=60'));
  assert.ok(friendlyAptLockMessage().length > 40);
});

test('waitForAptLocks chờ lock nhả rồi mới cho apt-get chạy', async () => {
  const calls = [];
  const sleeps = [];
  let probe = 0;
  const execImpl = async (bin, args) => {
    calls.push({ bin, args: String(args?.[1] || '') });
    probe += 1;
    return { stdout: probe <= 2 ? 'held' : '' };
  };
  const info = await waitForAptLocks({
    timeoutMs: 5000,
    platform: 'linux',
    execImpl,
    sleepImpl: async (ms) => { sleeps.push(ms); }
  });
  assert.equal(info.waited, true);
  assert.equal(info.locked, false);
  assert.ok(info.heldBy.includes('/var/lib/apt/lists/lock'), info.heldBy);
  assert.ok(sleeps.length >= 1, 'phải có ít nhất 1 lần chờ giữa các lần probe lock');
  assert.ok(calls.length >= 3);
  assert.equal(calls[0].bin, '/bin/sh');
  assert.ok(calls[0].args.includes('flock'));
});

test('waitForAptLocks không treo vô hạn khi lock vẫn bị giữ', async () => {
  const execImpl = async () => ({ stdout: 'held' });
  const started = Date.now();
  const info = await waitForAptLocks({ timeoutMs: 0, platform: 'linux', execImpl, sleepImpl: async () => {} });
  assert.equal(info.waited, true);
  assert.ok(info.heldBy.includes('/var/lib/apt/lists/lock'));
  assert.ok(Date.now() - started < 2000);
});

test('waitForAptLocks bỏ qua trên nền tảng không phải Linux', async () => {
  let called = 0;
  const info = await waitForAptLocks({
    platform: 'win32',
    execImpl: async () => { called += 1; return { stdout: 'held' }; }
  });
  assert.equal(called, 0);
  assert.equal(info.waited, false);
});

test('API map sang HTTP 409 khi apt lock bận và 400 khi thiếu sudo/lỗi cài', () => {
  const busy = toSoftwareInstallHttpResponse({ ok: false, aptLockBusy: true, error: friendlyAptLockMessage() });
  assert.equal(busy.status, 409);
  assert.equal(busy.body.ok, false);
  assert.equal(busy.body.retryable, true);
  assert.ok(busy.body.error.includes('apt/dpkg'));

  const sudo = toSoftwareInstallHttpResponse({ ok: false, needsSudoPassword: true, error: 'sudo: a password is required' });
  assert.equal(sudo.status, 400);
  assert.ok(String(sudo.body.error).toLowerCase().includes('sudo'));

  const fail = toSoftwareInstallHttpResponse({ ok: false, error: 'E: Unable to locate package scrot' });
  assert.equal(fail.status, 400);

  const ok = toSoftwareInstallHttpResponse({ ok: true, message: 'Đã cài xong!' });
  assert.equal(ok.status, 200);
});
