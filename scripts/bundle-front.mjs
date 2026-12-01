#!/usr/bin/env node
/**
 * Build the TanStack client and copy it into resources/front.
 *
 *   node scripts/bundle-front.mjs --repo /path/to/internal-portal --ref main
 *
 * The source checkout is not switched or edited. The build runs in a detached
 * worktree next to that repo, never under .claude/wt-*.
 *
 * The client is built with NEXT_PUBLIC_API_URL=/__proxy_api so fetches stay on
 * the app:// origin and Electron proxies them. SOURCE_COMMIT stamps version.json.
 *
 * The portal's build-time flags (NEXT_PUBLIC_*) are inlined into the bundle, as
 * in the web image (docker/Dockerfile of internal-portal). Lasco Code is on by
 * default: Desktop is where its native bridge lives. The service worker is
 * always off (never in Desktop). Other flags pass through when set:
 * LASCO_FRONT_<NAME> or NEXT_PUBLIC_<NAME> in the environment.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FRONT_COMPAT = 1;
const here = path.dirname(fileURLToPath(import.meta.url));
const desktopRoot = path.resolve(here, '..');

function arg(name, fallback = '') {
  const index = process.argv.indexOf(name);
  if (index === -1 || !process.argv[index + 1]) return fallback;
  return process.argv[index + 1];
}

function hasFlag(name) {
  return process.argv.includes(name);
}

function run(cmd, args, options) {
  const result = spawnSync(cmd, args, { stdio: 'inherit', ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${cmd} ${args.join(' ')} exited ${result.status}`);
  }
}

/** Both prefixes inline to the same value in the portal's vite config; VITE_* wins. */
function publicFlag(name, fallback) {
  const value = process.env[`LASCO_FRONT_${name}`] || process.env[`NEXT_PUBLIC_${name}`] || fallback;
  return value ? { [`NEXT_PUBLIC_${name}`]: value, [`VITE_${name}`]: value } : {};
}

/** Build-time flags of the web image that the embedded front must carry too. */
const PASSTHROUGH_FLAGS = [
  'PERSISTED_QUERY_CACHE_ENABLED',
  'SENTRY_DSN',
  'SENTRY_ENVIRONMENT',
  'SENTRY_TRACES_SAMPLE_RATE',
  'POSTHOG_KEY',
  'POSTHOG_HOST',
];

function fail(message) {
  console.error(`[bundle-front] ${message}`);
  process.exit(1);
}

const repoArg = arg('--repo');
if (!repoArg) fail('pass --repo pointing at the internal-portal checkout');
const repo = path.resolve(repoArg);
const ref = arg('--ref', 'main');
const outDir = path.resolve(arg('--out', path.join(desktopRoot, 'resources', 'front')));
if (!fs.existsSync(path.join(repo, '.git'))) {
  fail('pass --repo pointing at the internal-portal checkout');
}

const rev = spawnSync('git', ['-C', repo, 'rev-parse', '--verify', ref], { encoding: 'utf8' });
if (rev.status !== 0) fail(`ref not found: ${ref}`);
const sha = rev.stdout.trim();
const short = sha.slice(0, 12);

const worktree = path.resolve(arg('--worktree', path.join(path.dirname(repo), `ipf-bundle-${short}`)));
const repoResolved = path.resolve(repo);
if (worktree === repoResolved || worktree.startsWith(repoResolved + path.sep)) {
  fail('worktree must sit outside the source checkout');
}
if (worktree.split(path.sep).includes('.claude') || worktree.includes(`${path.sep}.claude${path.sep}wt-`)) {
  fail('refusing a worktree under .claude/wt-*');
}

const keep = hasFlag('--keep-worktree');
let created = false;

function cleanup() {
  if (keep || !created) return;
  spawnSync('git', ['-C', repo, 'worktree', 'remove', '--force', worktree], { stdio: 'inherit' });
}

