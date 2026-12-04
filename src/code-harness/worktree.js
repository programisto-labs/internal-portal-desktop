'use strict';

/**
 * Worktrees des harnais de code : un harnais lancé alors qu'un autre travaille déjà dans le dossier du projet
 * part dans sa propre copie de travail git, sur sa branche, pour que les deux ne s'écrasent pas.
 *
 * - Claude Code et Cursor créent le leur (`--worktree <nom>`) : Claude dans `<projet>/.claude/worktrees/<nom>`
 *   (fichiers de `.worktreeinclude` recopiés), Cursor dans `~/.cursor/worktrees/<dépôt>/<nom>` (préparation de
 *   `.cursor/worktrees.json`).
 * - Codex et Vibe n'en ont pas : Desktop le crée (`git worktree add`) hors du projet et recopie les fichiers
 *   ignorés listés dans `.worktreeinclude`, comme Claude Code.
 * - Une conversation (thread) garde son worktree d'un lancement à l'autre : une session ne reprend que dans le
 *   dossier où elle a démarré.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');

const NAME_RE = /^lasco-[a-f0-9]{8,16}$/;
const MAX_INCLUDE_FILES = 200;
const MAX_INCLUDE_BYTES = 50 * 1024 * 1024;

function git(cwd, args, env, timeout = 30000) {
  return new Promise((resolve) => {
    execFile('git', ['-C', cwd, ...args], { env, timeout, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ ok: !err, lines: String(stdout || '').split('\n').filter(Boolean), stderr: String(stderr || '') });
    });
  });
}

function newWorktreeName() {
  return `lasco-${crypto.randomBytes(5).toString('hex')}`;
}

/** Dossier du worktree que le harnais crée lui-même (`--worktree <nom>`), `null` s'il n'en crée pas. */
function nativeWorktreePath(harness, root, name, home = os.homedir()) {
  if (harness === 'claude-code') return path.join(root, '.claude', 'worktrees', name);
  if (harness === 'cursor') return path.join(home, '.cursor', 'worktrees', path.basename(root), name);
  return null;
}

/**
 * Pur : où lancer le harnais.
 * - `reuse` : la conversation a déjà un worktree sur ce projet (dossier encore présent) ;
 * - `none` : personne d'autre dans le dossier du projet ;
 * - `native` : le harnais crée son worktree (`--worktree`) ;
 * - `git` : Desktop crée le worktree.
 */
function planWorktree({ harness, projectId, conversationId, runs, nativeSupported, exists = fs.existsSync }) {
  const all = [...runs];
  if (conversationId) {
    const previous = all
      .filter((r) => r.conversationId === conversationId && r.projectId === projectId && r.worktree?.path)
      .sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0))[0];
    if (previous && exists(previous.worktree.path)) return { mode: 'reuse', worktree: previous.worktree };
  }
  const busy = all.some((r) => r.projectId === projectId && r.status === 'running' && !r.worktree);
  if (!busy) return { mode: 'none' };
  const name = newWorktreeName();
  return nativeSupported ? { mode: 'native', name, harness } : { mode: 'git', name };
}

/** Pur : fichiers à recopier = ceux qui correspondent à `.worktreeinclude` ET sont ignorés par git. */
function intersectIncluded(matching, ignored) {
  const keep = new Set(ignored);
  return matching.filter((file) => keep.has(file) && !file.split('/').includes('..'));
}

/** Recopie les fichiers ignorés listés dans `.worktreeinclude` (`.env`…), bornée en nombre et en taille. */
async function copyWorktreeInclude(root, dir, env) {
  const includeFile = path.join(root, '.worktreeinclude');
  if (!fs.existsSync(includeFile)) return [];
  const [matching, ignored] = await Promise.all([
    git(root, ['ls-files', '--others', '--ignored', `--exclude-from=${includeFile}`], env),
    git(root, ['ls-files', '--others', '--ignored', '--exclude-standard'], env),
  ]);
  const files = intersectIncluded(matching.lines, ignored.lines).slice(0, MAX_INCLUDE_FILES);
  const copied = [];
  let total = 0;
  for (const file of files) {
    const from = path.join(root, file);
    try {
      const stat = fs.lstatSync(from);
      if (!stat.isFile() || total + stat.size > MAX_INCLUDE_BYTES) continue;
      total += stat.size;
      const to = path.join(dir, file);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
      copied.push(file);
    } catch {
      // Fichier illisible ou déjà présent : ignoré.
    }
  }
  return copied;
}

/** Codex, Vibe : worktree créé par Desktop, hors du projet, sur une branche `lasco/<nom>` partie de HEAD. */
async function createGitWorktree({ root, name, baseDir, env }) {
  if (!NAME_RE.test(name)) return { ok: false, message: 'Nom de copie de travail invalide.' };
  const dir = path.join(baseDir, crypto.createHash('sha1').update(root).digest('hex').slice(0, 10), name);
  const branch = `lasco/${name}`;
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  const res = await git(root, ['worktree', 'add', '-b', branch, dir, 'HEAD'], env, 120000);
  if (!res.ok) return { ok: false, message: res.stderr.trim().split('\n').pop() || 'git worktree add a échoué.' };
  await copyWorktreeInclude(root, dir, env).catch(() => []);
  return { ok: true, worktree: { name, path: dir, branch, createdBy: 'lasco' } };
}

/**
 * Claude Code range son worktree dans le projet (`.claude/worktrees/`) : exclu localement (`.git/info/exclude`,
 * jamais commité) pour qu'il n'apparaisse pas comme fichier non suivi du dossier principal.
 */
async function excludeLocally(root, pattern, env) {
  const res = await git(root, ['rev-parse', '--git-common-dir'], env);
  if (!res.ok || !res.lines[0]) return false;
  const gitDir = path.resolve(root, res.lines[0]);
  const file = path.join(gitDir, 'info', 'exclude');
  const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  if (current.split('\n').some((line) => line.trim() === pattern)) return true;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${current && !current.endsWith('\n') ? '\n' : ''}${pattern}\n`);
  return true;
}

/** Branche du worktree et commit où elle est partie (premier mouvement de la branche), pour lister ses fichiers. */
async function readWorktree(dir, env) {
  if (!dir || !fs.existsSync(dir)) return null;
  const head = await git(dir, ['rev-parse', '--abbrev-ref', 'HEAD'], env);
  const branch = head.ok ? head.lines[0] : null;
  if (!branch || branch === 'HEAD') return { branch: null, base: null };
  const reflog = await git(dir, ['reflog', 'show', '--format=%H', branch, '--'], env);
  const base = reflog.ok && reflog.lines.length ? reflog.lines[reflog.lines.length - 1] : null;
  return { branch, base: /^[a-f0-9]{40,64}$/.test(base || '') ? base : null };
}

module.exports = {
  planWorktree,
  nativeWorktreePath,
  createGitWorktree,
  readWorktree,
  intersectIncluded,
  copyWorktreeInclude,
  excludeLocally,
  newWorktreeName,
};
