#!/usr/bin/env node
/**
 * My Drive à la demande (docs/drive-on-demand.md) : compile le module natif de la plateforme.
 *
 * - macOS : extension File Provider + module (scripts/build-file-provider.mjs).
 * - Windows : native/windows/cloud-files (Cloud Files, cldapi), MSVC.
 * - Linux : native/linux/drive-fuse (FUSE 3), paquet `libfuse3-dev` et `pkg-config` requis.
 *
 * N-API : ABI stable, compilé contre les en-têtes de Node installés (pas ceux d'Electron).
 * Sortie : build/native/<plateforme>-<arch>/<module>.node, embarqué par `afterPack`.
 * `--arch=x64|arm64` pour une autre architecture (compilateur croisé requis). `--optional` :
 * un échec ne fait pas échouer le build (Intelligente alors indisponible dans ce build).
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const archArg = args.find((a) => a.startsWith('--arch='))
const arch = archArg ? archArg.slice('--arch='.length) : process.arch
const optional = args.includes('--optional')

const MODULES = {
  win32: { dir: path.join(ROOT, 'native', 'windows', 'cloud-files'), name: 'lasco_cloud_files' },
  linux: { dir: path.join(ROOT, 'native', 'linux', 'drive-fuse'), name: 'lasco_drive_fuse' },
}

if (process.platform === 'darwin') {
  execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'build-file-provider.mjs')], { stdio: 'inherit' })
  process.exit(0)
}

const mod = MODULES[process.platform]
if (!mod) {
  console.log(`[drive-on-demand] ${process.platform} : rien à compiler`)
  process.exit(0)
}

const require = createRequire(import.meta.url)
let gyp
try {
  gyp = require.resolve('node-gyp/bin/node-gyp.js')
} catch {
  // node-gyp livré avec npm (Windows : à côté de node.exe ; ailleurs : lib/node_modules)
  const bin = path.dirname(process.execPath)
  gyp = [path.join(bin, 'node_modules'), path.join(bin, '..', 'lib', 'node_modules')]
    .map((d) => path.join(d, 'npm', 'node_modules', 'node-gyp', 'bin', 'node-gyp.js'))
    .find((p) => fs.existsSync(p))
  if (!gyp) {
    console.error('[drive-on-demand] node-gyp introuvable')
    process.exit(optional ? 0 : 1)
  }
}

const out = path.join(ROOT, 'build', 'native', `${process.platform}-${arch}`)
try {
  execFileSync(process.execPath, [gyp, 'rebuild', `--arch=${arch}`, '--release'], { cwd: mod.dir, stdio: 'inherit' })
  fs.mkdirSync(out, { recursive: true })
  fs.copyFileSync(path.join(mod.dir, 'build', 'Release', `${mod.name}.node`), path.join(out, `${mod.name}.node`))
  console.log(`[drive-on-demand] ${path.relative(ROOT, path.join(out, `${mod.name}.node`))}`)
} catch (err) {
  console.error(`[drive-on-demand] échec de la compilation : ${err.message}`)
  if (!optional) process.exit(1)
}
