// A module, not a global script: without an import/export this file shares the
// global scope with its siblings, so top-level names like `checks` collide
// across scripts and `filter` silently resolves to the DOM's window.filter.
// Emitted as nothing; it exists so `tsc` treats the file as its own module.
export {}
/**
 * Release boundary — the packed tarball must never carry developer mode.
 *
 * Developer mode is the **contributor entrance**, not a user feature. It lives in an
 * add-on bundle under `dev/` (`dsh-report-ledger-dev`), which `files` excludes, so a
 * release artifact carries neither its configuration nor its code. The gate is the
 * roster `dev/agents.yml`, also only in a checkout, so an installed package cannot
 * register developer agents whatever its config says.
 *
 * This packs the package the way a release does and asserts the boundary:
 *   - no `dev/` entry (nor `src/`, `scripts/`, `node_modules/`, `.pnpm-store/`);
 *   - the entries a working install needs are present;
 *   - the shipped `files` list does not name `dev`;
 *   - the shipped bundle patch has exactly one row and never sets `devMode`;
 *   - the shipped host bundle contains no developer tool identifier at all.
 *
 * It deliberately does **not** boot a host. The runtime half (an installed package
 * registering no `dev_*` tools) needs the DSH package layer, so it stays a manual
 * step in docs/publishing.md §开发者模式不能随包出去.
 *
 * Run: node scripts/release-boundary-check.ts [--tarball <path>]
 */

import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { parse as parseYaml } from 'yaml'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const checks: [string, boolean, string][] = []
const check = (label: string, ok: boolean, detail = ''): void => { checks.push([label, ok, detail]) }

/** One entry of the tarball. */
interface Entry {
  readonly path: string
  readonly body: Buffer
}

/**
 * Read a `.tgz` into its entries.
 *
 * A minimal ustar reader rather than a dependency or a `tar` subprocess: the check has
 * to run in CI with only Node and `yaml`, and the release tarball uses short paths that
 * fit the plain name/prefix fields. Pax headers (`x`/`g`) are skipped — their payload
 * only matters for names over 255 bytes, which this package does not have.
 * @param bytes - the gzip'd tarball.
 * @returns every regular entry with its body.
 */
function readTarGz(bytes: Buffer): Entry[] {
  const tar = gunzipSync(bytes)
  const entries: Entry[] = []
  let offset = 0
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512)
    if (header.every((byte) => byte === 0)) break
    const field = (start: number, length: number): string =>
      header.subarray(start, start + length).toString('utf8').replace(/\0[\s\S]*$/, '').trim()
    const name = field(0, 100)
    const size = Number.parseInt(field(124, 12) || '0', 8) || 0
    const type = String.fromCharCode(header[156] ?? 0)
    const prefix = field(345, 155)
    const path = prefix === '' ? name : `${prefix}/${name}`
    const bodyStart = offset + 512
    const bodyEnd = bodyStart + Math.min(size, tar.length - bodyStart)
    if (type !== 'x' && type !== 'g' && name !== '') {
      entries.push({ path, body: tar.subarray(bodyStart, bodyEnd) })
    }
    offset = bodyStart + Math.ceil(size / 512) * 512
  }
  return entries
}

/** Arguments: `--tarball <path>` reuses an artifact instead of packing one. */
function tarballArgument(): string | undefined {
  const index = process.argv.indexOf('--tarball')
  if (index === -1) return undefined
  const value = process.argv[index + 1]
  if (value === undefined || value.startsWith('--')) throw new Error('--tarball needs a path')
  return resolve(value)
}

/**
 * Pack the package the way a release does, into a throwaway directory.
 *
 * `--ignore-scripts` is deliberate: the build is a separate gate, and a pack-time
 * script must not be able to change what this check inspects.
 * @param version - the version the tarball name is derived from.
 * @returns the tarball path and the directory to clean up.
 */
