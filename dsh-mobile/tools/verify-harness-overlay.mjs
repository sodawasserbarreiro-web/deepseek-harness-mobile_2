#!/usr/bin/env node
/**
 * Regression gate for the device-side harness overlay.
 *
 * Compiles HarnessOverlay.java with plain javac and runs it against synthetic
 * rootfs trees, so the logic that rewrites packages inside the container is
 * verified on a development host instead of only on a device. No network, no
 * Gradle, no Android SDK: a JDK on PATH plus the committed assets is enough.
 *
 * Usage (from the repository root):
 *   node dsh-mobile/tools/verify-harness-overlay.mjs
 *
 * Package name, version, and file paths all come from manifest.tsv so switching
 * the overlaid package does not break this gate.
 */

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const overlayDir = join(repoRoot, 'dsh-mobile', 'app', 'src', 'main', 'assets', 'harness-overlay')
const overlaySource = join(repoRoot, 'dsh-mobile', 'app', 'src', 'main', 'java', 'com', 'dshmobile', 'app', 'HarnessOverlay.java')
const assetsSource = join(repoRoot, 'dsh-mobile', 'app', 'src', 'main', 'java', 'com', 'dshmobile', 'app', 'HarnessOverlayAssets.java')
const runnerSource = join(repoRoot, 'dsh-mobile', 'tools', 'overlay-check', 'OverlayCheck.java')
const assetsRunnerSource = join(repoRoot, 'dsh-mobile', 'tools', 'overlay-check', 'OverlayAssetsCheck.java')
const contextStubSource = join(repoRoot, 'dsh-mobile', 'tools', 'overlay-check', 'android', 'content', 'Context.java')
const assetManagerStubSource = join(repoRoot, 'dsh-mobile', 'tools', 'overlay-check', 'android', 'content', 'res', 'AssetManager.java')
const nodeRuntimeSource = join(repoRoot, 'dsh-mobile', 'app', 'src', 'main', 'java', 'com', 'dshmobile', 'app', 'NodeRuntime.java')
const nodeRuntimeRunnerSource = join(repoRoot, 'dsh-mobile', 'tools', 'overlay-check', 'NodeRuntimeCheck.java')