try {
  if (!fs.existsSync(path.join(worktree, '.git'))) {
    fs.mkdirSync(path.dirname(worktree), { recursive: true });
    run('git', ['-C', repo, 'worktree', 'add', '--detach', worktree, sha]);
    created = true;
  } else {
    const current = spawnSync('git', ['-C', worktree, 'rev-parse', 'HEAD'], { encoding: 'utf8' });
    if (current.stdout.trim() !== sha) fail(`worktree ${worktree} is not at ${sha}`);
  }

  linkModules(repoResolved, worktree);
  copyPackageDists(repoResolved, worktree);

  const env = {
    ...process.env,
    SOURCE_COMMIT: sha,
    NEXT_PUBLIC_API_URL: '/__proxy_api',
    VITE_API_URL: '/__proxy_api',
    NEXT_PUBLIC_OAUTH_REDIRECT_ORIGIN: arg('--oauth-origin', process.env.LASCO_OAUTH_REDIRECT_ORIGIN || 'https://app.lascoapp.com'),
    VITE_OAUTH_REDIRECT_ORIGIN: arg('--oauth-origin', process.env.LASCO_OAUTH_REDIRECT_ORIGIN || 'https://app.lascoapp.com'),
    NEXT_PUBLIC_API_ORIGIN: arg('--api-origin', process.env.LASCO_API_ORIGIN || 'https://api.lascoapp.com'),
    VITE_API_ORIGIN: arg('--api-origin', process.env.LASCO_API_ORIGIN || 'https://api.lascoapp.com'),
    ...publicFlag('CODE_WORKSPACE_ENABLED', 'true'),
    // Sans ce flag, le portail n'offre pas ArtCraft et télécharge les fichiers Office au lieu de les ouvrir.
    // L'API décide toujours par l'intégration ArtCraft de l'entité ; les éditeurs passent par le proxy /artcraft.
    ...publicFlag('ARTCRAFT_ENABLED', 'true'),
    NEXT_PUBLIC_SERVICE_WORKER_ENABLED: 'false',
    VITE_SERVICE_WORKER_ENABLED: 'false',
    ...Object.assign({}, ...PASSTHROUGH_FLAGS.map((name) => publicFlag(name))),
    ARTCRAFT_BUNDLE: 'false',
    NODE_ENV: 'production',
  };
  run('node', ['apps/frontend/scripts/write-version-json.mjs'], { cwd: worktree, env });
  run('npm', ['--prefix', 'apps/frontend', 'run', 'build:tanstack'], {
    cwd: worktree,
    env: { ...env, NODE_OPTIONS: env.NODE_OPTIONS || '--max-old-space-size=8192' },
  });

  const publicDir = path.join(worktree, 'apps/frontend/.output/public');
  const shell = path.join(publicDir, '_shell.html');
  if (!fs.existsSync(shell)) fail(`client shell missing at ${shell}`);

  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(outDir), { recursive: true });
  fs.cpSync(publicDir, outDir, { recursive: true });

  let version = { sha: 'unknown', builtAt: new Date().toISOString(), version: 'unknown' };
  try {
    version = JSON.parse(fs.readFileSync(path.join(outDir, 'version.json'), 'utf8'));
  } catch (_) {
    // version.json is optional; the manifest still records the git sha.
  }
  const manifest = {
    compat: FRONT_COMPAT,
    version: typeof version.version === 'string' ? version.version : 'unknown',
    sha,
    builtAt: typeof version.builtAt === 'string' ? version.builtAt : new Date().toISOString(),
    ref,
    apiBaseBuild: '/__proxy_api',
    oauthRedirectOrigin: env.VITE_OAUTH_REDIRECT_ORIGIN,
    apiOrigin: env.VITE_API_ORIGIN,
    artcraftBundled: false,
    codeWorkspaceEnabled: env.VITE_CODE_WORKSPACE_ENABLED === 'true',
    artcraftEnabled: env.VITE_ARTCRAFT_ENABLED === 'true',
  };
  fs.writeFileSync(path.join(outDir, 'front-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  fs.writeFileSync(path.join(outDir, '.gitkeep'), '');
  console.log(`[bundle-front] ${outDir} sha=${sha} compat=${FRONT_COMPAT}`);
} catch (error) {
  cleanup();
  fail(error instanceof Error ? error.message : String(error));
}
cleanup();

function cloneDir(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  // macOS: APFS clone (cheap). Linux (CI): real copy, reflinked when the filesystem can. A symlinked
  // node_modules would resolve the workspace packages from the source checkout instead.
  const args = process.platform === 'darwin' ? ['-cR', from, to] : ['-a', '--reflink=auto', from, to];
  const cloned = spawnSync('cp', args, { stdio: 'inherit' });
  if (cloned.status === 0) return;
  fs.symlinkSync(from, to, 'dir');
}

function linkModules(source, target) {
  const pairs = [
    'node_modules',
    path.join('apps', 'frontend', 'node_modules'),
    path.join('apps', 'frontend', 'start', 'node_modules'),
  ];
  for (const relative of pairs) {
    const from = path.join(source, relative);
    const to = path.join(target, relative);
    if (!fs.existsSync(from) || fs.existsSync(to)) continue;
    cloneDir(from, to);
  }
}

/** Gitignored package builds the Vite aliases import (`packages/shared/dist`). */
function copyPackageDists(source, target) {
  const packagesDir = path.join(source, 'packages');
  if (!fs.existsSync(packagesDir)) return;
  for (const name of fs.readdirSync(packagesDir)) {
    const from = path.join(packagesDir, name, 'dist');
    const to = path.join(target, 'packages', name, 'dist');
    if (!fs.existsSync(from) || fs.existsSync(to)) continue;
    cloneDir(from, to);
  }
}
