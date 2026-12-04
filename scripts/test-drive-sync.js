'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createDriveSyncStore } = require('../src/drive-sync/store');
const { createDriveSyncFsOps, sanitizeManifest, isConfinedRelativePath } = require('../src/drive-sync/fs-ops');
const { registerDriveSyncIpc } = require('../src/drive-sync/ipc');
const { createDriveOnDemand, domainIdFor, cleanSession } = require('../src/drive-on-demand');

let tmp;
let root;

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'drive-sync-')));
  root = path.join(tmp, 'Drive');
  fs.mkdirSync(root);
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

const fakeFetch = (body, { status = 200 } = {}) => async () =>
  new Response(status === 200 ? body : null, { status });

describe('drive-sync store', () => {
  it('is disabled by default and never enabled without a folder in full mode', () => {
    const store = createDriveSyncStore(path.join(tmp, 'c.json'));
    assert.deepEqual(store.publicConfig(), { enabled: false, mode: 'smart', rootPath: null, ownerUserId: null });
    store.setMode('full');
    store.setEnabled(true);
    assert.equal(store.get().enabled, false);
    store.setMode('smart');
    store.setEnabled(true);
    assert.equal(store.get().enabled, true);
  });

  it('keeps full mode for a folder synced before modes existed', () => {
    const file = path.join(tmp, 'c.json');
    fs.writeFileSync(file, JSON.stringify({ enabled: true, rootPath: root, ownerUserId: 'u1' }));
    const store = createDriveSyncStore(file);
    assert.equal(store.get().mode, 'full');
    assert.equal(store.allows(root, 'u1'), true);
    store.setMode('smart');
    assert.equal(store.allows(root, 'u1'), false);
  });

  it('binds the folder to the first account and refuses another one', () => {
    const store = createDriveSyncStore(path.join(tmp, 'c.json'));
    store.setFolder(root);
    store.setEnabled(true);
    assert.deepEqual(store.bind('u1', 'Ana'), { ok: true });
    assert.deepEqual(store.bind('u2', 'Bob'), { ok: false, error: 'account-mismatch' });
    assert.equal(store.rejectedAccount().label, 'Bob');
    assert.equal(store.allows(root, 'u1'), true);
    assert.equal(store.allows(root, 'u2'), false);
    // Nouveau dossier : libre pour le compte connecté.
    store.setFolder(path.join(tmp, 'Autre'));
    assert.equal(store.get().ownerUserId, null);
    assert.equal(store.rejectedAccount(), null);
  });

  it('persists and notifies config changes', () => {
    const file = path.join(tmp, 'c.json');
    const store = createDriveSyncStore(file);
    const seen = [];
    store.onChange((c) => seen.push(c));
    store.setFolder(root);
    store.setEnabled(true);
    assert.equal(seen.length, 2);
    assert.equal(createDriveSyncStore(file).get().enabled, true);
  });

  it('only records runs of the bound account', () => {
    const store = createDriveSyncStore(path.join(tmp, 'c.json'));
    store.setFolder(root);
    store.setEnabled(true);
    store.bind('u1');
    assert.equal(store.reportRun('u2', { status: 'up-to-date' }), false);
    assert.equal(store.reportRun('u1', { status: 'up-to-date', downloaded: 3, notices: [{ kind: 'conflict-kept' }] }, 42), true);
    assert.deepEqual(store.get().lastRun, { status: 'up-to-date', downloaded: 3, skipped: 0, error: null, noticeKinds: ['conflict-kept'], at: 42 });
  });
});

