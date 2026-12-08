'use strict';

/**
 * « Travailler en local » (Lasco Code) : a Cloud project comes to this computer as a git bundle and goes
 * back the same way. Contract with the portal: docs/code-workspace.md, « Projets du Cloud en local ».
 *
 * The bundle carries every branch and tag plus `refs/lasco/sync`, a snapshot commit of the working copy
 * (uncommitted and untracked files included, made with a temporary index: the real index and HEAD are
 * never touched). On arrival, the branch is checked out and the snapshot's files are written on top, so
 * uncommitted work stays uncommitted. The page never names a path: the destination folder is chosen here.
 */

const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { HostOpsError } = require('../host-ops/paths');
const { tail, isValidBranchName } = require('./git');

const MAX_BUNDLE_BYTES = 200 * 1024 * 1024;
const BUNDLE_TIMEOUT_MS = 5 * 60 * 1000;
const SYNC_REF = 'refs/lasco/sync';
const BUNDLE_HEADER = /^# v[23] git bundle\n/;
const SHA_RE = /^[a-f0-9]{40,64}$/;
const COMMIT_ID = ['-c', 'user.name=Lasco', '-c', 'user.email=code@lascoapp.com', '-c', 'commit.gpgsign=false'];

function folderName(name) {
  const clean = String(name || '').trim().replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[.-]+/, '').slice(0, 100);
  return clean || 'projet';
}

function toBuffer(bytes) {
  if (Buffer.isBuffer(bytes)) return bytes;
  if (bytes instanceof Uint8Array) return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes instanceof ArrayBuffer) return Buffer.from(bytes);
  throw new HostOpsError('invalid_request', 'Contenu du projet invalide.');
}

