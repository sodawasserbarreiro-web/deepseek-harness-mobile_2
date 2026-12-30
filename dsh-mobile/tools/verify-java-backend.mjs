#!/usr/bin/env node
/**
 * Offline pure-JDK regression gate for dsh-mobile Java backend helpers.
 *
 * Compiles MiniJson / ReleaseAssetPicker / DistroSpec / WorkspaceEnv /
 * RootfsExtractor with javac and runs BackendCheck assertions on synthetic
 * rootfs trees, a two-layer OCI image tar.xz (with gzip layers, whiteouts,
 * symlinks, hardlinks and a path-traversal entry) and plain tar.gz / tar.xz.
 *
 * Usage (from repository root):
 *   node dsh-mobile/tools/verify-java-backend.mjs
 */

import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const javaDir = join(repoRoot, 'dsh-mobile', 'app', 'src', 'main', 'java', 'com', 'dshmobile', 'app')
const checkSource = join(repoRoot, 'dsh-mobile', 'tools', 'overlay-check', 'BackendCheck.java')
const sources = ['MiniJson.java', 'ReleaseAssetPicker.java', 'DistroSpec.java', 'WorkspaceEnv.java',
  'RootfsExtractor.java'].map(name => join(javaDir, name))

function run(command, args, options = {}) {
  return execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], ...options })
}

async function collectJars(roots) {
  const matches = []
  const wanted = /^(.+)-(\d+(?:\.\d+)*)\.jar$/
  const allowed = new Set(['commons-compress', 'xz', 'commons-io', 'commons-lang3', 'commons-codec'])
  async function walk(dir, depth) {
    if (depth > 9 || !existsSync(dir)) return
    let entries = []
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (entry.name === 'transforms' || entry.name.startsWith('gradle-api')) continue
        await walk(full, depth + 1)
      } else if (entry.isFile() && entry.name.endsWith('.jar')) {
        const m = wanted.exec(entry.name)
        if (m && allowed.has(m[1])) matches.push({ name: m[1], version: m[2], path: full })
      }
    }
  }
  for (const root of roots) await walk(root, 0)
  const best = new Map()
  for (const item of matches) {
    const prev = best.get(item.name)
    if (!prev || compareVersion(item.version, prev.version) > 0) best.set(item.name, item)
  }
  return [...best.values()].map(item => item.path).sort()
}

function compareVersion(a, b) {
  const pa = a.split('.').map(Number)
  const pb = b.split('.').map(Number)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0)
    if (d !== 0) return d
  }
  return 0
}

const PYTHON_FIXTURE = String.raw`
import hashlib, io, json, os, sys, tarfile

work, oci_out, plain_out, node_out = sys.argv[1:5]
blobs_root = os.path.join(work, 'oci-layout')
blobs_dir = os.path.join(blobs_root, 'blobs', 'sha256')
os.makedirs(blobs_dir, exist_ok=True)

def make_layer(entries):
    raw = io.BytesIO()
    with tarfile.open(fileobj=raw, mode='w') as tf:
        for kind, name, content, mode, extra in entries:
            info = tarfile.TarInfo(name)
            info.mode = mode
            if kind == 'dir':
                info.type = tarfile.DIRTYPE
                tf.addfile(info)
            elif kind == 'file':
                data = content.encode('utf-8')
                info.size = len(data)
                tf.addfile(info, io.BytesIO(data))
            elif kind == 'symlink':
                info.type = tarfile.SYMTYPE
                info.linkname = extra
                tf.addfile(info)
            elif kind == 'hardlink':
                info.type = tarfile.LNKTYPE
                info.linkname = extra
                tf.addfile(info)
    import gzip
    gz = gzip.compress(raw.getvalue(), mtime=0)
    digest = hashlib.sha256(gz).hexdigest()
    with open(os.path.join(blobs_dir, digest), 'wb') as f:
        f.write(gz)
    return {
        'mediaType': 'application/vnd.oci.image.layer.v1.tar+gzip',
        'digest': 'sha256:' + digest,
        'size': len(gz),
    }

l1 = make_layer([
    ('dir', 'bin', '', 0o755, None),
    ('file', 'bin/sh', '#!/bin/sh\necho fedora\n', 0o755, None),
    ('dir', 'etc', '', 0o755, None),
    ('file', 'etc/release-name', 'fedora-layer1\n', 0o644, None),
    ('file', 'etc/obsolete.txt', 'remove me\n', 0o644, None),
    ('dir', 'usr/bin', '', 0o755, None),
    ('file', 'usr/bin/hello', 'v1-binary\n', 0o755, None),
    ('symlink', 'usr/bin/sh-link', '/bin/sh', 0o777, '/bin/sh'),
    ('hardlink', 'etc/release-copy', '', 0o644, 'etc/release-name'),
    ('file', '../../evil-escape.txt', 'escape!', 0o644, None),
])
l2 = make_layer([
    ('file', 'usr/bin/hello', 'v2-binary\n', 0o755, None),
    ('file', 'etc/layer2.txt', 'layer2-ok\n', 0o644, None),
    ('file', 'etc/.wh.obsolete.txt', '', 0o644, None),
])
manifest = {
    'schemaVersion': 2,
    'mediaType': 'application/vnd.oci.image.manifest.v1+json',
    'layers': [l1, l2],
}
manifest_bytes = json.dumps(manifest).encode('utf-8')
m_digest = hashlib.sha256(manifest_bytes).hexdigest()
with open(os.path.join(blobs_dir, m_digest), 'wb') as f:
    f.write(manifest_bytes)

index = {
    'schemaVersion': 2,
    'manifests': [{
        'mediaType': 'application/vnd.oci.image.manifest.v1+json',
        'digest': 'sha256:' + m_digest,
        'size': len(manifest_bytes),
    }],
}
with open(os.path.join(blobs_root, 'index.json'), 'wb') as f:
    f.write(json.dumps(index).encode('utf-8'))
with open(os.path.join(blobs_root, 'oci-layout'), 'w') as f:
    json.dump({'imageLayoutVersion': '1.0.0'}, f)

# 故意把体积大的 blobs 放在 index.json 前面打包，模拟真实 OCI tar 顺序
with tarfile.open(oci_out, 'w:xz') as tf:
    tf.add(os.path.join(blobs_root, 'blobs'), arcname='blobs')
    tf.add(os.path.join(blobs_root, 'index.json'), arcname='index.json')
    tf.add(os.path.join(blobs_root, 'oci-layout'), arcname='oci-layout')

with tarfile.open(plain_out, 'w:gz') as tf:
    import tempfile
    with tempfile.TemporaryDirectory() as d:
        os.makedirs(os.path.join(d, 'etc'))
        with open(os.path.join(d, 'etc', 'os-release-test'), 'w') as fh:
            fh.write('ubuntu-plain\n')
        os.makedirs(os.path.join(d, 'bin'))
        with open(os.path.join(d, 'bin', 'sh'), 'w') as fh:
            fh.write('#!/bin/sh\n')
        tf.add(d, arcname='.')

with tarfile.open(node_out, 'w:xz') as tf:
    import tempfile
    with tempfile.TemporaryDirectory() as d:
        base = os.path.join(d, 'node-v24.24.0-linux-arm64')
        os.makedirs(os.path.join(base, 'bin'))
        with open(os.path.join(base, 'bin', 'node'), 'w') as fh:
            fh.write('elf-placeholder')
        os.chmod(os.path.join(base, 'bin', 'node'), 0o755)
        tf.add(base, arcname='node-v24.24.0-linux-arm64')
`