describe('drive-sync fs-ops', () => {
  const ops = (fetchImpl) => createDriveSyncFsOps({ manifestDir: path.join(tmp, 'manifests'), fetchImpl });

  it('rejects paths that leave the folder', () => {
    for (const p of ['../x', '/etc/passwd', 'a/../../b', 'a\\b', 'C:/x', '', 'a//b', './a']) {
      assert.equal(isConfinedRelativePath(p), false, p);
    }
    assert.equal(isConfinedRelativePath('Dossier/sous dossier/fichier.pdf'), true);
  });

  it('downloads into nested folders and never overwrites', async () => {
    const o = ops(fakeFetch('hello'));
    const res = await o.writeFile({ root, relativePath: 'A/B/doc.txt', url: 'https://s3.example/doc' });
    assert.deepEqual(res, { ok: true, size: 5 });
    assert.equal(fs.readFileSync(path.join(root, 'A/B/doc.txt'), 'utf8'), 'hello');
    const again = await ops(fakeFetch('other')).writeFile({ root, relativePath: 'A/B/doc.txt', url: 'https://s3.example/doc' });
    assert.deepEqual(again, { ok: false, error: 'exists' });
    assert.equal(fs.readFileSync(path.join(root, 'A/B/doc.txt'), 'utf8'), 'hello');
    assert.deepEqual(fs.readdirSync(path.join(root, 'A/B')), ['doc.txt']);
  });

  it('refuses to write through a symlink', async () => {
    const outside = path.join(tmp, 'outside');
    fs.mkdirSync(outside);
    fs.symlinkSync(outside, path.join(root, 'link'));
    const res = await ops(fakeFetch('x')).writeFile({ root, relativePath: 'link/evil.txt', url: 'https://s3.example/x' });
    assert.deepEqual(res, { ok: false, error: 'path-escape' });
    assert.deepEqual(fs.readdirSync(outside), []);
    assert.equal((await ops().stat(root, 'link/evil.txt')).exists, true);
  });

  it('refuses non-https download urls and leaves no partial file', async () => {
    const o = ops(fakeFetch('x'));
    assert.deepEqual(await o.writeFile({ root, relativePath: 'a.txt', url: 'file:///etc/passwd' }), { ok: false, error: 'network' });
    assert.deepEqual(await ops(fakeFetch('', { status: 500 })).writeFile({ root, relativePath: 'a.txt', url: 'https://s3/x' }), {
      ok: false,
      error: 'network',
    });
    assert.deepEqual(fs.readdirSync(root), []);
  });

  it('reports a missing folder', async () => {
    assert.deepEqual(await ops().validateFolder(path.join(tmp, 'nope')), { ok: false, error: 'folder-not-found' });
    assert.deepEqual(await ops().validateFolder(root), { ok: true });
    assert.deepEqual(fs.readdirSync(root), []);
  });

  it('keeps manifests per account and folder', async () => {
    const o = ops();
    const manifest = { version: 1, userId: 'u1', rootPath: root, entries: { r1: { fileId: 'f1', relativePath: 'a.txt', localSize: 1 } } };
    assert.deepEqual(await o.writeManifest(manifest), { ok: true });
    assert.deepEqual(await o.readManifest('u1', root), manifest);
    assert.equal(await o.readManifest('u2', root), null);
  });

  it('drops unsafe manifest entries sent by the page', () => {
    const m = sanitizeManifest(
      { version: 1, userId: 'u1', rootPath: root, entries: { ok: { fileId: 'f', relativePath: 'a.txt' }, bad: { fileId: 'f', relativePath: '../x' } } },
      { userId: 'u1', rootPath: root },
    );
    assert.deepEqual(Object.keys(m.entries), ['ok']);
    assert.equal(sanitizeManifest({ version: 1, userId: 'u2', rootPath: root, entries: {} }, { userId: 'u1', rootPath: root }), null);
  });
});

