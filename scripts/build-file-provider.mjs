#!/usr/bin/env node
/**
 * My Drive à la demande, macOS (docs/drive-on-demand.md) : compile l'extension File Provider et le
 * module natif du processus principal, en universel (arm64 + x86_64).
 *
 * Sortie : build/native/darwin/LascoFileProvider.appex, build/native/darwin/lasco_file_provider.node
 * `afterPack` les place dans Lasco.app et signe l'extension avec ses propres entitlements.
 * Hors macOS : ne fait rien.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const SRC = path.join(ROOT, 'native', 'macos')
const OUT = path.join(ROOT, 'build', 'native', 'darwin')
const ARCHS = ['arm64', 'x86_64']
const MIN_MACOS = '13.0'

if (process.platform !== 'darwin') {
  console.log('[file-provider] hors macOS : rien à compiler')
  process.exit(0)
}

const run = (cmd, args) => execFileSync(cmd, args, { stdio: ['ignore', 'inherit', 'inherit'] })
const version = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version

fs.rmSync(OUT, { recursive: true, force: true })
const tmp = path.join(OUT, 'tmp')
fs.mkdirSync(tmp, { recursive: true })

// --- Extension ---
const extSrc = path.join(SRC, 'file-provider')
const sources = fs.readdirSync(path.join(extSrc, 'Sources')).filter((f) => f.endsWith('.swift')).map((f) => path.join(extSrc, 'Sources', f))
const slices = ARCHS.map((arch) => {
  const out = path.join(tmp, `LascoFileProvider-${arch}`)
  run('swiftc', [
    '-target', `${arch}-apple-macos${MIN_MACOS}`, '-parse-as-library', '-application-extension',
    '-module-name', 'LascoFileProvider', '-O', '-Xlinker', '-e', '-Xlinker', '_NSExtensionMain',
    '-framework', 'FileProvider', '-framework', 'UniformTypeIdentifiers', ...sources, '-o', out,
  ])
  return out
})
const appex = path.join(OUT, 'LascoFileProvider.appex')
fs.mkdirSync(path.join(appex, 'Contents', 'MacOS'), { recursive: true })
run('lipo', ['-create', ...slices, '-output', path.join(appex, 'Contents', 'MacOS', 'LascoFileProvider')])
const plist = fs.readFileSync(path.join(extSrc, 'Info.plist'), 'utf8').replaceAll('__VERSION__', version)
fs.writeFileSync(path.join(appex, 'Contents', 'Info.plist'), plist)

// --- Module natif ---
const nodeInclude = path.join(path.dirname(path.dirname(process.execPath)), 'include', 'node')
if (!fs.existsSync(path.join(nodeInclude, 'node_api.h'))) throw new Error(`en-têtes N-API introuvables : ${nodeInclude}`)
const addonSlices = ARCHS.map((arch) => {
  const out = path.join(tmp, `lasco_file_provider-${arch}.node`)
  run('clang', [
    '-x', 'objective-c', '-fobjc-arc', '-O2', '-Wall', '-DNODE_GYP_MODULE_NAME=lasco_file_provider', '-DNAPI_VERSION=8',
    `-mmacosx-version-min=${MIN_MACOS}`, '-arch', arch, '-bundle', '-undefined', 'dynamic_lookup',
    `-I${nodeInclude}`, '-framework', 'Foundation', '-framework', 'FileProvider',
    path.join(SRC, 'file-provider-addon', 'addon.m'), '-o', out,
  ])
  return out
})
run('lipo', ['-create', ...addonSlices, '-output', path.join(OUT, 'lasco_file_provider.node')])

fs.rmSync(tmp, { recursive: true, force: true })
console.log(`[file-provider] ${path.relative(ROOT, appex)} et lasco_file_provider.node prêts`)
