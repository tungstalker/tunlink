#!/usr/bin/env node
// Bump the TunLink version everywhere the build expects it to agree.
//
// Why: package.json, src/server.mjs APP_VERSION and the two version badges in
// public/index.html must stay in sync. tests/control-acl.test.mjs enforces that,
// and a forgotten HTML bump used to ship a login page showing an older version.
//
// Usage: node scripts/bump-version.mjs 5.23.6
//        node scripts/bump-version.mjs patch|minor|major

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkgPath = path.join(ROOT_DIR, 'package.json');
const serverPath = path.join(ROOT_DIR, 'src', 'server.mjs');
const htmlPath = path.join(ROOT_DIR, 'public', 'index.html');

const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
const arg = String(process.argv[2] || '').trim();

function nextVersion(current, kind) {
  const [major, minor, patch] = current.split('.').map((n) => Math.floor(Number(n) || 0));
  if (kind === 'major') return `${major + 1}.0.0`;
  if (kind === 'minor') return `${major}.${minor + 1}.0`;
  return `${major}.${minor}.${patch + 1}`;
}

if (!arg) {
  console.error('Cách dùng: node scripts/bump-version.mjs <x.y.z|patch|minor|major>');
  process.exit(1);
}

const target = /^\d+\.\d+\.\d+$/.test(arg) ? arg : nextVersion(pkg.version, arg);
if (!/^\d+\.\d+\.\d+$/.test(target)) {
  console.error(`Phiên bản không hợp lệ: ${arg}`);
  process.exit(1);
}

let changed = 0;

function rewrite(file, transform) {
  const before = fs.readFileSync(file, 'utf8');
  const after = transform(before);
  if (after !== before) {
    fs.writeFileSync(file, after, 'utf8');
    changed += 1;
  }
}

rewrite(pkgPath, (src) => src.replace(/("version"\s*:\s*")[^"]+(")/, `$1${target}$2`));
rewrite(serverPath, (src) => src.replace(/(let APP_VERSION = ')[^']+(')/, `$1${target}$2`));
rewrite(htmlPath, (src) => src.replace(
  /(<span id="(?:login-version|badge-version)" class="badge-ver">)[^<]*(<\/span>)/g,
  `$1v${target}$2`
));

// Hard guarantee: refuse to leave the tree half-bumped.
const checkPkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')).version;
const checkServer = (fs.readFileSync(serverPath, 'utf8').match(/let APP_VERSION = '([^']+)'/) || [])[1];
const html = fs.readFileSync(htmlPath, 'utf8');
const badges = [...html.matchAll(/<span id="(?:login-version|badge-version)" class="badge-ver">([^<]*)<\/span>/g)].map((m) => m[1]);
const allOk = checkPkg === target
  && checkServer === target
  && badges.length === 2
  && badges.every((b) => b === `v${target}`);

if (!allOk) {
  console.error(`Đồng bộ phiên bản thất bại: package=${checkPkg} server=${checkServer} html=${badges.join(',')}`);
  process.exit(1);
}

console.log(`Đã đặt phiên bản ${target} ở package.json, src/server.mjs và public/index.html (${changed} tệp thay đổi).`);
