'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { buildTree, diffTrees, reconcile, flattenTree, treeFromList, sanitizeName, ROOT_ID } = require('../src/drive-on-demand/tree');
const { createContentCache } = require('../src/drive-on-demand/cache');
const { createWindowsBackend } = require('../src/drive-on-demand/backend-windows');
const { createLinuxBackend } = require('../src/drive-on-demand/backend-linux');
const { createDriveOnDemand, domainIdFor } = require('../src/drive-on-demand');
const { createDriveSyncStore } = require('../src/drive-sync/store');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'lasco-od-'));
const listing = (over = {}) => ({
  rootFolderId: 'R',
  folders: [
    { id: 'A', parentId: 'R', name: 'Clients' },
    { id: 'B', parentId: 'A', name: 'Acme' },
  ],
  files: [
    { refId: 'f1', folderId: 'B', fileId: 'v1', fileName: 'devis.pdf', size: 10 },
    { refId: 'f2', folderId: 'R', fileId: 'v2', fileName: 'notes.txt', size: 3 },
  ],
  ...over,
});

describe('tree', () => {
  it('sanitizes names like the portal', () => {
    assert.equal(sanitizeName('a/b:c'), 'a_b_c');
    assert.equal(sanitizeName('CON.txt'), '_CON.txt');
    assert.equal(sanitizeName('..'), null);
    assert.equal(sanitizeName('nom. '), 'nom');
  });

  it('builds the exact hierarchy, with stable suffixes for duplicate names', () => {
    const t = buildTree(
      listing({
        files: [
          { refId: 'aaaaaa1', folderId: 'R', fileId: 'v1', fileName: 'Doc.pdf' },
          { refId: 'bbbbbb2', folderId: 'R', fileId: 'v2', fileName: 'doc.pdf' },
          { refId: 'c3', folderId: 'R', fileId: 'v3', fileName: 'Clients' },
        ],
      }),
    );
    const paths = flattenTree(t).map((e) => e.path);
    assert.deepEqual(paths.sort(), ['/Clients', '/Clients (c3)', '/Clients/Acme', '/Doc.pdf', '/doc (bbbbb2).pdf'].sort());
  });

  it('diffs moves, renames, new versions and removals', () => {
    const a = buildTree(listing());
    const b = buildTree(
      listing({
        folders: [
          { id: 'A', parentId: 'R', name: 'Clients 2026' },
          { id: 'B', parentId: 'A', name: 'Acme' },
        ],
        files: [{ refId: 'f1', folderId: 'R', fileId: 'v9', fileName: 'devis.pdf', size: 12 }],
      }),
    );
    const d = diffTrees(a, b);
    assert.deepEqual(d.removed.map((r) => r.entry.id), ['file:f2']);
    assert.ok(d.moved.some((m) => m.entry.id === 'folder:A'));
    assert.deepEqual(d.updated.map((e) => e.id), ['file:f1']);
  });

  it('round-trips through the saved list', () => {
    const t = buildTree(listing());
    const back = treeFromList(flattenTree(t).map(({ path: _p, ...e }) => e));
    assert.deepEqual([...back.keys()].sort(), [...t.keys()].sort());
  });
});

/** Disque simulé par des chemins : suffisant pour vérifier l'ordre des opérations de `reconcile`. */
function fakeDisk(initialTree) {
  const paths = new Map(); // chemin → id
  for (const e of flattenTree(initialTree)) paths.set(e.path.toLowerCase(), e.id);
  const p = (segs) => `/${segs.join('/')}`.toLowerCase();
  const log = [];
  return {
    paths,
    log,
    ops: {
      async create(parent, e) {
        const at = p([...parent, e.name]);
        if (paths.has(at)) return false;
        paths.set(at, e.id);
        log.push(['create', at]);
        return true;
      },
      async rename(from, to) {
        const a = p(from);
        const b = p(to);
        if (!paths.has(a) || paths.has(b)) return false;
        for (const [k, v] of [...paths]) {
          if (k === a || k.startsWith(`${a}/`)) {
            paths.delete(k);
            paths.set(b + k.slice(a.length), v);
          }
        }
        log.push(['rename', a, b]);
        return true;
      },
      async update(segs) {
        log.push(['update', p(segs)]);
        return true;
      },
      async remove(segs, e) {
        const at = p(segs);
        if (e.isDir && [...paths.keys()].some((k) => k.startsWith(`${at}/`))) return false;
        paths.delete(at);
        log.push(['remove', at]);
        return true;
      },
    },
  };
}

