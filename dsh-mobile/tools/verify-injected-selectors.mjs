#!/usr/bin/env node
/**
 * Gate for the Android injector's DOM assumptions.
 *
 * By default this runs offline against the upstream source snapshots in
 * dsh-mobile/tools/selector-snapshot/. Set DSH_SELECTOR_SRC_ROOTS (delimited by
 * path.delimiter, e.g. ':' on Linux) to add merged upstream source roots on top
 * of the snapshot when verifying a full source checkout.
 *
 * Usage:
 *   node dsh-mobile/tools/verify-injected-selectors.mjs
 *   DSH_SELECTOR_SRC_ROOTS=packages/client:apps/web/src node dsh-mobile/tools/verify-injected-selectors.mjs
 */
import { readdir, readFile, stat } from 'node:fs/promises'
import { delimiter, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..')
const injectorDir = join(repoRoot, 'dsh-mobile', 'app', 'src', 'main', 'assets')
const snapshotDir = join(repoRoot, 'dsh-mobile', 'tools', 'selector-snapshot')

async function pathExists(p) {
  try {
    await stat(p)
    return true
  } catch {
    return false
  }
}

async function listFiles(root) {
  const found = []
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const absolute = join(root, entry.name)
    if (entry.isDirectory()) found.push(...await listFiles(absolute))
    else if (entry.isFile()) found.push(absolute)
  }
  return found
}

/** Snapshot sources plus any caller-supplied DSH_SELECTOR_SRC_ROOTS directories. */
async function collectClientBlob() {
  const roots = [snapshotDir]
  const extra = process.env.DSH_SELECTOR_SRC_ROOTS || ''
  for (const entry of extra.split(delimiter).map(s => s.trim()).filter(Boolean)) {
    roots.push(resolve(repoRoot, entry))
  }
  const chunks = []
  let snapshotCount = 0
  for (const root of roots) {
    if (!await pathExists(root)) continue
    const files = await listFiles(root).catch(() => [])
    for (const file of files) {
      if (/\.(css|ts|tsx|js|mjs)$/.test(file) && !/[\\/](node_modules|\.git)[\\/]/.test(file) && !/\.(spec|e2e)\./.test(file)) {
        chunks.push(await readFile(file, 'utf8'))
        if (root === snapshotDir) snapshotCount += 1
      }
    }
  }
  return { blob: chunks.join('\n'), roots, snapshotCount }
}

/** Every `[class*="_fragment"]` fragment and `[data-attribute]` the injector uses. */
async function collectInjectorSelectors() {
  const classFragments = new Set()
  const dataAttributes = new Set()
  for (const name of ['mobile.css', 'inject.js']) {
    const source = await readFile(join(injectorDir, name), 'utf8')
    for (const match of source.matchAll(/\[class\*=\\?["']_([A-Za-z0-9_]+)\\?["']\]/g)) classFragments.add(match[1])
    for (const match of source.matchAll(/\[(data-[a-z0-9-]+)[\]=]/g)) dataAttributes.add(match[1])
  }
  return { classFragments: [...classFragments].sort(), dataAttributes: [...dataAttributes].sort() }
}

/**
 * Attributes the injector writes itself. Their absence from upstream sources
 * says nothing about upstream compatibility.
 */
const INJECTOR_OWNED_ATTRIBUTES = new Set([
  'data-dsh-tip-armed',
  'data-dsh-mobile-compensated',
])

const { blob, roots, snapshotCount } = await collectClientBlob()
if (blob.length === 0 || snapshotCount === 0) {
  console.error('FATAL: no upstream snapshot sources scanned — check dsh-mobile/tools/selector-snapshot/')
  process.exit(2)
}
const { classFragments, dataAttributes } = await collectInjectorSelectors()
const clientAttributes = dataAttributes.filter(attribute => !INJECTOR_OWNED_ATTRIBUTES.has(attribute))

const missing = []
console.log(`scanning ${snapshotCount} snapshot source file(s)${roots.length > 1 ? ` + ${roots.length - 1} extra root(s)` : ''}; ` +
  `${classFragments.length} class fragment(s) and ${clientAttributes.length} client data attribute(s)` +
  ` (${dataAttributes.length - clientAttributes.length} injector-owned skipped)`)
for (const fragment of classFragments) {
  if (!blob.includes(fragment)) missing.push(`class fragment "_${fragment}"`)
}
for (const attribute of clientAttributes) {
  if (!blob.includes(attribute)) missing.push(`data attribute "${attribute}"`)
}

if (missing.length > 0) {
  console.error(`injected selectors no longer match the upstream DOM (${missing.length}):`)
  for (const entry of missing) console.error(`  - ${entry}`)
  console.error('Fix or delete the injected rule in dsh-mobile/app/src/main/assets/{mobile.css,inject.js}.')
  process.exit(1)
}
console.log('injected selectors: all fragments and attributes present in the 0.4.0-rc.2 upstream snapshot')