function createCloudSync({ git, fsp, pickFolder, tmpDir = os.tmpdir() }) {
  async function must(root, args, message, options) {
    const res = await git.run(root, args, { timeoutMs: BUNDLE_TIMEOUT_MS, ...(options || {}) });
    if (res.code !== 0) throw new HostOpsError('git_failed', tail(res.stderr) || message);
    return String(res.stdout).trim();
  }

  async function tempFile(suffix) {
    const dir = await fsp.mkdtemp(path.join(tmpDir, 'lasco-code-'));
    return { dir, file: path.join(dir, `b_${crypto.randomBytes(8).toString('hex')}${suffix}`) };
  }

  /** Copy of the Cloud project arriving on this computer. Returns the new folder (real path). */
  async function importBundle({ name, bytes, branch, snapshot }) {
    const content = toBuffer(bytes);
    if (content.length === 0 || content.length > MAX_BUNDLE_BYTES) throw new HostOpsError('too_large', 'Projet trop volumineux pour être copié (200 Mo au plus).');
    if (!BUNDLE_HEADER.test(content.subarray(0, 20).toString('latin1'))) throw new HostOpsError('invalid_request', 'Copie du projet illisible.');
    if (typeof snapshot !== 'string' || !SHA_RE.test(snapshot)) throw new HostOpsError('invalid_request', 'Copie du projet illisible.');
    const wantedBranch = typeof branch === 'string' && branch && isValidBranchName(branch) ? branch : null;

    const folder = folderName(name);
    const parent = await pickFolder({ title: `Où travailler sur « ${folder} » ?`, buttonLabel: 'Copier ici' });
    if (!parent) return { cancelled: true };
    const parentReal = await fsp.realpath(parent);
    const dest = path.join(parentReal, folder);
    if (await fsp.lstat(dest).then(() => true).catch(() => false)) {
      throw new HostOpsError('destination_exists', `Le dossier ${dest} existe déjà.`);
    }

    const tmp = await tempFile('.bundle');
    try {
      await fsp.writeFile(tmp.file, content, { mode: 0o600 });
      await fsp.mkdir(dest);
      await must(dest, ['init', '-q'], 'git init a échoué.');
      await must(dest, ['bundle', 'verify', '-q', tmp.file], 'Copie du projet invalide.');
      await must(
        dest,
        ['fetch', '-q', '--no-tags', '--update-head-ok', tmp.file, '+refs/heads/*:refs/heads/*', '+refs/tags/*:refs/tags/*', `+${SYNC_REF}:${SYNC_REF}`],
        'La copie du projet a échoué.',
        { optionalLocks: true },
      );
      const snap = await must(dest, ['rev-parse', '--verify', `${SYNC_REF}^{commit}`], 'Instantané introuvable.');
      if (snap !== snapshot) throw new HostOpsError('invalid_request', 'Copie du projet incohérente.');
      const parentCommit = await git.run(dest, ['rev-parse', '--verify', '-q', `${snap}^`]);
      const base = parentCommit.code === 0 ? String(parentCommit.stdout).trim() : null;
      if (wantedBranch) {
        await must(dest, ['symbolic-ref', 'HEAD', `refs/heads/${wantedBranch}`], 'Branche introuvable.');
      } else if (base) {
        await must(dest, ['update-ref', '--no-deref', 'HEAD', base], 'Branche introuvable.');
      }
      // Fichiers de l'instantané (travail non commité compris), puis index = HEAD : les changements restent à valider.
      await must(dest, ['read-tree', '-u', '--reset', snap], 'Écriture des fichiers impossible.');
      const head = await git.run(dest, ['rev-parse', '--verify', '-q', 'HEAD']);
      if (head.code === 0) await must(dest, ['reset', '-q'], 'Index impossible à préparer.');
      else await must(dest, ['read-tree', '--empty'], 'Index impossible à préparer.');
      return { root: await fsp.realpath(dest) };
    } catch (err) {
      await fsp.rm(dest, { recursive: true, force: true }).catch(() => undefined);
      throw err;
    } finally {
      await fsp.rm(tmp.dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /** Local copy going back to the Cloud: every branch and tag plus a snapshot of the working copy. */
  async function exportBundle(root) {
    const branchRes = await git.run(root, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
    const branch = branchRes.code === 0 ? String(branchRes.stdout).trim() || null : null;
    const index = await tempFile('.index');
    const out = await tempFile('.bundle');
    try {
      const env = { GIT_INDEX_FILE: index.file };
      const head = await git.run(root, ['rev-parse', '--verify', '-q', 'HEAD']);
      const headSha = head.code === 0 ? String(head.stdout).trim() : null;
      if (headSha) await must(root, ['read-tree', headSha], 'Lecture du projet impossible.', { env });
      await must(root, ['add', '-A'], 'Lecture des fichiers impossible.', { env });
      const tree = await must(root, ['write-tree'], 'Instantané impossible.', { env });
      const snapshot = await must(
        root,
        [...COMMIT_ID, 'commit-tree', tree, ...(headSha ? ['-p', headSha] : []), '-m', 'Instantané Lasco Code'],
        'Instantané impossible.',
      );
      await must(root, ['update-ref', SYNC_REF, snapshot], 'Instantané impossible.');
      await must(root, ['bundle', 'create', '-q', out.file, '--branches', '--tags', SYNC_REF], 'Copie du projet impossible.', { optionalLocks: true });
      const stat = await fsp.stat(out.file);
      if (stat.size > MAX_BUNDLE_BYTES) throw new HostOpsError('too_large', 'Projet trop volumineux pour être renvoyé (200 Mo au plus).');
      const bundle = await fsp.readFile(out.file);
      return { bundle: new Uint8Array(bundle.buffer, bundle.byteOffset, bundle.byteLength), branch, snapshot, size: stat.size };
    } finally {
      await fsp.rm(index.dir, { recursive: true, force: true }).catch(() => undefined);
      await fsp.rm(out.dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  return { importBundle, exportBundle };
}

module.exports = { createCloudSync, folderName, MAX_BUNDLE_BYTES, SYNC_REF };
