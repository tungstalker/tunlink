import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const tmpEnvDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-projrep-env-'));
process.env.TUNLINK_DATA_DIR = tmpEnvDataDir;

const execFileAsync = promisify(execFile);

const {
  SYNC_STATES,
  IGNORE_FILENAME,
  createIgnoreMatcher,
  loadIgnoreRules,
  isSqliteFile,
  snapshotSqliteFile,
  buildConflictRelPath,
  createLocalDirAdapter,
  ProjectReplicaManager
} = await import('../src/project-replica.mjs');
const { DEFAULT_TUNLINK_IGNORE_GLOBS } = await import('../src/nas-replication-schema.mjs');
const { NasMeshRegistry } = await import('../src/nas-mesh-registry.mjs');
const { LocalNasHost } = await import('../src/nas-host.mjs');
const { CloudHubManager } = await import('../src/cloud-hub.mjs');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('.tunlinkignore matcher excludes default caches, nested node_modules, WAL/SHM, and custom rules', () => {
  const matcher = createIgnoreMatcher([
    ...DEFAULT_TUNLINK_IGNORE_GLOBS,
    'logs/*.log',
    '!logs/keep.log'
  ]);
  assert.equal(matcher('node_modules/pkg/index.js'), true);
  assert.equal(matcher('apps/web/node_modules/react/index.js'), true);
  assert.equal(matcher('.venv/bin/python'), true);
  assert.equal(matcher('src/__pycache__/mod.cpython-312.pyc'), true);
  assert.equal(matcher('dist/bundle.js'), true);
  assert.equal(matcher('data/app.db-wal'), true);
  assert.equal(matcher('data/app.sqlite-shm'), true);
  assert.equal(matcher('src/index.mjs'), false);
  assert.equal(matcher('logs/debug.log'), true);
  assert.equal(matcher('logs/keep.log'), false);
});