describe('drive-sync mirror ops', () => {
  const ops = (trashed = []) =>
    createDriveSyncFsOps({ manifestDir: path.join(tmp, 'm'), trashItem: async (p) => { trashed.push(p); fs.unlinkSync(p); } });

  it('lists files and folders without system files, parts or symlinks', async () => {
    fs.mkdirSync(path.join(root, 'A/B'), { recursive: true });
    fs.writeFileSync(path.join(root, 'A/B/x.txt'), 'abc');
    fs.writeFileSync(path.join(root, '.DS_Store'), '');
    fs.writeFileSync(path.join(root, 'y.pdf.1234.lasco-part'), '');
    fs.symlinkSync(tmp, path.join(root, 'link'));
    const res = await ops().list(root);
    assert.equal(res.ok, true);
    assert.deepEqual(res.files, [{ relativePath: 'A/B/x.txt', size: 3 }]);
    assert.deepEqual(res.dirs.sort(), ['A', 'A/B']);
  });

  it('moves a file, never over another one', async () => {
    fs.writeFileSync(path.join(root, 'a.txt'), 'a');
    fs.writeFileSync(path.join(root, 'b.txt'), 'b');
    const o = ops();
    assert.deepEqual(await o.move({ root, from: 'a.txt', to: 'b.txt' }), { ok: false, error: 'exists' });
    assert.deepEqual(await o.move({ root, from: 'a.txt', to: 'Sub/c.txt' }), { ok: true });
    assert.equal(fs.readFileSync(path.join(root, 'Sub/c.txt'), 'utf8'), 'a');
    assert.deepEqual(await o.move({ root, from: 'missing.txt', to: 'z.txt' }), { ok: false, error: 'not-found' });
    assert.equal((await o.move({ root, from: 'Sub/c.txt', to: '../out.txt' })).ok, false);
  });

  it('sends files to the system trash, never through a symlink', async () => {
    const trashed = [];
    fs.writeFileSync(path.join(root, 'a.txt'), 'a');
    fs.symlinkSync(path.join(tmp, 'outside.txt'), path.join(root, 'l.txt'));
    fs.writeFileSync(path.join(tmp, 'outside.txt'), 'keep');
    const o = ops(trashed);
    assert.deepEqual(await o.trash({ root, relativePath: 'a.txt' }), { ok: true });
    assert.deepEqual(trashed, [path.join(root, 'a.txt')]);
    assert.deepEqual(await o.trash({ root, relativePath: 'l.txt' }), { ok: true, missing: true });
    assert.equal(fs.readFileSync(path.join(tmp, 'outside.txt'), 'utf8'), 'keep');
    const noTrash = createDriveSyncFsOps({ manifestDir: path.join(tmp, 'm') });
    assert.equal((await noTrash.trash({ root, relativePath: 'x' })).ok, false);
  });

  it('creates folders and removes only empty ones', async () => {
    const o = ops();
    assert.deepEqual(await o.mkdir({ root, relativePath: 'A/B' }), { ok: true });
    fs.writeFileSync(path.join(root, 'A/B/.DS_Store'), '');
    fs.writeFileSync(path.join(root, 'A/f.txt'), 'f');
    assert.deepEqual(await o.removeEmptyDir({ root, relativePath: 'A' }), { ok: false, error: 'not-empty' });
    assert.deepEqual(await o.removeEmptyDir({ root, relativePath: 'A/B' }), { ok: true });
    assert.equal(fs.existsSync(path.join(root, 'A/B')), false);
    assert.equal(fs.existsSync(path.join(root, 'A/f.txt')), true);
  });
});

