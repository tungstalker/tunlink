import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const appSrc = readFileSync(resolve(here, '..', 'public', 'app.js'), 'utf8');

const START = '// __SOFTWARE_INSTALL_HELPERS_START__';
const END = '// __SOFTWARE_INSTALL_HELPERS_END__';

function loadHelpers() {
  const s = appSrc.indexOf(START);
  const e = appSrc.indexOf(END);
  assert.ok(s >= 0, 'Thiếu marker START helper trong public/app.js');
  assert.ok(e > s, 'Thiếu marker END helper trong public/app.js');
  const ctx = vm.createContext({});
  vm.runInContext(appSrc.slice(s, e + END.length), ctx);
  assert.ok(ctx.__TunlinkSoftwareInstallHelpers, 'Helper chưa được export ra globalThis');
  return ctx.__TunlinkSoftwareInstallHelpers;
}

const REAL_ERROR = `Command failed: sudo -n /bin/bash -c curl -fsSL https://tailscale.com/install.sh | sh
+ mkdir -p --mode=0755 /usr/share/keyrings
+ apt-get update
E: Could not get lock /var/lib/apt/lists/lock. It is held by process 13880 (apt-get)
E: Unable to lock directory /var/lib/apt/lists/`;

test('isAptLockBusyError nhận diện đúng lỗi apt/dpkg lock', () => {
  const h = loadHelpers();
  assert.equal(h.isAptLockBusyError({ error: REAL_ERROR }), true);
  assert.equal(
    h.isAptLockBusyError({ error: 'E: Could not open lock file /var/lib/dpkg/lock-frontend - open (11: Resource temporarily unavailable)' }),
    true
  );
  assert.equal(h.isAptLockBusyError({ error: 'curl: (7) Failed to connect to pkgs.tailscale.com port 443' }), false);
  assert.equal(h.isAptLockBusyError({}), false);
});

test('friendlySoftwareInstallError trả thông báo dễ hiểu, không lộ stack 500', () => {
  const h = loadHelpers();
  const msg = h.friendlySoftwareInstallError({ error: REAL_ERROR });
  assert.ok(!/Command failed/.test(msg), 'Không được trả nguyên văn lệnh shell thất bại');
  assert.match(msg, /apt|dpkg/i);
  assert.ok(h.friendlySoftwareInstallError({}).length > 0);
});

test('triggerMachineSoftwareInstall có retry backoff và giữ mật khẩu sudo', () => {
  const fnStart = appSrc.indexOf('async function triggerMachineSoftwareInstall(');
  assert.ok(fnStart >= 0, 'Không tìm thấy triggerMachineSoftwareInstall');
  const body = appSrc.slice(fnStart, fnStart + 5000);
  assert.match(body, /APT_LOCK_RETRY_DELAYS_MS/);
  assert.match(body, /isAptLockBusyError\(data\)/);
  assert.match(body, /doPost\(sudoPassword\)/);
  assert.match(body, /friendlySoftwareInstallError\(data\)/);
});