async function main() {
  const javaHome = process.env.JAVA_HOME
  const binDir = javaHome ? join(javaHome, 'bin') : null
  const javacBin = binDir && existsSync(join(binDir, 'javac'))
    ? join(binDir, 'javac') : 'javac'
  const javaBin = binDir && existsSync(join(binDir, 'java'))
    ? join(binDir, 'java') : 'java'

  const home = homedir()
  const gradleLib = process.env.GRADLE_HOME ? join(process.env.GRADLE_HOME, 'lib') : ''
  const jarRoots = [
    join(home, '.gradle', 'caches', 'modules-2', 'files-2.1'),
    '/home/openbot/.gradle/caches/modules-2/files-2.1',
    '/home/openbot/.cache/dsh-mobile-test-libs',
    '/home/openbot/.local/gradle-dist/gradle-9.5.0/lib',
    gradleLib,
    '/home/openbot/.local/android-sdk/cmdline-tools/latest/lib',
  ].filter(Boolean)

  const scratch = await mkdtemp(join(tmpdir(), 'dsh-java-backend-'))
  try {
    const jars = await collectJars(jarRoots)
    const compressJar = jars.find(p => p.includes('commons-compress'))
    if (!compressJar) {
      throw new Error('找不到 commons-compress-*.jar（可先跑一次 Gradle 构建或检查 GRADLE_HOME）')
    }
    const classpath = jars.join(delimiter)

    const fixturesDir = join(scratch, 'fixtures')
    await mkdir(fixturesDir, { recursive: true })
    const ociTarXz = join(fixturesDir, 'fedora-oci.tar.xz')
    const plainTarGz = join(fixturesDir, 'ubuntu-base.tar.gz')
    const nodeTarXz = join(fixturesDir, 'node-v24.tar.xz')
    run('python3', ['-c', PYTHON_FIXTURE, fixturesDir, ociTarXz, plainTarGz, nodeTarXz])

    // CI 上若 xz jar 尚未进缓存，可先用 Python lzma 解压外层为 tar 测 OCI 结构；
    // 本机有 xz jar 时直接让 Java 走 XZCompressorInputStream 真实解压 .tar.xz。
    let ociInput = ociTarXz
    let plainInput = plainTarGz
    if (!jars.some(p => p.includes('xz-'))) {
      const { gunzipSync, inflateRawSync } = await import('node:zlib')
      // 用 Python lzma 保证格式无损转码，不依赖外部命令
      run('python3', ['-c',
        'import lzma,sys;open(sys.argv[2],"wb").write(lzma.decompress(open(sys.argv[1],"rb").read()))',
        ociTarXz, join(fixturesDir, 'fedora-oci.tar')])
      ociInput = join(fixturesDir, 'fedora-oci.tar')
    }

    const classesDir = join(scratch, 'classes')
    await mkdir(classesDir, { recursive: true })
    run(javacBin, ['-encoding', 'UTF-8', '-cp', classpath, '-d', classesDir, ...sources, checkSource])
    console.log('compiled pure-Java backend classes + BackendCheck')

    const out = run(javaBin, ['-cp', classesDir + delimiter + classpath, 'com.dshmobile.app.BackendCheck',
      join(scratch, 'run'), ociInput, plainInput, nodeTarXz])
    process.stdout.write(out)
    if (!out.includes('BACKEND_CHECK_PASSED=')) throw new Error('Java 后端断言未输出通过标记')
    console.log('\njava backend gate: 全部通过')
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

await main()