describe('drive-sync ipc', () => {
  function setup({ trusted = true, manifest = null, statResult = { exists: false }, onDemand = null } = {}) {
    const handlers = {};
    const store = createDriveSyncStore(path.join(tmp, 'c.json'));
    const writes = [];
    const opened = [];
    registerDriveSyncIpc({
      ipcMain: { handle: (ch, fn) => (handlers[ch] = fn) },
      store,
      fsOps: {
        validateFolder: async () => ({ ok: true }),
        readManifest: async () => manifest,
        writeManifest: async () => ({ ok: true }),
        stat: async () => statResult,
        writeFile: async (p) => (writes.push(p), { ok: true, size: 1 }),
      },
      isTrustedPortalSender: () => trusted,
      isFromSettings: () => true,
      pickFolder: async () => root,
      openFolder: (p) => opened.push(['folder', p]),
      showItemInFolder: (p) => opened.push(['file', p]),
      openSettings: () => undefined,
      refreshSettings: () => undefined,
      notifyPortal: () => undefined,
      onDemand,
    });
    const call = (ch, ...args) => handlers[ch]({}, ...args);
    return { store, call, writes, opened };
  }

  it('enabling without a folder asks for one', async () => {
    const { store, call } = setup();
    assert.deepEqual(await call('settings-modal-drive-set-enabled', true), { ok: true });
    assert.equal(store.get().rootPath, root);
    assert.equal(store.get().enabled, true);
  });

  it('the page only writes into the bound folder', async () => {
    const { call, writes } = setup();
    await call('settings-modal-drive-set-enabled', true);
    // Pas encore lié à un compte : refusé.
    assert.equal((await call('drive-sync-write-file', { root, relativePath: 'a', url: 'https://x' })).ok, false);
    await call('drive-sync-bind', { userId: 'u1' });
    assert.equal((await call('drive-sync-write-file', { root: '/tmp/autre', relativePath: 'a', url: 'https://x' })).ok, false);
    assert.equal((await call('drive-sync-write-file', { root, relativePath: 'a', url: 'https://x' })).ok, true);
    assert.equal(writes.length, 1);
    assert.equal((await call('drive-sync-stat', { root: '/tmp/autre', relativePath: 'a' })).exists, true);
  });

  it('reveals a synced file or folder, never anything else', async () => {
    const manifest = { entries: { f1: { relativePath: 'Clients/devis.pdf', fileId: 'v1', localSize: 3 } } };
    const { call, opened } = setup({ manifest, statResult: { exists: true, isFile: true, isSymlink: false } });
    await call('settings-modal-drive-set-mode', 'full');
    await call('settings-modal-drive-set-enabled', true);
    assert.equal((await call('drive-sync-reveal', { kind: 'root' })).ok, false, 'pas encore lié');
    await call('drive-sync-bind', { userId: 'u1' });
    assert.deepEqual(await call('drive-sync-locate', { kind: 'file', id: 'f1' }), { ok: true, available: true });
    assert.deepEqual(await call('drive-sync-locate', { kind: 'file', id: 'inconnu' }), { ok: true, available: false });
    assert.deepEqual(await call('drive-sync-reveal', { kind: 'file', id: 'f1' }), { ok: true });
    assert.deepEqual(opened.at(-1), ['file', path.join(root, 'Clients', 'devis.pdf')]);
    await call('drive-sync-reveal', { kind: 'root' });
    assert.deepEqual(opened.at(-1), ['folder', root]);
    assert.equal((await call('drive-sync-reveal', { kind: 'folder', id: 'A', relativePath: '../etc' })).ok, false);
    assert.equal((await call('drive-sync-reveal', { kind: 'file', id: '../x' })).ok, false);
  });

  it('reveals through the on-demand location in smart mode', async () => {
    const asked = [];
    const onDemand = {
      status: () => ({ supported: true, smart: null }),
      onConfigChange: async () => undefined,
      locate: async (id) => (asked.push(id), id === 'folder:A' ? '/Lasco/Clients' : null),
    };
    const { call, opened } = setup({ onDemand });
    await call('settings-modal-drive-set-mode', 'smart');
    await call('settings-modal-drive-set-enabled', true);
    assert.deepEqual(await call('drive-sync-reveal', { kind: 'folder', id: 'A' }), { ok: true });
    assert.deepEqual(opened.at(-1), ['folder', '/Lasco/Clients']);
    assert.equal((await call('drive-sync-locate', { kind: 'file', id: 'f9' })).available, false);
    assert.deepEqual(asked, ['folder:A', 'file:f9']);
  });

  it('an untrusted sender gets nothing', async () => {
    const { call } = setup({ trusted: false });
    assert.equal(await call('drive-sync-get-config'), null);
    assert.equal((await call('drive-sync-bind', { userId: 'u1' })).ok, false);
    assert.equal((await call('drive-sync-reveal', { kind: 'root' })).ok, false);
  });
});

