import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HelpRequestManager, buildHelpVerifier } from '../src/help-requests.mjs';
import { isAllowedPortalSlotApiPath } from '../src/slots.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'help-'));

test('help request lifecycle: pending -> missing info blocks -> verify fail -> verify ok -> done tab', async () => {
  let aiOk = false;
  const verifier = buildHelpVerifier({ callAi: async () => ({ reply: `{"ok":${aiOk},"reason":"r"}` }) });
  const m = new HelpRequestManager({ dataDir: tmp(), verifier });
  const it = m.create({ title: 'Nhập OTP Gmail', needs: [{ key: 'otp', label: 'OTP', secret: true }], dedupeKey: 'k1' });
  assert.equal(m.create({ title: 'x', dedupeKey: 'k1' }).id, it.id);
  assert.deepEqual(m.counts(), { pending: 1, done: 0, total: 1 });

  let r = await m.complete(it.id);
  assert.equal(r.status, 'pending');
  assert.match(r.verification.reason, /Chưa cung cấp/);

  m.provide(it.id, { values: { otp: '123456' }, note: 'đã nhập' });
  assert.equal(m.get(it.id).needs[0].value, '', 'secret masked in API view');
  assert.equal(m.getProvidedForAi(it.id).values.otp, '123456');

  r = await m.complete(it.id);
  assert.equal(r.status, 'pending');
  assert.equal(r.verification.ok, false);

  aiOk = true;
  r = await m.complete(it.id);
  assert.equal(r.status, 'done');
  assert.equal(m.list({ status: 'done' }).length, 1);
  assert.equal(m.list({ status: 'pending' }).length, 0);
});

test('objective verifyCommand decides without AI; destructive command blocked', async () => {
  const verifier = buildHelpVerifier({ callAi: async () => { throw new Error('should not call'); } });
  const m = new HelpRequestManager({ dataDir: tmp(), verifier });
  const bad = m.create({ title: 'a', verifyCommand: 'false' });
  assert.equal((await m.complete(bad.id)).status, 'pending');
  const good = m.create({ title: 'b', verifyCommand: 'true' });
  assert.equal((await m.complete(good.id)).status, 'done');
  const evil = m.create({ title: 'c', verifyCommand: 'rm -rf /' });
  assert.equal((await m.complete(evil.id)).status, 'pending');
});

test('help page, routes, menu links and slot proxy are wired', () => {
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
  const rd = (f) => fs.readFileSync(path.join(root, f), 'utf8');
  assert.match(rd('public/index.html'), /href="\/help"[^>]*>.*Cần người dùng hỗ trợ/s);
  assert.match(rd('public/chat.html'), /id="btn-menu-help"/);
  assert.match(rd('public/help.html'), /data-hp-tab="pending"/);
  assert.match(rd('public/help.html'), /data-hp-tab="done"/);
  assert.match(rd('src/server.mjs'), /\/api\/help\/requests/);
  assert.match(rd('src/swarm.mjs'), /_raiseHelpRequest/);
  assert.equal(isAllowedPortalSlotApiPath('/api/help/requests'), true);
  assert.equal(isAllowedPortalSlotApiPath('/api/help/requests/abc/complete'), true);
});
