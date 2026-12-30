#!/usr/bin/env node
/**
 * Export the patched harness packages into the Android app's assets so the
 * container installs one pinned upstream dsh release and then receives this
 * repository's runtime patches over it.
 *
 * Starting with dsh 0.4.x the shared guarded-write publication moved out of
 * `dsh-fs-local` into `@deepseek-ai/dsh-util-file-operations` (`fileOperation`).
 * This script downloads that exact published npm package and applies the
 * mobile hard-link-free / symlink-link fallback patch directly to `lib/index.js`
 * inside `fileOperation`'s body, because `fileOperation`'s source text is
 * serialized onto execution hosts (`env.fs` / `env.path` only, no module-scope
 * helpers may be referenced).
 *
 * Usage (from the repository root; needs `curl` and `tar` on PATH, Node 24):
 *   node dsh-mobile/tools/build-harness-overlay.mjs [--harness-version 0.4.0-rc.2] [--registry https://registry.npmjs.org]
 *
 * Environment equivalents: HARNESS_OVERLAY_VERSION, HARNESS_OVERLAY_NPM_REGISTRY.
 */

import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { cp, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Harness packages patched for mobile proot containers; each version must equal harnessVersion. */
const OVERLAY_PACKAGES = ['@deepseek-ai/dsh-util-file-operations']

/** Payload copied into the APK. */
const SHIP = ['lib', 'package.json']

/** Exact snippet in `@deepseek-ai/dsh-util-file-operations` 0.4.0-rc.2 `lib/index.js`. */
const ORIGINAL_PUBLISH_ANCHOR = `\t\t\tif (options.createIfAbsent === true) try {
\t\t\t\tawait (hooks.linkFile ?? fs.link)(tempPath, path);
\t\t\t} catch (error) {
\t\t\t\tawait guardedCreateFailure(error, path, display);
\t\t\t}`

/**
 * Inline, serialization-safe replacement: helpers live inside the function
 * body and use only `env.fs` (`fs`) and closure-local `fail` /
 * `guardedCreateFailure` / `hooks`. Fallback uses `open('wx')` reservation plus
 * `rename` over our own reservation, cleans reservation on failure, and repairs
 * proot `--link2symlink` implementations where `link()` silently creates a
 * symlink to staging instead of a hard link.
 */
const PATCHED_PUBLISH_SNIPPET = `\t\t\tif (options.createIfAbsent === true) {
\t\t\t\tconst inspectTarget = (target) => (hooks.inspectPublicationTarget ?? ((p) => fs.lstat(p, { bigint: true })))(target);
\t\t\t\tconst linkRefused = (error) => error instanceof Error && "code" in error && (error.code === "EPERM" || error.code === "ENOTSUP" || error.code === "EOPNOTSUPP");
\t\t\t\tconst publishExclusive = async () => {
\t\t\t\t\tlet reservation;
\t\t\t\t\ttry {
\t\t\t\t\t\treservation = await fs.open(path, "wx", 0o600);
\t\t\t\t\t} catch (error) {
\t\t\t\t\t\treturn await guardedCreateFailure(error, path, display);
\t\t\t\t\t}
\t\t\t\t\ttry {
\t\t\t\t\t\tawait reservation.close();
\t\t\t\t\t\tawait fs.rename(tempPath, path);
\t\t\t\t\t} catch (error) {
\t\t\t\t\t\ttry {
\t\t\t\t\t\t\tawait fs.rm(path, { force: true });
\t\t\t\t\t\t} catch (cleanupError) { /* reservation removal failure must not replace the publication error */ }
\t\t\t\t\t\tthrow error;
\t\t\t\t\t}
\t\t\t\t};
\t\t\t\tlet linked = false;
\t\t\t\ttry {
\t\t\t\t\tawait (hooks.linkFile ?? fs.link)(tempPath, path);
\t\t\t\t\tlinked = true;
\t\t\t\t} catch (error) {
\t\t\t\t\tif (!linkRefused(error)) await guardedCreateFailure(error, path, display);
\t\t\t\t}
\t\t\t\tif (linked) {
\t\t\t\t\tconst committed = await inspectTarget(path).catch(() => void 0);
\t\t\t\t\tif (committed && committed.isSymbolicLink && committed.isSymbolicLink()) {
\t\t\t\t\t\ttry {
\t\t\t\t\t\t\tawait fs.unlink(path);
\t\t\t\t\t\t} catch (unlinkError) { /* exclusive reservation below handles concurrent creators */ }
\t\t\t\t\t\tawait publishExclusive();
\t\t\t\t\t} else if (!committed || typeof committed.isFile !== "function" || !committed.isFile()) {
\t\t\t\t\t\tthrow fail("FS_NOT_REGULAR_FILE", \`cannot write "\${display}": published entry is not a regular file\`);
\t\t\t\t\t}
\t\t\t\t} else {
\t\t\t\t\tawait publishExclusive();
\t\t\t\t}
\t\t\t\tconst published = await inspectTarget(path);
\t\t\t\tif (!published || typeof published.isFile !== "function" || !published.isFile()) throw fail("FS_NOT_REGULAR_FILE", \`cannot write "\${display}": published entry is not a regular file\`);
\t\t\t}`

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const assetRoot = join(repoRoot, 'dsh-mobile', 'app', 'src', 'main', 'assets', 'harness-overlay')

function argValue(flag, envName, fallback) {
  const eq = process.argv.find(a => a.startsWith(flag + '='))
  if (eq) return eq.slice(flag.length + 1)
  const i = process.argv.indexOf(flag)
  if (i !== -1 && process.argv[i + 1]) return process.argv[i + 1]
  return process.env[envName] || fallback
}

const harnessVersion = argValue('--harness-version', 'HARNESS_OVERLAY_VERSION', '0.4.0-rc.2')
const registry = argValue('--registry', 'HARNESS_OVERLAY_NPM_REGISTRY', 'https://registry.npmjs.org').replace(/\/+$/, '')

/** Asset directory name for a package name, without characters Android assets cannot hold. */
function assetDirName(packageName) {
  return packageName.replace(/^@/, '').replaceAll('/', '-')
}

/** Recursively list files under a directory as POSIX-relative paths. */
async function listFiles(root, current = root) {
  const entries = await readdir(current, { withFileTypes: true })
  const found = []
  for (const entry of entries) {
    const absolute = join(current, entry.name)
    if (entry.isDirectory()) found.push(...await listFiles(root, absolute))
    else if (entry.isFile()) found.push(relative(root, absolute).split(sep).join('/'))
  }
  return found.sort()
}

/** SHA-256 of a file, lowercase hex. */
async function sha256(file) {
  return createHash('sha256').update(await readFile(file)).digest('hex')
}

/** Download an npm package tarball via curl into dest. */
async function downloadTarball(packageName, version, dest) {
  const unscopedName = packageName.split('/')[1]
  const basename = `${unscopedName}-${version}.tgz`
  const url = `${registry}/${packageName}/-/${basename}`
  execFileSync('curl', ['-fsSL', '--retry', '3', '--max-time', '120', '-o', dest, url], { stdio: ['ignore', 'inherit', 'inherit'] })
}

/** Fail when a produced asset is untracked-but-ignored so Git would drop it from a commit. */
async function assertNotIgnored(files) {
  const inGit = (() => {
    try {
      return execFileSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() === 'true'
    } catch {
      return false
    }
  })()
  if (!inGit) return
  const ignored = []
  for (const file of files) {
    try {
      execFileSync('git', ['check-ignore', '-q', '--', file], { cwd: repoRoot, stdio: ['ignore', 'ignore', 'ignore'] })
      ignored.push(file)
    } catch {
      // Exit status 1 means not ignored.
    }
  }
  if (ignored.length > 0) {
    throw new Error(`覆盖层资产被 .gitignore 忽略，提交后会缺失：\n  ${ignored.join('\n  ')}`)
  }
}

/** Apply the mobile publication patch to one package's lib/index.js; return file list. */
async function applyPackagePatch(packageName, extracted) {
  if (packageName !== '@deepseek-ai/dsh-util-file-operations') {
    throw new Error(`${packageName}: no mobile patch defined for this package`)
  }
  const indexFile = join(extracted, 'lib', 'index.js')
  const source = await readFile(indexFile, 'utf8')
  const occurrences = source.split(ORIGINAL_PUBLISH_ANCHOR).length - 1
  if (occurrences !== 1) {
    throw new Error(`${packageName}: expected exactly one publication anchor, found ${occurrences} (upstream code changed?)`)
  }
  await writeFile(indexFile, source.replace(ORIGINAL_PUBLISH_ANCHOR, PATCHED_PUBLISH_SNIPPET), 'utf8')
}

async function main() {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-overlay-'))
  try {
    await rm(assetRoot, { recursive: true, force: true })
    await mkdir(assetRoot, { recursive: true })

    const rows = []
    let bytes = 0
    const produced = [join(assetRoot, 'manifest.tsv'), join(assetRoot, 'harness-version.txt')]
    for (const packageName of OVERLAY_PACKAGES) {
      const tgz = join(scratch, `${assetDirName(packageName)}.tgz`)
      await downloadTarball(packageName, harnessVersion, tgz)
      const extractDir = join(scratch, assetDirName(packageName) + '-extract')
      await mkdir(extractDir, { recursive: true })
      execFileSync('tar', ['-xzf', tgz, '-C', extractDir], { stdio: ['ignore', 'inherit', 'inherit'] })
      const extracted = join(extractDir, 'package')
      const manifest = JSON.parse(await readFile(join(extracted, 'package.json'), 'utf8'))
      if (manifest.name !== packageName || manifest.version !== harnessVersion) {
        throw new Error(`${packageName}: tarball declares ${manifest.name}@${manifest.version}, expected @${harnessVersion}`)
      }

      await applyPackagePatch(packageName, extracted)
      const target = join(assetRoot, assetDirName(packageName))
      for (const shipped of SHIP) {
        await cp(join(extracted, shipped), join(target, shipped), { recursive: true })
      }
      let files = 0
      for (const relPath of await listFiles(target)) {
        const absolute = join(target, ...relPath.split('/'))
        produced.push(absolute)
        rows.push(`${packageName}\t${manifest.version}\t${relPath}\t${await sha256(absolute)}`)
        bytes += (await stat(absolute)).size
        files += 1
      }
      console.log(`overlay: ${packageName}@${manifest.version} (patched) → ${relative(repoRoot, target)} (${String(files)} file(s))`)
    }

    await writeFile(
      join(assetRoot, 'manifest.tsv'),
      `# harness overlay manifest: package\tversion\tpath\tsha256\n${rows.join('\n')}\n`,
      'utf8',
    )
    await writeFile(join(assetRoot, 'harness-version.txt'), `${harnessVersion}\n`, 'utf8')
    await assertNotIgnored(produced)
    console.log(`overlay manifest: ${String(rows.length)} entry(ies), ${String(bytes)} bytes, harness ${harnessVersion}`)
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

await main()
