#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

function parseArgs(argv) {
  const args = { profile: 'tungstalker', profileToken: '', workspace: '', syncWorkspace: false, status: false, dryRun: false, baseUrl: 'http://127.0.0.1:48788' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--profile' && argv[i + 1]) args.profile = argv[++i];
    else if (a === '--profile-token' && argv[i + 1]) args.profileToken = argv[++i];
    else if (a === '--workspace' && argv[i + 1]) { args.workspace = argv[++i]; args.syncWorkspace = true; }
    else if (a === '--base-url' && argv[i + 1]) args.baseUrl = argv[++i];
    else if (a === '--status') args.status = true;
    else if (a === '--dry-run') args.dryRun = true;
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
const endpoint = args.status
  ? `${args.baseUrl}/api/memory/brain/sync/status?profile=${encodeURIComponent(args.profile)}${args.workspace ? `&workspaceDir=${encodeURIComponent(args.workspace)}` : ''}`
  : `${args.baseUrl}/api/memory/brain/sync/antigravity`;

const authHeaders = args.profileToken ? { 'X-TunLink-Profile-Token': args.profileToken } : {};
const res = await fetch(endpoint, args.status ? { method: 'GET', headers: authHeaders } : {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', ...authHeaders },
  body: JSON.stringify({
    profile: args.profile,
    workspaceDir: args.workspace || ROOT_DIR,
    syncWorkspace: args.syncWorkspace,
    dryRun: args.dryRun
  })
});
const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
console.log(JSON.stringify(data, null, 2));
if (!res.ok || data.ok === false) process.exit(1);