function pack(version: string): { file: string; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'report-ledger-boundary-'))
  const result = spawnSync('npm', ['pack', '--ignore-scripts', '--pack-destination', dir], {
    cwd: root,
    encoding: 'utf8',
    shell: process.platform === 'win32',
  })
  const stdout = result.stdout ?? ''
  const stderr = result.stderr ?? ''
  if (result.error !== undefined) {
    throw new Error(`could not run npm pack: ${String(result.error)}`)
  }
  if (result.status !== 0) {
    throw new Error(`npm pack exited ${String(result.status)}: ${stderr || stdout}`)
  }
  const file = join(dir, `dsh-report-ledger-${version}.tgz`)
  if (!existsSync(file)) {
    throw new Error(`npm pack did not write ${file}; stdout: ${stdout}`)
  }
  return { file, dir }
}

const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
  version?: string
  files?: unknown
  dsh?: { bundle?: { patch?: unknown } }
}
const version = manifest.version ?? '0.0.0'

let cleanup: string | undefined
let shippedVersion: string | undefined
let tarball = tarballArgument()
if (tarball === undefined) {
  const packed = pack(version)
  tarball = packed.file
  cleanup = packed.dir
}

try {
  const entries = readTarGz(readFileSync(tarball))
  const paths = entries.map((entry) => entry.path)
  const find = (path: string): Entry | undefined => entries.find((entry) => entry.path === path)

  // ---- 1. the roster (and the other source trees) must not travel ----------
  for (const forbidden of ['package/dev/', 'package/src/', 'package/scripts/', 'package/node_modules/', 'package/.pnpm-store/']) {
    const hit = paths.filter((path) => path.startsWith(forbidden))
    check(`tarball has no ${forbidden}`, hit.length === 0, hit.slice(0, 3).join(', '))
  }
  check('tarball has no bare package/dev entry', !paths.includes('package/dev'))

  // ---- 2. the install needs these entries --------------------------------
  for (const required of ['package/package.json', 'package/lib/index.js', 'package/lib/client.js', 'package/cordis.patch.yml', 'package/THIRD-PARTY-NOTICES.md']) {
    check(`tarball carries ${required}`, paths.includes(required))
  }

  // ---- 3. the manifest itself must keep dev out of the whitelist ----------
  const shipped = find('package/package.json')
  const shippedFiles = shipped === undefined
    ? []
    : ((JSON.parse(shipped.body.toString('utf8')) as { files?: unknown }).files ?? [])
  const files = Array.isArray(shippedFiles) ? shippedFiles.map((value) => String(value)) : []
  check(
    'shipped files whitelist does not name dev',
    files.every((value) => value.replace(/^\.\//, '').replace(/[\\/]+$/, '') !== 'dev'),
    files.join(', '),
  )
  const shippedManifest = shipped === undefined
    ? undefined
    : JSON.parse(shipped.body.toString('utf8')) as { version?: string; dependencies?: Record<string, string> }
  shippedVersion = shippedManifest?.version
  const dependencies = Object.keys(shippedManifest?.dependencies ?? {})
  check('shipped runtime dependencies are only yaml', dependencies.length === 1 && dependencies[0] === 'yaml',
    dependencies.join(', '))
  check('shipped files whitelist is present', files.length > 0, String(shippedFiles))
  check(
    'shipped package still declares the bundle patch',
    manifest.dsh?.bundle?.patch === './cordis.patch.yml',
    String(manifest.dsh?.bundle?.patch),
  )

  // ---- 4. the shipped bundle patch must not switch devMode on -------------
  // The developer-mode row is contributed by the add-on bundle in `dev/bundle/`,
  // which `files` excludes: a release patch carrying it at all is a regression, and
  // so is a `devMode: true` config on the one row that remains.
  const patchEntry = find('package/cordis.patch.yml')
  const patch = patchEntry === undefined
    ? undefined
    : parseYaml(patchEntry.body.toString('utf8')) as { insert?: { id?: unknown; name?: unknown; config?: { devMode?: unknown } }[] }[]
  const rows = Array.isArray(patch) ? patch.flatMap((layer) => layer.insert ?? []) : []
  const row = rows.find((inserted) => inserted.id === 'report-ledger')
  check('shipped patch inserts the report-ledger row', row !== undefined)
  const developerRows = rows.filter((inserted) =>
    String(inserted.id ?? '').includes('dev')
    || String(inserted.name ?? '').includes('dev')
    || inserted.config?.devMode === true)
  check('shipped patch carries no developer-mode row', developerRows.length === 0,
    rows.map((inserted) => `${String(inserted.id)}=${String(inserted.name)}`).join(', '))
  check('shipped patch never switches devMode on', rows.every((inserted) => inserted.config?.devMode !== true),
    rows.map((inserted) => `${String(inserted.id)}=${String(inserted.config?.devMode)}`).join(', '))

  // ---- 5. the shipped bundles must carry no developer-mode code ------------
  // The add-on is built separately into `dev/bundle/lib`, so a release bundle that
  // still names these identifiers means the split regressed and the code is back.
  // Both halves are scanned: a leaked identifier in the browser bundle would load
  // in the shell even though the host half is clean.
  const hostText = find('package/lib/index.js')?.body.toString('utf8') ?? ''
  const clientText = find('package/lib/client.js')?.body.toString('utf8') ?? ''
  for (const identifier of ['dev_agent_start', 'dev_agents_reload', 'dev_archive', 'plugin:report-ledger:dev']) {
    check(`shipped host bundle carries no ${identifier}`, !hostText.includes(identifier))
    check(`shipped client bundle carries no ${identifier}`, !clientText.includes(identifier))
  }
} finally {
  if (cleanup !== undefined) rmSync(cleanup, { recursive: true, force: true })
}

check('the packed version is the one declared in package.json', version !== '0.0.0' && shippedVersion === version,
  `${String(shippedVersion)} vs ${version}`)

// ---- 6. the developer add-on tracks the release version ------------------
// It is never packed, so this reads the checkout: the add-on is not published, but
// its version is what the Plugins page shows, and a bump that forgets it leaves the
// developer card lying about which release it belongs to.
try {
  const addon = JSON.parse(readFileSync(join(root, 'dev/bundle/package.json'), 'utf8')) as { version?: unknown }
  check('the developer add-on tracks the release version', addon.version === version,
    `${String(addon.version)} vs ${version}`)
} catch (error) {
  check('the developer add-on tracks the release version', false, String(error))
}

// ---- 7. the developer add-on overlays the release module, not a copy --------
// The add-on imports the built host entry by path; inlining it again would bring
// back a second copy of the service classes, which is exactly what the split
// removed. A stale or absent build would hide that from the type checker.
try {
  const addonBundle = readFileSync(join(root, 'dev/bundle/lib/index.js'), 'utf8')
  check('the developer add-on imports the release entry by path', /lib[\\/]index\.js/.test(addonBundle))
  check('the developer add-on does not inline the host half', !addonBundle.includes('class ReportService'))
} catch (error) {
  check('the developer add-on is built', false, String(error))
}

// ---- 8. developer mode is additive, never a replacement ---------------------
// The add-on overlays the release row: it injects the `reportLedger` service that
// row publishes and adds its tools on top. A dev patch that disables the release
// row would break that contract twice over — no service to inject, and no release
// row means no browser half either (the 「汇报」 tab disappears in developer mode).
try {
  const devPatch = parseYaml(readFileSync(join(root, 'dev/bundle/cordis.patch.yml'), 'utf8')) as
    | ({ insert?: { id?: unknown; name?: unknown }[]; id?: unknown; disabled?: unknown })[]
    | undefined
  const layers = Array.isArray(devPatch) ? devPatch : []
  const inserts = layers.flatMap((layer) => layer.insert ?? [])
  check('the developer patch inserts the add-on row',
    inserts.some((row) => row.id === 'report-ledger-dev'),
    inserts.map((row) => `${String(row.id)}=${String(row.name)}`).join(', '))
  const releaseLayers = layers.filter((layer) => layer.id === 'report-ledger')
  check('the developer patch leaves the release row enabled',
    releaseLayers.every((layer) => layer.disabled !== true),
    JSON.stringify(releaseLayers))
} catch (error) {
  check('the developer patch is readable', false, String(error))
}

let failed = 0
for (const [label, ok, detail] of checks) {
  if (!ok) failed++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok || detail === '' ? '' : `  <- ${detail}`}`)
}
console.log('')
console.log(`${checks.length - failed}/${checks.length} checks passed`)
console.log(`tarball: ${tarball}`)
process.exit(failed === 0 ? 0 : 1)