function run(command, args, options = {}) {
  const stdio = options.stdio ?? ['ignore', 'pipe', 'inherit']
  if (process.platform === 'win32') {
    const quoted = args.map(arg => arg.includes(' ') ? `"${arg}"` : arg)
    return execFileSync(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', command, ...quoted], { ...options, stdio })
  }
  return execFileSync(command, args, { ...options, stdio })
}

async function sha256(file) {
  return createHash('sha256').update(await readFile(file)).digest('hex')
}

async function readManifest() {
  const raw = await readFile(join(overlayDir, 'manifest.tsv'), 'utf8').catch(() => {
    throw new Error('覆盖层清单不存在：先运行 node dsh-mobile/tools/build-harness-overlay.mjs')
  })
  const rows = raw.split('\n')
    .map(line => line.trim())
    .filter(line => line !== '' && !line.startsWith('#'))
    .map(line => {
      const [packageName, version, path, sha256Hex] = line.split('\t')
      if (packageName === undefined || version === undefined || path === undefined || sha256Hex === undefined) {
        throw new Error(`清单行格式错误: ${line}`)
      }
      return { packageName, version, path, sha256: sha256Hex }
    })
  if (rows.length === 0) throw new Error('覆盖层清单为空：先运行 node dsh-mobile/tools/build-harness-overlay.mjs')
  return rows
}

async function writeInstalledPackage(packageDir, packageName, version, marker, markerPath = 'lib/index.js') {
  const markerFile = join(packageDir, ...markerPath.split('/'))
  await mkdir(dirname(markerFile), { recursive: true })
  await writeFile(join(packageDir, 'package.json'), `${JSON.stringify({ name: packageName, version }, null, 2)}\n`, 'utf8')
  await writeFile(markerFile, marker, 'utf8')
}

async function writeInstalledCli(rootfsDir, version, moduleRoot = 'opt/node/lib/node_modules') {
  const cliDir = join(rootfsDir, ...moduleRoot.split('/'), '@deepseek-ai', 'dsh')
  await mkdir(cliDir, { recursive: true })
  await writeFile(join(cliDir, 'package.json'), `${JSON.stringify({ name: '@deepseek-ai/dsh', version }, null, 2)}\n`, 'utf8')
}

function runOverlay(classesDir, rootfsDir) {
  return run('java', ['-cp', classesDir, 'OverlayCheck', rootfsDir, overlayDir], { encoding: 'utf8' })
}

const failures = []
function check(condition, message) {
  if (condition) {
    console.log(`  ✓ ${message}`)
  } else {
    console.log(`  ✗ ${message}`)
    failures.push(message)
  }
}

async function main() {
  const manifest = await readManifest()
  const packageName = manifest[0].packageName
  const packageVersion = manifest[0].version
  const assetDir = packageName.replace(/^@/, '').replace('/', '-')
  const markerPath = manifest[0].path

  const scratch = await mkdtemp(join(tmpdir(), 'dsh-overlay-check-'))
  const classesDir = join(scratch, 'classes')
  const defaultVersionRunnerSource = join(scratch, 'OverlayDefaultVersionCheck.java')
  await mkdir(classesDir, { recursive: true })
  try {
    await writeFile(defaultVersionRunnerSource, [
      'import com.dshmobile.app.HarnessOverlay;',
      'import java.io.File;',
      'public class OverlayDefaultVersionCheck {',
      '  public static void main(String[] a) { System.out.print(HarnessOverlay.targetVersion(new File(a[0]))); }',
      '}',
    ].join('\n'), 'utf8')
    run('javac', ['-encoding', 'UTF-8', '-d', classesDir, runnerSource, overlaySource,
      assetsRunnerSource, assetsSource, contextStubSource, assetManagerStubSource,
      nodeRuntimeRunnerSource, nodeRuntimeSource, defaultVersionRunnerSource])
    console.log(`compiled HarnessOverlay + HarnessOverlayAssets + checks → ${classesDir}`)

    console.log('\nscenario: nested Android asset extraction (quirks + stale residue)')
    const assetsOut = run('java', ['-cp', classesDir, 'com.dshmobile.app.OverlayAssetsCheck', overlayDir, join(scratch, 'extracted-overlay')], { encoding: 'utf8' })
    check(assetsOut.includes('OVERLAY_ASSETS_EXTRACT=true'), `嵌套/怪癖资产展开干净完整、清单包 ${packageName}@${packageVersion} 文件齐全`)
    const nodeOut = run('java', ['-cp', classesDir, 'com.dshmobile.app.NodeRuntimeCheck', join(scratch, 'node-runtime')], { encoding: 'utf8' })
    check(nodeOut.includes('NODE_RUNTIME_CHECK=true'), 'Node 版本检查符合 ^24.22.3 || >=26.13.1（含 Alpine apk 版本库解析）')

    console.log('\nscenario: hoisted package')
    const hoistedRootfs = join(scratch, 'hoisted-rootfs')
    const hoistedPackage = join(hoistedRootfs, 'opt', 'node', 'lib', 'node_modules', ...packageName.split('/'))
    await writeInstalledPackage(hoistedPackage, packageName, packageVersion, '// upstream placeholder\n', markerPath)
    await writeInstalledCli(hoistedRootfs, packageVersion)
    const hoistedOut = runOverlay(classesDir, hoistedRootfs)
    check(hoistedOut.includes(`TARGET_VERSION=${packageVersion}`), '覆盖层声明的目标版本可读')
    check(hoistedOut.includes(`INSTALLED_HARNESS=${packageVersion}`), '读到容器内已装 harness 版本')
    check(hoistedOut.includes('NEEDS_BEFORE=true'), '首次运行需要覆盖')
    check(hoistedOut.includes('NEEDS_AFTER=false'), '覆盖后无需再覆盖（幂等）')
    const allHoistedOk = (await Promise.all(manifest.map(async row => {
      const file = join(hoistedPackage, ...row.path.split('/'))
      return await sha256(file) === row.sha256
        && await readFile(file, 'utf8') === await readFile(join(overlayDir, assetDir, ...row.path.split('/')), 'utf8')
    }))).every(Boolean)
    check(allHoistedOk, '清单内全部文件覆盖后与资产 sha256 / 内容一致')

    console.log('\nscenario: nested package + stale copy on another version')
    const nestedRootfs = join(scratch, 'nested-rootfs')
    const cliDir = join(nestedRootfs, 'opt', 'node', 'lib', 'node_modules', '@deepseek-ai', 'dsh')
    const nestedPackage = join(cliDir, 'node_modules', ...packageName.split('/'))
    const stalePackage = join(nestedRootfs, 'opt', 'node', 'lib', 'node_modules', ...packageName.split('/'))
    await writeInstalledPackage(nestedPackage, packageName, packageVersion, '// nested placeholder\n', markerPath)
    await writeInstalledPackage(stalePackage, packageName, '0.1.0-not-ours', '// stale copy must stay\n', markerPath)
    await writeInstalledCli(nestedRootfs, '0.1.0-not-ours')
    const nestedOut = runOverlay(classesDir, nestedRootfs)
    check(nestedOut.includes('INSTALLED_HARNESS=0.1.0-not-ours'), '读出不匹配的已装 harness 版本')
    check(nestedOut.includes('NEEDS_AFTER=false'), '嵌套副本被覆盖后一致')
    check(await sha256(join(nestedPackage, ...manifest[0].path.split('/'))) === manifest[0].sha256, '嵌套副本被覆盖为清单哈希')
    check(await readFile(join(stalePackage, ...manifest[0].path.split('/')), 'utf8') === '// stale copy must stay\n', '版本不符的陈旧副本未被改动')

    console.log('\nscenario: deeply nested under third-party dependency + /usr/local prefix')
    const deepRootfs = join(scratch, 'deep-rootfs')
    const deepPackage = join(deepRootfs, 'opt', 'node', 'lib', 'node_modules', 'third-party-a', 'node_modules', '@vendor', 'third-party-b', 'node_modules', ...packageName.split('/'))
    const usrLocalPackage = join(deepRootfs, 'usr', 'local', 'lib', 'node_modules', ...packageName.split('/'))
    const usrLocalCliVersion = packageVersion
    await writeInstalledPackage(deepPackage, packageName, packageVersion, '// deeply nested placeholder\n', markerPath)
    await writeInstalledPackage(usrLocalPackage, packageName, packageVersion, '// usr/local placeholder\n', markerPath)
    await writeInstalledCli(deepRootfs, usrLocalCliVersion, 'usr/local/lib/node_modules')
    const deepOut = runOverlay(classesDir, deepRootfs)
    check(deepOut.includes(`INSTALLED_HARNESS=${usrLocalCliVersion}`), '从 usr/local/lib/node_modules 读到 harness 版本')
    check(await sha256(join(deepPackage, ...manifest[0].path.split('/'))) === manifest[0].sha256, '嵌套在第三方依赖深处的同名包也被覆盖')
    check(await sha256(join(usrLocalPackage, ...manifest[0].path.split('/'))) === manifest[0].sha256, 'usr/local/lib/node_modules 下的顶层包也被覆盖')

    console.log('\nscenario: container without a harness install')
    const bareRootfs = join(scratch, 'bare-rootfs')
    await mkdir(join(bareRootfs, 'opt', 'node', 'lib', 'node_modules'), { recursive: true })
    const bareOut = runOverlay(classesDir, bareRootfs)
    check(bareOut.includes('INSTALLED_HARNESS=null'), '未安装时版本读作 null')
    check(bareOut.includes('NEEDS_BEFORE=false'), '未安装时不触发覆盖')
    check(bareOut.includes('TARGET_VERSION=' + packageVersion), '目标版本来自资产 harness-version.txt')

    console.log('\nscenario: /usr prefix (Alpine / apk) and default target version fallback')
    const usrRootfs = join(scratch, 'usr-rootfs')
    const usrPackage = join(usrRootfs, 'usr', 'lib', 'node_modules', ...packageName.split('/'))
    await writeInstalledPackage(usrPackage, packageName, packageVersion, '// usr placeholder\n', markerPath)
    await writeInstalledCli(usrRootfs, packageVersion, 'usr/lib/node_modules')
    const usrOut = runOverlay(classesDir, usrRootfs)
    check(usrOut.includes(`INSTALLED_HARNESS=${packageVersion}`), '从 usr/lib/node_modules 读到 harness 版本')
    check(usrOut.includes('NEEDS_AFTER=false'), 'usr/lib/node_modules 下的包覆盖后一致')
    const defaultVersionOut = run('java', ['-cp', classesDir, 'OverlayDefaultVersionCheck', join(scratch, 'no-overlay')], { encoding: 'utf8' }).trim()
    check(defaultVersionOut === '0.4.0-rc.2', 'harness-version.txt 缺失时回退 DEFAULT_TARGET_VERSION=0.4.0-rc.2')
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }

  if (failures.length > 0) {
    console.error(`\nharness overlay gate: ${failures.length} 项失败`)
    process.exitCode = 1
    return
  }
  console.log('\nharness overlay gate: 全部通过')
}

await main()