test('ProjectReplicaManager: roles, sync, .tunlinkignore, tombstones, failover & returning primary pre-resume gate', async () => {
  const primaryDir = makeTempDir('tunlink-proj-primary-');
  const replicaDir = makeTempDir('tunlink-proj-replica-');
  const dataDir = makeTempDir('tunlink-proj-data-');

  try {
    fs.mkdirSync(path.join(primaryDir, 'src'), { recursive: true });
    fs.mkdirSync(path.join(primaryDir, 'node_modules', 'dep'), { recursive: true });
    fs.mkdirSync(path.join(primaryDir, '.venv', 'lib'), { recursive: true });
    fs.writeFileSync(path.join(primaryDir, 'src', 'app.js'), 'v1-primary', 'utf8');
    fs.writeFileSync(path.join(primaryDir, 'obsolete.txt'), 'delete-me', 'utf8');
    fs.writeFileSync(path.join(primaryDir, 'node_modules', 'dep', 'index.js'), 'ignored', 'utf8');
    fs.writeFileSync(path.join(primaryDir, '.venv', 'lib', 'a.py'), 'ignored', 'utf8');

    const cfg = {
      nodeId: 'node-ssd',
      nodeName: 'SSD-Node',
      projects: [{ id: 'demo', name: 'Demo', path: primaryDir }]
    };

    const registry = new NasMeshRegistry({
      dataDir,
      getSelfNodeId: () => 'node-ssd',
      getSelfVolumes: () => []
    });

    const mgr = new ProjectReplicaManager({
      getConfig: () => cfg,
      saveConfig: () => {},
      nasMeshRegistry: registry,
      dataDir
    });

    // Attach secondary HDD replica role
    const attached = mgr.attachReplica('demo', { node_id: 'node-hdd', volume_id: 'hdd-2tb', sub_path: 'projects/demo' });
    assert.equal(attached.ok, true);
    assert.equal(attached.storage.primary.role, 'primary');
    assert.equal(attached.storage.primary.tier, 'ssd');
    assert.equal(attached.storage.replica.role, 'replica');
    assert.equal(attached.storage.replica.tier, 'hdd');
    assert.equal(fs.existsSync(path.join(primaryDir, IGNORE_FILENAME)), true);

    const ignoreMatcher = createIgnoreMatcher(loadIgnoreRules(primaryDir));
    const pAdapter = createLocalDirAdapter(primaryDir, { ignoreMatcher });
    const rAdapter = createLocalDirAdapter(replicaDir, { ignoreMatcher });

    // Initial sync: primary -> replica (ignores node_modules and .venv)
    const sync1 = await mgr.syncProject('demo', { primaryAdapter: pAdapter, replicaAdapter: rAdapter });
    assert.equal(sync1.ok, true);
    assert.equal(sync1.sync_state, SYNC_STATES.IN_SYNC);
    assert.equal(fs.readFileSync(path.join(replicaDir, 'src', 'app.js'), 'utf8'), 'v1-primary');
    assert.equal(fs.existsSync(path.join(replicaDir, 'obsolete.txt')), true);
    assert.equal(fs.existsSync(path.join(replicaDir, 'node_modules')), false);
    assert.equal(fs.existsSync(path.join(replicaDir, '.venv')), false);

    // Tombstone deletion propagation: deleting obsolete.txt on primary removes it on replica
    fs.unlinkSync(path.join(primaryDir, 'obsolete.txt'));
    const sync2 = await mgr.syncProject('demo', { primaryAdapter: pAdapter, replicaAdapter: rAdapter });
    assert.equal(sync2.sync_state, SYNC_STATES.IN_SYNC);
    assert.deepEqual(sync2.deleted_remote, ['obsolete.txt']);
    assert.equal(fs.existsSync(path.join(replicaDir, 'obsolete.txt')), false);

    // Failover: primary offline, replica online -> switches to replica, bumps epoch, marks STALE
    const failoverRes = await mgr.resolveExecutionTarget('demo', {
      primaryOnlineOverride: false,
      replicaOnlineOverride: true,
      primaryAdapter: pAdapter,
      replicaAdapter: rAdapter
    });
    assert.equal(failoverRes.ok, true);
    assert.equal(failoverRes.role, 'replica');
    assert.equal(failoverRes.failover, true);
    assert.equal(failoverRes.sync_state, SYNC_STATES.STALE);
    assert.equal(failoverRes.last_writer_node, 'node-hdd');
    assert.ok(failoverRes.project_epoch > sync2.project_epoch);

    // Worker writes newer version on replica while primary is offline
    fs.writeFileSync(path.join(replicaDir, 'src', 'app.js'), 'v2-from-replica', 'utf8');
    fs.writeFileSync(path.join(replicaDir, 'added-on-replica.md'), 'failover-note', 'utf8');

    // Primary returns online: with autoReconcile=false it MUST block before resuming
    const blockedRes = await mgr.resolveExecutionTarget('demo', {
      primaryOnlineOverride: true,
      replicaOnlineOverride: true,
      autoReconcile: false,
      primaryAdapter: pAdapter,
      replicaAdapter: rAdapter
    });
    assert.equal(blockedRes.ok, false);
    assert.equal(blockedRes.blocked, true);
    assert.equal(blockedRes.code, 'PROJECT_PRIMARY_STALE');

    // With autoReconcile=true it pulls newer changes from replica BEFORE returning primary
    const resumedRes = await mgr.resolveExecutionTarget('demo', {
      primaryOnlineOverride: true,
      replicaOnlineOverride: true,
      autoReconcile: true,
      primaryAdapter: pAdapter,
      replicaAdapter: rAdapter
    });
    assert.equal(resumedRes.ok, true);
    assert.equal(resumedRes.role, 'primary');
    assert.equal(resumedRes.reconciled, true);
    assert.equal(resumedRes.sync_state, SYNC_STATES.IN_SYNC);
    assert.equal(fs.readFileSync(path.join(primaryDir, 'src', 'app.js'), 'utf8'), 'v2-from-replica');
    assert.equal(fs.readFileSync(path.join(primaryDir, 'added-on-replica.md'), 'utf8'), 'failover-note');
  } finally {
    fs.rmSync(primaryDir, { recursive: true, force: true });
    fs.rmSync(replicaDir, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('Conflict safety: dual-modified files emit .conflict-<node>-<ts>, never overwrite, block resume until resolved', async () => {
  const primaryDir = makeTempDir('tunlink-conf-primary-');
  const replicaDir = makeTempDir('tunlink-conf-replica-');
  const dataDir = makeTempDir('tunlink-conf-data-');

  try {
    fs.writeFileSync(path.join(primaryDir, 'notes.txt'), 'base-content', 'utf8');
    const cfg = {
      nodeId: 'node-ssd',
      projects: [{ id: 'confproj', name: 'ConfProj', path: primaryDir }]
    };
    const mgr = new ProjectReplicaManager({
      getConfig: () => cfg,
      saveConfig: () => {},
      dataDir,
      nowFn: () => Date.UTC(2026, 11, 28, 9, 30, 0)
    });
    mgr.attachReplica('confproj', { node_id: 'node-hdd', volume_id: 'hdd-2tb' });

    const ignoreMatcher = createIgnoreMatcher(loadIgnoreRules(primaryDir));
    const pAdapter = createLocalDirAdapter(primaryDir, { ignoreMatcher });
    const rAdapter = createLocalDirAdapter(replicaDir, { ignoreMatcher });

    await mgr.syncProject('confproj', { primaryAdapter: pAdapter, replicaAdapter: rAdapter });

    // Dual-modify notes.txt on both sides
    fs.writeFileSync(path.join(primaryDir, 'notes.txt'), 'primary-edit', 'utf8');
    fs.writeFileSync(path.join(replicaDir, 'notes.txt'), 'replica-edit', 'utf8');

    const res = await mgr.syncProject('confproj', { primaryAdapter: pAdapter, replicaAdapter: rAdapter });
    assert.equal(res.sync_state, SYNC_STATES.CONFLICT);
    assert.equal(res.conflicts.length, 1);

    // Original edits remain intact on BOTH sides
    assert.equal(fs.readFileSync(path.join(primaryDir, 'notes.txt'), 'utf8'), 'primary-edit');
    assert.equal(fs.readFileSync(path.join(replicaDir, 'notes.txt'), 'utf8'), 'replica-edit');

    // Conflict sidecar files emitted with .conflict-<node>-<timestamp>
    const expectedPrimarySidecar = buildConflictRelPath('notes.txt', 'node-hdd', Date.UTC(2026, 11, 28, 9, 30, 0));
    assert.ok(expectedPrimarySidecar.includes('.conflict-node-hdd-20261228T093000Z'));
    assert.equal(fs.readFileSync(path.join(primaryDir, expectedPrimarySidecar), 'utf8'), 'replica-edit');

    const expectedReplicaSidecar = buildConflictRelPath('notes.txt', 'node-ssd', Date.UTC(2026, 11, 28, 9, 30, 0));
    assert.equal(fs.readFileSync(path.join(replicaDir, expectedReplicaSidecar), 'utf8'), 'primary-edit');

    // Task resume blocked while in CONFLICT
    const gate = await mgr.resolveExecutionTarget('confproj', {
      primaryOnlineOverride: true,
      replicaOnlineOverride: true,
      primaryAdapter: pAdapter,
      replicaAdapter: rAdapter
    });
    assert.equal(gate.ok, false);
    assert.equal(gate.code, 'PROJECT_REPLICA_CONFLICT');

    // Resolving clears CONFLICT -> IN_SYNC
    const resolved = mgr.resolveConflict('confproj', { resolveAll: true });
    assert.equal(resolved.storage.sync_state, SYNC_STATES.IN_SYNC);
    assert.equal(resolved.storage.conflicts.length, 0);
  } finally {
    fs.rmSync(primaryDir, { recursive: true, force: true });
    fs.rmSync(replicaDir, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('Active SQLite WAL safe snapshot preserves committed WAL rows and excludes raw -wal/-shm files', async () => {
  const primaryDir = makeTempDir('tunlink-sql-primary-');
  const replicaDir = makeTempDir('tunlink-sql-replica-');
  const dataDir = makeTempDir('tunlink-sql-data-');

  try {
    const dbPath = path.join(primaryDir, 'state.sqlite');
    await execFileAsync('python3', [
      '-c',
      `
import sqlite3, sys
c = sqlite3.connect(sys.argv[1])
c.execute('PRAGMA journal_mode=WAL;')
c.execute('CREATE TABLE items (id INTEGER PRIMARY KEY, val TEXT)')
c.execute("INSERT INTO items (val) VALUES ('row-in-wal')")
c.commit()
# Keep open briefly? Closing with wal_checkpoint disabled isn't needed; test snapshotSqliteFile directly
c.close()
`,
      dbPath
    ]);

    assert.equal(isSqliteFile(dbPath), true);

    const directSnap = path.join(dataDir, 'direct-snap.sqlite');
    const snapRes = await snapshotSqliteFile(dbPath, directSnap);
    assert.equal(snapRes.ok, true);
    assert.ok(['sqlite3-cli', 'python3-backup', 'python-backup', 'clean-copy'].includes(snapRes.method));

    const { stdout } = await execFileAsync('python3', [
      '-c',
      `import sqlite3, sys; c=sqlite3.connect(sys.argv[1]); print(c.execute('PRAGMA integrity_check').fetchone()[0], c.execute('SELECT val FROM items').fetchall())`,
      directSnap
    ]);
    assert.ok(stdout.includes('ok'));
    assert.ok(stdout.includes('row-in-wal'));

    // Full sync via ProjectReplicaManager skips raw -wal/-shm files
    fs.writeFileSync(`${dbPath}-wal`, Buffer.from('fake-wal-ignored'));
    fs.writeFileSync(`${dbPath}-shm`, Buffer.from('fake-shm-ignored'));

    const cfg = { nodeId: 'node-ssd', projects: [{ id: 'sqlproj', name: 'SqlProj', path: primaryDir }] };
    const mgr = new ProjectReplicaManager({ getConfig: () => cfg, saveConfig: () => {}, dataDir });
    mgr.attachReplica('sqlproj', { node_id: 'node-hdd', volume_id: 'hdd-2tb' });

    const ignoreMatcher = createIgnoreMatcher(loadIgnoreRules(primaryDir));
    const pAdapter = createLocalDirAdapter(primaryDir, { ignoreMatcher });
    const rAdapter = createLocalDirAdapter(replicaDir, { ignoreMatcher });

    const syncRes = await mgr.syncProject('sqlproj', { primaryAdapter: pAdapter, replicaAdapter: rAdapter });
    assert.equal(syncRes.sync_state, SYNC_STATES.IN_SYNC);
    assert.equal(syncRes.sqlite_snapshotted.length, 1);
    assert.equal(fs.existsSync(path.join(replicaDir, 'state.sqlite')), true);
    assert.equal(fs.existsSync(path.join(replicaDir, 'state.sqlite-wal')), false);
    assert.equal(fs.existsSync(path.join(replicaDir, 'state.sqlite-shm')), false);
  } finally {
    fs.rmSync(primaryDir, { recursive: true, force: true });
    fs.rmSync(replicaDir, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('Remote Virtual NAS HTTP adapter syncs project replica over live LocalNasHost mesh listener', async () => {
  const primaryDir = makeTempDir('tunlink-nasrep-primary-');
  const nasShareRoot = makeTempDir('tunlink-nasrep-hdd-');
  const dataDir = makeTempDir('tunlink-nasrep-data-');

  const cfgA = { nodeId: 'node-ssd', nodeName: 'SSD', httpPort: 48788 };
  const cfgB = { nodeId: 'node-hdd', nodeName: 'HDD', httpPort: 48788 };
  const cloudHubB = new CloudHubManager({ getConfig: () => cfgB, saveConfig: () => {} });
  const nasHostB = new LocalNasHost({ cloudHub: cloudHubB, getConfig: () => cfgB, getPrimaryLanIp: () => '127.0.0.1', bypassOsDiskCheckForTest: true });

  nasHostB.upsertShare({
    rootPath: nasShareRoot,
    name: 'HDD Backup',
    slug: 'hdd-backup',
    username: 'u',
    password: 'p',
    autoRegisterHub: false
  });
  const listener = await nasHostB.startMeshListeners({
    meshIp: '',
    port: 0,
    authenticatePeerFn: (req) => (req.headers.authorization === 'Bearer mesh-secret'
      ? { ok: true, peerNodeId: 'node-ssd' }
      : { ok: false, code: 'UNAUTHORIZED', error: 'Unauthorized' })
  });

  try {
    fs.writeFileSync(path.join(primaryDir, 'hello.txt'), 'synced-over-mesh-nas', 'utf8');
    cfgA.projects = [{ id: 'meshproj', name: 'MeshProj', path: primaryDir }];
    cfgA.trustedPeers = { 'node-hdd': { sharedSecret: 'mesh-secret' } };

    const registry = new NasMeshRegistry({ dataDir, getSelfNodeId: () => 'node-ssd', getSelfVolumes: () => [] });
    registry.ingestPeerVolumes('node-hdd', [
      { node_id: 'node-hdd', volume_id: 'hdd-backup', mesh_ip: '127.0.0.1', port: listener.port, access_mode: 'rw', status: 'online' }
    ], { online: true, meshIp: '127.0.0.1', nodeName: 'HDD' });
    assert.equal(registry.isVolumeOnline('node-hdd', 'hdd-backup'), true);

    const mgr = new ProjectReplicaManager({
      getConfig: () => cfgA,
      saveConfig: () => {},
      nasMeshRegistry: registry,
      peerAuthHeaders: (peer) => ({ Authorization: `Bearer ${peer.sharedSecret}` }),
      dataDir
    });
    mgr.attachReplica('meshproj', { node_id: 'node-hdd', volume_id: 'hdd-backup', sub_path: 'projects/meshproj' });

    const syncRes = await mgr.syncProject('meshproj');
    assert.equal(syncRes.ok, true);
    assert.equal(syncRes.sync_state, SYNC_STATES.IN_SYNC);
    assert.ok(syncRes.pushed.includes('hello.txt'));
    assert.equal(
      fs.readFileSync(path.join(nasShareRoot, 'projects', 'meshproj', 'hello.txt'), 'utf8'),
      'synced-over-mesh-nas'
    );
  } finally {
    await nasHostB.stopMeshListeners();
    fs.rmSync(primaryDir, { recursive: true, force: true });
    fs.rmSync(nasShareRoot, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test.after(() => {
  try { fs.rmSync(tmpEnvDataDir, { recursive: true, force: true }); } catch {}
});