describe('drive on demand', () => {
  const session = (over = {}) => ({ userId: 'u1', workspaceSlug: 'clad', workspaceName: 'CLAD', accessToken: 'a'.repeat(40), expiresAt: Date.now() + 60_000, ...over });
  function setup({ addon = true } = {}) {
    const store = createDriveSyncStore(path.join(tmp, 'c.json'));
    store.setMode('smart');
    store.setEnabled(true);
    const calls = [];
    const fake = {
      addDomain: async (o) => calls.push(['add', o.id, o.displayName]),
      removeDomain: async (id) => (calls.push(['remove', id]), '/kept'),
      signal: async (id) => calls.push(['signal', id]),
      rootPath: async () => '/Users/x/Library/CloudStorage/Lasco-CLAD',
    };
    const addonPath = path.join(tmp, 'addon.node');
    fs.writeFileSync(addonPath, '');
    const groupDir = path.join(tmp, 'group');
    const od = createDriveOnDemand({
      store,
      apiBase: 'https://app.lascoapp.com/__proxy_api',
      platform: 'darwin',
      osRelease: '24.6.0',
      addonPath: addon ? addonPath : null,
      loadAddon: () => fake,
      groupDir,
      setIntervalImpl: () => ({ unref() {} }),
      clearIntervalImpl: () => {},
    });
    return { store, od, calls, groupDir };
  }

  it('refuses malformed sessions', () => {
    assert.equal(cleanSession(session({ workspaceSlug: '../x' })), null);
    assert.equal(cleanSession(session({ expiresAt: Date.now() - 1 })), null);
    assert.equal(cleanSession(session({ accessToken: 'a b' })), null);
    assert.ok(cleanSession(session()));
  });

  it('creates the location and writes a private session with the API chosen by Desktop', async () => {
    const { od, calls, groupDir, store } = setup();
    assert.deepEqual(await od.setSession({ ...session(), apiBase: 'https://evil.example' }), { ok: true });
    const id = domainIdFor('u1', 'clad');
    assert.deepEqual(calls.slice(0, 2), [['add', id, 'CLAD'], ['signal', id]]);
    const file = path.join(groupDir, `session-${id}.json`);
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(saved.apiBase, 'https://app.lascoapp.com/__proxy_api');
    assert.equal(saved.refreshToken, undefined);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.equal(store.get().smart.rootPath, '/Users/x/Library/CloudStorage/Lasco-CLAD');
    // Nouveau jeton, même compte : pas de second emplacement.
    await od.setSession(session({ accessToken: 'b'.repeat(40) }));
    assert.equal(calls.filter((c) => c[0] === 'add').length, 1);
  });

  it('replaces the location for another account and clears the session on logout', async () => {
    const { od, calls, groupDir } = setup();
    await od.setSession(session());
    const first = domainIdFor('u1', 'clad');
    await od.setSession(session({ userId: 'u2' }));
    assert.ok(calls.some((c) => c[0] === 'remove' && c[1] === first));
    assert.equal(fs.existsSync(path.join(groupDir, `session-${first}.json`)), false);
    await od.setSession(null);
    assert.equal(fs.existsSync(path.join(groupDir, `session-${domainIdFor('u2', 'clad')}.json`)), false);
  });

  it('does nothing outside smart mode or without the native module', async () => {
    const a = setup();
    a.store.setMode('full');
    assert.equal((await a.od.setSession(session())).ok, false);
    const b = setup({ addon: false });
    assert.deepEqual(await b.od.setSession(session()), { ok: false, error: 'not-installed' });
  });

  it('removes the location when smart mode is turned off', async () => {
    const { od, calls, store } = setup();
    await od.setSession(session());
    store.setMode('full');
    await od.onConfigChange(store.publicConfig());
    assert.ok(calls.some((c) => c[0] === 'remove'));
    assert.equal(store.get().smart, null);
  });
});
