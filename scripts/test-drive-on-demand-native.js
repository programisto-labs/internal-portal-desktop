'use strict';

/**
 * Bout en bout du module natif de My Drive à la demande, sur la machine (CI Windows / Linux) :
 * vrai système de fichiers (Cloud Files / FUSE), vrai backend, cache, contenu servi par un faux
 * stockage. Les lectures passent par un autre processus : le fil JS doit rester libre pour fournir
 * le contenu (comme dans Lasco, où l'Explorateur / le gestionnaire de fichiers lit).
 *
 *   node scripts/build-drive-on-demand.mjs && node scripts/test-drive-on-demand-native.js
 */
const assert = require('node:assert/strict');
const cp = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createContentCache } = require('../src/drive-on-demand/cache');
const { buildTree } = require('../src/drive-on-demand/tree');

const platform = process.platform;
const name = { win32: 'lasco_cloud_files.node', linux: 'lasco_drive_fuse.node' }[platform];
if (!name) {
  console.log('Windows / Linux seulement');
  process.exit(0);
}
const addon = require(path.join(__dirname, '..', 'build', 'native', `${platform}-${process.arch}`, name));
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'lasco-od-native-'));
const root = path.join(work, 'Lasco - Test');

let downloads = 0;
const cache = createContentCache({
  dir: path.join(work, 'cache'),
  downloadUrl: async (id) => `https://storage.example/${id}`,
  fetchImpl: async (url) => {
    downloads += 1;
    return { ok: true, body: new Blob([`contenu de ${url.split('/').pop()}\n`]).stream() };
  },
});
let tree = null;
const ctx = {
  addon,
  domainId: 'lasco-test',
  rootPath: root,
  displayName: 'Test',
  cache,
  stateFile: path.join(work, 'state.json'),
  fileIdOf: (id) => tree && tree.get(id) && tree.get(id).fileId,
  fsImpl: fs,
  log: (...a) => console.log('[backend]', ...a),
};
const backend = platform === 'win32' ? require('../src/drive-on-demand/backend-windows').createWindowsBackend(ctx) : require('../src/drive-on-demand/backend-linux').createLinuxBackend(ctx);

const readOut = (file) =>
  new Promise((resolve, reject) => {
    cp.execFile(process.execPath, ['-e', 'process.stdout.write(require("fs").readFileSync(process.argv[1], "utf8"))', file], { timeout: 60000 }, (err, out) =>
      err ? reject(err) : resolve(out),
    );
  });
const writeOut = (file) =>
  new Promise((resolve) => {
    cp.execFile(process.execPath, ['-e', 'require("fs").writeFileSync(process.argv[1], "x")', file], { timeout: 60000 }, (err) => resolve(!err));
  });

const v1 = {
  rootFolderId: 'R',
  folders: [
    { id: 'A', parentId: 'R', name: 'Clients' },
    { id: 'B', parentId: 'A', name: 'Acme' },
  ],
  files: [
    { refId: 'f1', folderId: 'B', fileId: 'v1', fileName: 'devis.pdf', size: 14 },
    { refId: 'f2', folderId: 'R', fileId: 'v2', fileName: 'notes.txt', size: 14 },
  ],
};
const v2 = {
  rootFolderId: 'R',
  folders: [
    { id: 'A', parentId: 'R', name: 'Archives' },
    { id: 'B', parentId: 'A', name: 'Acme' },
  ],
  files: [{ refId: 'f1', folderId: 'B', fileId: 'v3', fileName: 'devis.pdf', size: 14 }],
};

(async () => {
  assert.deepEqual(await backend.start({ owned: false }), { ok: true });
  tree = buildTree(v1);
  await backend.apply(tree);
  const devis = path.join(root, 'Clients', 'Acme', 'devis.pdf');
  assert.equal(fs.statSync(devis).size, 14, 'taille annoncée avant tout téléchargement');
  assert.equal(downloads, 0, 'rien téléchargé avant l’ouverture');

  assert.equal(await readOut(devis), 'contenu de v1\n');
  assert.equal(await readOut(path.join(root, 'notes.txt')), 'contenu de v2\n');
  assert.equal(downloads, 2);
  assert.equal(await writeOut(path.join(root, 'notes.txt')), false, 'lecture seule');

  tree = buildTree(v2);
  await backend.apply(tree);
  await new Promise((r) => setTimeout(r, 1500));
  const moved = path.join(root, 'Archives', 'Acme', 'devis.pdf');
  assert.ok(fs.existsSync(moved), 'dossier renommé');
  assert.equal(fs.existsSync(path.join(root, 'notes.txt')), false, 'fichier retiré de My Drive');
  assert.equal(await readOut(moved), 'contenu de v3\n', 'nouvelle version');

  await backend.stop({ remove: true });
  if (platform === 'linux') assert.equal(fs.existsSync(root), false, 'point de montage retiré');
  else assert.ok(fs.existsSync(moved), 'fichier téléchargé gardé en fichier ordinaire');
  console.log('ok : My Drive à la demande,', platform);
  process.exit(0);
})().catch(async (err) => {
  console.error(err);
  await backend.stop({ remove: true }).catch(() => undefined);
  process.exit(1);
});
