'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { createGitRunner } = require('../src/code-workspace/git');
const { createCloudSync, folderName } = require('../src/code-workspace/cloud-sync');

const git = createGitRunner({ getEnv: async () => ({ ...process.env }) });
const sh = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();

function makeRepo() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lasco-sync-src-')));
  sh(dir, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'un\n');
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-q', '-m', 'premier');
  sh(dir, 'branch', 'autre');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'un modifié\n');
  fs.writeFileSync(path.join(dir, 'nouveau.txt'), 'pas suivi\n');
  return dir;
}

test('nom de dossier sûr', () => {
  assert.equal(folderName('../../etc'), 'etc');
  assert.equal(folderName('Mon App!'), 'Mon-App-');
  assert.equal(folderName(''), 'projet');
});

test('aller-retour : branches, travail non commité, fichiers non suivis', async () => {
  const src = makeRepo();
  const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lasco-sync-dst-')));
  const sync = createCloudSync({ git, fsp: fs.promises, pickFolder: async () => parent });
  const headBefore = sh(src, 'rev-parse', 'HEAD');
  const statusBefore = sh(src, 'status', '--porcelain');

  const out = await sync.exportBundle(src);
  assert.equal(out.branch, 'main');
  assert.ok(out.bundle instanceof Uint8Array && out.bundle.length > 0);
  // La copie de travail et l'index d'origine ne bougent pas.
  assert.equal(sh(src, 'rev-parse', 'HEAD'), headBefore);
  assert.equal(sh(src, 'status', '--porcelain'), statusBefore);

  const res = await sync.importBundle({ name: 'mon-projet', bytes: out.bundle, branch: out.branch, snapshot: out.snapshot });
  const root = res.root;
  assert.equal(path.basename(root), 'mon-projet');
  assert.equal(fs.readFileSync(path.join(root, 'a.txt'), 'utf8'), 'un modifié\n');
  assert.equal(fs.readFileSync(path.join(root, 'nouveau.txt'), 'utf8'), 'pas suivi\n');
  assert.equal(sh(root, 'rev-parse', 'HEAD'), headBefore);
  assert.equal(sh(root, 'symbolic-ref', '--short', 'HEAD'), 'main');
  assert.match(sh(root, 'branch', '--list', 'autre'), /autre/);
  const status = sh(root, 'status', '--porcelain');
  assert.equal(sh(root, 'diff', '--name-only'), 'a.txt');
  assert.equal(sh(root, 'diff', '--cached', '--name-only'), '');
  assert.match(status, /\?\? nouveau\.txt/);

  // Un dossier déjà présent n'est jamais écrasé.
  await assert.rejects(sync.importBundle({ name: 'mon-projet', bytes: out.bundle, branch: 'main', snapshot: out.snapshot }), /existe déjà/);
});

test('refuse un contenu qui n’est pas un bundle git, et un instantané incohérent', async () => {
  const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lasco-sync-bad-')));
  const sync = createCloudSync({ git, fsp: fs.promises, pickFolder: async () => parent });
  await assert.rejects(sync.importBundle({ name: 'x', bytes: Buffer.from('pas un bundle'), branch: 'main', snapshot: 'a'.repeat(40) }), /illisible/);
  const src = makeRepo();
  const out = await sync.exportBundle(src);
  await assert.rejects(sync.importBundle({ name: 'y', bytes: out.bundle, branch: 'main', snapshot: 'b'.repeat(40) }), /incohérente/);
  assert.equal(fs.existsSync(path.join(parent, 'y')), false);
});

test('annulé quand aucun dossier n’est choisi', async () => {
  const src = makeRepo();
  const sync = createCloudSync({ git, fsp: fs.promises, pickFolder: async () => null });
  const out = await sync.exportBundle(src);
  assert.deepEqual(await sync.importBundle({ name: 'z', bytes: out.bundle, branch: 'main', snapshot: out.snapshot }), { cancelled: true });
});
