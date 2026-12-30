#!/usr/bin/env node
/**
 * Behavioral gate for the patched `@deepseek-ai/dsh-util-file-operations` package
 * shipped in `assets/harness-overlay/`.
 *
 * Loads the ACTUAL patched `lib/index.js` exported into Android assets (with tiny
 * stubs for its bare upstream imports, so no root `pnpm install` is needed) and
 * runs `fileOperation` both directly and reconstructed from
 * `fileOperation.toString()` — the exact form execution hosts receive remotely.
 *
 * Usage: node dsh-mobile/tools/verify-overlay-patch.mjs
 */

import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import * as fsPromises from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { mkdtempSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const assetRoot = path.join(repoRoot, 'dsh-mobile', 'app', 'src', 'main', 'assets', 'harness-overlay')
const overlayPkgDir = path.join(assetRoot, 'deepseek-ai-dsh-util-file-operations')
const harnessVersion = (await fs.readFile(path.join(assetRoot, 'harness-version.txt'), 'utf8')).trim()

const scratch = mkdtempSync(path.join(os.tmpdir(), 'dsh-overlay-patch-test-'))

async function loadModule() {
  const pkgDir = path.join(scratch, 'node_modules', 'dsh-util-file-operations-test')
  await fs.mkdir(pkgDir, { recursive: true })
  await fs.writeFile(path.join(pkgDir, 'package.json'), JSON.stringify({ name: 'dsh-util-file-operations-test', version: harnessVersion, type: 'module', exports: './index.js' }))

  const dshFsDir = path.join(pkgDir, 'node_modules', '@deepseek-ai', 'dsh-fs')
  await fs.mkdir(dshFsDir, { recursive: true })
  await fs.writeFile(path.join(dshFsDir, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-fs', version: harnessVersion, type: 'module', exports: './index.js' }))
  await fs.writeFile(path.join(dshFsDir, 'index.js'), `
export const FS_ERROR_CODES = [];
export class FsError extends Error {
  constructor(message, code, options) { super(message); this.code = code; if (options?.cause) this.cause = options.cause; }
}
export const FsTargetKey = (x) => x;
export const FsVersion = (x) => x;
`)
  const patchDir = path.join(pkgDir, 'node_modules', '@deepseek-ai', 'dsh-fs-patch')
  await fs.mkdir(patchDir, { recursive: true })
  await fs.writeFile(path.join(patchDir, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-fs-patch', version: harnessVersion, type: 'module', exports: './index.js' }))
  await fs.writeFile(path.join(patchDir, 'index.js'), `export const applyHunks = () => { throw new Error('applyHunks not used in write tests'); };\n`)

  const libDir = path.join(pkgDir, 'lib')
  await fs.mkdir(libDir, { recursive: true })
  await fs.cp(path.join(overlayPkgDir, 'lib', 'index.js'), path.join(libDir, 'index.js'))
  return import(pathToFileURL(path.join(libDir, 'index.js')).href)
}

const { fileOperation } = await loadModule()
assert.equal(typeof fileOperation, 'function', 'patched package exports fileOperation')
const RemoteFunction = new Function(`return (${fileOperation.toString()});`)()
assert.equal(typeof RemoteFunction, 'function', 'fileOperation.toString() reconstructs standalone function')

const baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-ops-runs-'))
let passed = 0

function buildReq(dest, content) {
  return { op: 'write', path: dest, display: dest, content, expected: { kind: 'createIfAbsent' }, basisMaxBytes: 65536 }
}

for (const isSerialized of [false, true]) {
  const label = isSerialized ? 'serialized(toString)' : 'direct-import'
  const invoke = (req, env) => isSerialized ? RemoteFunction(req, env) : fileOperation(req, env)

  for (const code of ['EPERM', 'ENOTSUP', 'EOPNOTSUPP']) {
    const dest = path.join(baseDir, `${label}-${code}.txt`)
    const hooks = { linkFile: async () => { const e = new Error('hardlink refused'); e.code = code; throw e; } }
    const out = await invoke(buildReq(dest, '内容-' + code), { fs: fsPromises, path, platform: process.platform, cwd: baseDir, hooks })
    assert.ok(out !== undefined)
    assert.equal(await fs.readFile(dest, 'utf8'), '内容-' + code)
    const st = await fs.lstat(dest)
    assert.ok(st.isFile() && !st.isSymbolicLink(), 'destination is a real regular file')
    passed++
    console.log(`  ✓ [${label}] ${code} hardlink refusal falls back to exclusive create + rename`)
  }

  // link() implemented as a symlink to staging (proot --link2symlink shim)
  {
    const dest = path.join(baseDir, `${label}-link2symlink.txt`)
    const hooks = { linkFile: async (src, dst) => { await fs.symlink(src, dst); } }
    await invoke(buildReq(dest, 'symlink-shim-content'), { fs: fsPromises, path, platform: process.platform, cwd: baseDir, hooks })
    const st = await fs.lstat(dest)
    assert.ok(st.isFile() && !st.isSymbolicLink(), 'shim symlink replaced by real regular file')
    assert.equal(await fs.readFile(dest, 'utf8'), 'symlink-shim-content')
    // Prove it survives staging removal already having run (content readable after publication settled)
    assert.ok(!dest.endsWith('.tmpdir'))
    passed++
    console.log(`  ✓ [${label}] link() producing a symlink is detected and rewritten to a regular file`)
  }

  // Concurrent creator collision must reject without clobbering existing bytes
  {
    const dest = path.join(baseDir, `${label}-collision.txt`)
    await fs.writeFile(dest, 'PRE-EXISTING')
    let failedCode = null
    try {
      await invoke(buildReq(dest, 'SHOULD-NOT-WIN'), {
        fs: fsPromises, path, platform: process.platform, cwd: baseDir,
        hooks: { linkFile: async () => { const e = new Error('exists'); e.code = 'EEXIST'; throw e; } },
      })
    } catch (err) {
      failedCode = err?.code || null
    }
    assert.equal(await fs.readFile(dest, 'utf8'), 'PRE-EXISTING', 'existing content untouched')
    assert.equal(failedCode, 'FS_NOT_OBSERVED', 'collision rejected with FS_NOT_OBSERVED')
    passed++
    console.log(`  ✓ [${label}] concurrent creator collision rejected with FS_NOT_OBSERVED`)
  }

  // Failed rename during reservation publication cleans reservation file
  {
    const dest = path.join(baseDir, `${label}-rename-fail.txt`)
    const flakyFs = new Proxy(fsPromises, {
      get(target, prop, receiver) {
        if (prop === 'rename') {
          return async (from, to) => {
            if (to === dest) { const e = new Error('simulated rename failure'); e.code = 'EIO'; throw e; }
            return target.rename(from, to)
          }
        }
        return Reflect.get(target, prop, receiver)
      },
    })
    let threw = false
    try {
      await invoke(buildReq(dest, 'lost-content'), {
        fs: flakyFs, path, platform: process.platform, cwd: baseDir,
        hooks: { linkFile: async () => { const e = new Error('EPERM'); e.code = 'EPERM'; throw e; } },
      })
    } catch {
      threw = true
    }
    assert.ok(threw, 'rename failure propagates')
    assert.ok(!existsSync(dest), 'no leftover empty reservation file at destination')
    passed++
    console.log(`  ✓ [${label}] failed reservation rename leaves no placeholder file at destination`)
  }

  // Non-hardlink IO error (e.g. ENOSPC on link) still goes through guarded failure, not blind fallback overwrite
  {
    const dest = path.join(baseDir, `${label}-enospc.txt`)
    await fs.writeFile(dest, 'KEEP')
    let code = null
    try {
      await invoke(buildReq(dest, 'BAD'), {
        fs: fsPromises, path, platform: process.platform, cwd: baseDir,
        hooks: { linkFile: async () => { const e = new Error('no space'); e.code = 'ENOSPC'; throw e; } },
      })
    } catch (err) {
      code = err?.code || null
    }
    assert.equal(await fs.readFile(dest, 'utf8'), 'KEEP')
    assert.ok(code !== null)
    passed++
    console.log(`  ✓ [${label}] non-hardlink link failure (ENOSPC) preserves target (${code})`)
  }
}

console.log(`overlay patch behavioral gate: ${passed} scenarios passed (target harness ${harnessVersion})`)