describe('reconcile', () => {
  const sorted = (m) => [...m.entries()].map(([k, v]) => `${k}=${v}`).sort();

  it('creates everything from scratch, parents first', async () => {
    const next = buildTree(listing());
    const disk = fakeDisk(treeFromList([]));
    const live = await reconcile(treeFromList([]), next, disk.ops);
    assert.deepEqual(sorted(disk.paths), sorted(new Map(flattenTree(next).map((e) => [e.path.toLowerCase(), e.id]))));
    assert.equal(live.size, next.size);
  });

  it('moves a renamed folder with its content, without recreating files', async () => {
    const prev = buildTree(listing());
    const next = buildTree(
      listing({
        folders: [
          { id: 'A', parentId: 'R', name: 'Archives' },
          { id: 'B', parentId: 'A', name: 'Acme' },
        ],
      }),
    );
    const disk = fakeDisk(prev);
    await reconcile(prev, next, disk.ops);
    assert.ok(disk.paths.has('/archives/acme/devis.pdf'));
    assert.equal(disk.log.filter((l) => l[0] === 'create').length, 0);
  });

  it('swaps two names through a temporary name', async () => {
    const prev = buildTree(listing({ files: [
      { refId: 'f1', folderId: 'R', fileId: 'v1', fileName: 'a.txt' },
      { refId: 'f2', folderId: 'R', fileId: 'v2', fileName: 'b.txt' },
    ] }));
    const next = buildTree(listing({ files: [
      { refId: 'f1', folderId: 'R', fileId: 'v1', fileName: 'b.txt' },
      { refId: 'f2', folderId: 'R', fileId: 'v2', fileName: 'a.txt' },
    ] }));
    const disk = fakeDisk(prev);
    await reconcile(prev, next, disk.ops);
    assert.equal(disk.paths.get('/b.txt'), 'file:f1');
    assert.equal(disk.paths.get('/a.txt'), 'file:f2');
  });

  it('keeps failed operations in the gap to retry later', async () => {
    const prev = buildTree(listing());
    const next = buildTree(listing({ files: [] }));
    const disk = fakeDisk(prev);
    disk.ops.remove = async () => false;
    const live = await reconcile(prev, next, disk.ops);
    assert.ok(live.has('file:f1'));
  });

  it('updates a new version in place and removes files gone from My Drive', async () => {
    const prev = buildTree(listing());
    const next = buildTree(listing({ files: [{ refId: 'f1', folderId: 'B', fileId: 'v5', fileName: 'devis.pdf', size: 20 }] }));
    const disk = fakeDisk(prev);
    const live = await reconcile(prev, next, disk.ops);
    assert.deepEqual(disk.log.find((l) => l[0] === 'update'), ['update', '/clients/acme/devis.pdf']);
    assert.ok(disk.log.some((l) => l[0] === 'remove' && l[1] === '/notes.txt'));
    assert.equal(live.get('file:f1').fileId, 'v5');
  });
});

describe('content cache', () => {
  const fakeFetch = (body) => async () => ({ ok: true, body: new Blob([body]).stream() });

  it('downloads once per version and serves from disk', async () => {
    let calls = 0;
    const cache = createContentCache({
      dir: tmp(),
      downloadUrl: async () => 'https://s3.example/x',
      fetchImpl: async (...a) => {
        calls += 1;
        return fakeFetch('hello')(...a);
      },
    });
    const [p1, p2] = await Promise.all([cache.ensure('v1'), cache.ensure('v1')]);
    assert.equal(p1, p2);
    assert.equal(fs.readFileSync(p1, 'utf8'), 'hello');
    await cache.ensure('v1');
    assert.equal(calls, 1);
  });

  it('refuses non-https URLs and unsafe ids, evicts the oldest first', async () => {
    const dir = tmp();
    const bad = createContentCache({ dir, downloadUrl: async () => 'http://x', fetchImpl: fakeFetch('x') });
    await assert.rejects(bad.ensure('v1'));
    assert.throws(() => bad.pathFor('../etc'));
    const cache = createContentCache({ dir, downloadUrl: async () => 'https://x', fetchImpl: fakeFetch('12345') });
    await cache.ensure('a');
    await cache.ensure('b');
    fs.utimesSync(path.join(dir, 'a'), new Date(1000), new Date(1000));
    const res = await cache.evict(5);
    assert.equal(res.removed, 1);
    assert.equal(fs.existsSync(path.join(dir, 'a')), false);
  });
});

/** Module Cloud Files simulé : les fantômes sont des fichiers ordinaires. */
function fakeCloudFiles() {
  const calls = [];
  let onFetch = null;
  const hydrated = new Set();
  return {
    calls,
    hydrated,
    fetch: (...a) => onFetch(...a),
    register: (o) => calls.push(['register', o.id]),
    connect: (root, cb) => {
      onFetch = cb;
      calls.push(['connect', root]);
    },
    disconnect: () => calls.push(['disconnect']),
    unregister: (root) => calls.push(['unregister', root]),
    transfer: (id, p) => calls.push(['transfer', id, fs.readFileSync(p, 'utf8')]),
    fail: (id) => calls.push(['fail', id]),
    createPlaceholders: (dir, items) =>
      items.map((it) => {
        const p = path.join(dir, it.name);
        if (fs.existsSync(p)) return -2147024713;
        if (it.isDir) fs.mkdirSync(p);
        else fs.writeFileSync(p, '');
        calls.push(['create', path.basename(p), it.identity]);
        return 0;
      }),
    updatePlaceholder: (p, o) => calls.push(['update', path.basename(p), o.identity]),
    revert: (p) => calls.push(['revert', path.basename(p)]),
    isHydrated: (p) => hydrated.has(path.basename(p)),
  };
}

describe('Windows backend', () => {
  function setup() {
    const root = path.join(tmp(), 'Lasco - Clad');
    const state = path.join(tmp(), 'state.json');
    const addon = fakeCloudFiles();
    const cache = createContentCache({
      dir: tmp(),
      downloadUrl: async () => 'https://x',
      fetchImpl: async () => ({ ok: true, body: new Blob(['contenu']).stream() }),
    });
    const backend = createWindowsBackend({ addon, domainId: 'lasco-x', rootPath: root, displayName: 'Clad', cache, stateFile: state, fsImpl: fs, log: () => {} });
    return { root, state, addon, backend };
  }

  it('registers, lays out placeholders and serves content on demand', async () => {
    const { root, addon, backend } = setup();
    assert.deepEqual(await backend.start({ owned: false }), { ok: true });
    await backend.apply(buildTree(listing()));
    assert.ok(fs.existsSync(path.join(root, 'Clients', 'Acme', 'devis.pdf')));
    assert.ok(addon.calls.some((c) => c[0] === 'create' && c[2] === 'file:f1|v1'));
    addon.fetch(7, 'file:f1|v1', 0, 10);
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(addon.calls.at(-1), ['transfer', 7, 'contenu']);
    addon.fetch(8, 'file:f1|../x', 0, 10);
    assert.deepEqual(addon.calls.at(-1), ['fail', 8]);
  });

  it('resumes from the saved state and applies only the difference', async () => {
    const { addon, backend } = setup();
    await backend.start({ owned: false });
    await backend.apply(buildTree(listing()));
    const before = addon.calls.length;
    await backend.apply(buildTree(listing()));
    assert.equal(addon.calls.length, before);
  });

  it('refuses a non-empty folder it does not own', async () => {
    const { root, backend } = setup();
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, 'perso.txt'), 'x');
    assert.deepEqual(await backend.start({ owned: false }), { ok: false, error: 'folder-not-empty' });
  });

  it('on removal keeps downloaded files as ordinary files and removes the rest', async () => {
    const { root, addon, backend } = setup();
    await backend.start({ owned: false });
    await backend.apply(buildTree(listing()));
    addon.hydrated.add('devis.pdf');
    await backend.stop({ remove: true });
    assert.ok(fs.existsSync(path.join(root, 'Clients', 'Acme', 'devis.pdf')));
    assert.equal(fs.existsSync(path.join(root, 'notes.txt')), false);
    assert.ok(addon.calls.some((c) => c[0] === 'revert'));
    assert.ok(addon.calls.some((c) => c[0] === 'unregister'));
  });
});

describe('Linux backend', () => {
  function setup() {
    const root = path.join(tmp(), 'Lasco - Clad');
    const calls = [];
    let hydrate = null;
    const addon = {
      setTree: (t) => calls.push(['tree', t]),
      mount: (mp, name, cb) => {
        hydrate = cb;
        calls.push(['mount', mp, name]);
      },
      unmount: () => calls.push(['unmount']),
      complete: (slot, p, err) => calls.push(['complete', slot, p && fs.readFileSync(p, 'utf8'), err]),
    };
    const cache = createContentCache({
      dir: tmp(),
      downloadUrl: async () => 'https://x',
      fetchImpl: async () => ({ ok: true, body: new Blob(['abc']).stream() }),
    });
    let tree = null;
    const backend = createLinuxBackend({
      addon,
      domainId: 'lasco-x',
      rootPath: root,
      cache,
      fileIdOf: (id) => tree && tree.get(id) && tree.get(id).fileId,
      fsImpl: fs,
      execFileImpl: (_c, _a, cb) => cb(null),
      log: () => {},
    });
    return { root, calls, backend, hydrate: (...a) => hydrate(...a), setTree: (t) => (tree = t) };
  }

  it('mounts on an empty folder, serves the tree and hydrates on open', async () => {
    const s = setup();
    assert.deepEqual(await s.backend.start(), { ok: true });
    const t = buildTree(listing());
    s.setTree(t);
    await s.backend.apply(t);
    const served = s.calls.filter((c) => c[0] === 'tree').at(-1)[1];
    assert.deepEqual(served.map((e) => e.path), ['/Clients', '/Clients/Acme', '/Clients/Acme/devis.pdf', '/notes.txt']);
    s.hydrate(3, 'file:f1');
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(s.calls.at(-1), ['complete', 3, 'abc', 0]);
    s.hydrate(4, 'file:unknown');
    assert.deepEqual(s.calls.at(-1), ['complete', 4, null, 2]);
    await s.backend.stop({ remove: true });
    assert.ok(s.calls.some((c) => c[0] === 'unmount'));
    assert.equal(fs.existsSync(s.root), false);
  });

  it('refuses a non-empty folder', async () => {
    const s = setup();
    fs.mkdirSync(s.root, { recursive: true });
    fs.writeFileSync(path.join(s.root, 'x'), 'x');
    assert.deepEqual(await s.backend.start(), { ok: false, error: 'folder-not-empty' });
  });
});

describe('virtual drive (Windows / Linux)', () => {
  function setup(platform = 'linux') {
    const dir = tmp();
    const store = createDriveSyncStore(path.join(dir, 'drive.json'));
    store.setMode('smart');
    store.setEnabled(true);
    const backends = [];
    const od = createDriveOnDemand({
      store,
      platform,
      apiBase: 'https://app.example/__proxy_api',
      addonPath: __filename,
      loadAddon: () => ({}),
      cacheRoot: path.join(dir, 'cache'),
      stateDir: dir,
      homeDir: dir,
      fsImpl: { ...fs, existsSync: () => true },
      fetchImpl: async (url) => {
        const u = new URL(url);
        const data = u.pathname.endsWith('/overview')
          ? { root: { _id: 'R' } }
          : u.pathname.endsWith('/folders/R')
            ? { subfolders: [], files: [{ _id: 'f1', fileId: 'v1', fileName: 'a.txt', size: 1 }] }
            : {};
        return { ok: true, status: 200, json: async () => ({ data }) };
      },
      setIntervalImpl: () => null,
      clearIntervalImpl: () => {},
      createBackend: (ctx) => {
        const b = { ctx, applied: [], stopped: [] };
        b.start = async () => ({ ok: true });
        b.apply = async (t) => b.applied.push(t);
        b.stop = async (o) => b.stopped.push(o);
        backends.push(b);
        return b;
      },
    });
    return { od, store, backends, dir };
  }
  const session = (over = {}) => ({ userId: 'u1', workspaceSlug: 'clad', workspaceName: 'Clad', accessToken: 'x'.repeat(40), expiresAt: Date.now() + 600000, ...over });

  it('starts in the default folder, then lists My Drive into the backend', async () => {
    const { od, store, backends, dir } = setup();
    assert.deepEqual(await od.setSession(session()), { ok: true });
    await od.signal();
    assert.equal(backends[0].ctx.rootPath, path.join(dir, 'Lasco - Clad'));
    assert.equal(store.get().smart.domainId, domainIdFor('u1', 'clad'));
    const t = backends[0].applied.at(-1);
    assert.ok(t.has('file:f1') && t.has(ROOT_ID));
    assert.equal(backends[0].ctx.fileIdOf('file:f1'), 'v1');
    assert.equal(od.status().folderChoosable, true);
    // Chemin d'un élément : seulement s'il est posé dans l'emplacement.
    assert.equal(await od.locate('root'), path.join(dir, 'Lasco - Clad'));
    assert.equal(await od.locate('file:f1'), path.join(dir, 'Lasco - Clad', 'a.txt'));
    assert.equal(await od.locate('file:absent'), null);
  });

  it('stops without removing on logout, removes when another account signs in', async () => {
    const { od, backends } = setup('win32');
    await od.setSession(session());
    await od.setSession(null);
    assert.deepEqual(backends[0].stopped, [{ remove: false }]);
    await od.setSession(session());
    await od.setSession(session({ userId: 'u2' }));
    assert.deepEqual(backends[1].stopped, [{ remove: true }]);
  });

  it('moves to a chosen empty folder and refuses a non-empty one', async () => {
    const { od, store, backends, dir } = setup();
    await od.setSession(session());
    const full = path.join(dir, 'plein');
    fs.mkdirSync(full);
    fs.writeFileSync(path.join(full, 'x'), 'x');
    assert.equal((await od.setFolder(full)).error, 'folder-not-empty');
    const target = path.join(dir, 'MyDrive');
    assert.equal((await od.setFolder(target)).ok, true);
    assert.equal(store.get().smartFolder, target);
    assert.equal(backends.at(-1).ctx.rootPath, target);
  });
});
