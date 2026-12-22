/**
 * Package smoke check, run after `bun run build`.
 * Verifies every export resolves, the Psychoscript GUI folder ships, its
 * plugin.toml matches the package and is self-contained, and no legacy
 * Electron bundle or Vite/Solid GUI dependency remains.
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs"
import { dirname, extname, join, relative, resolve, sep } from "node:path"

const root = join(import.meta.dir, "..")
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
  version?: string
  files?: string[]
  exports?: Record<string, unknown>
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
}

function fail(message: string): never {
  console.error(`check:package FAIL ${message}`)
  process.exit(1)
}

function toPosix(path: string): string {
  return path.split(sep).join("/")
}

function targetsOf(entry: unknown): string[] {
  if (typeof entry === "string") return [entry]
  if (entry === null || typeof entry !== "object") return []
  return Object.values(entry as Record<string, unknown>).flatMap(targetsOf)
}

for (const [name, entry] of Object.entries(pkg.exports ?? {})) {
  const targets = targetsOf(entry)
  if (targets.length === 0) fail(`export ${name} has no file`)
  for (const file of targets) {
    if (!existsSync(join(root, file))) fail(`export ${name} points at missing ${file}`)
  }
}

for (const file of [
  "dist/index.js",
  "dist/rpc.js",
  "dist/tui.js",
  "dist/index.d.ts",
  "dist/rpc.d.ts",
  "dist/tui.d.ts",
]) {
  if (!existsSync(join(root, file))) fail(`missing ${file}`)
}
if (existsSync(join(root, "dist", "gui-experimental.cjs")) || existsSync(join(root, "gui-experimental.cjs"))) {
  fail("legacy gui-experimental.cjs must not be built or published")
}

const guiExport = pkg.exports?.["./gui-experimental"]
if (typeof guiExport !== "string" || !guiExport.endsWith("plugin.toml")) {
  fail(`./gui-experimental must point at a plugin.toml (got ${JSON.stringify(guiExport)})`)
}
const guiDirRel = toPosix(dirname(guiExport)).replace(/^\.\//, "")
const guiDirAbs = resolve(root, guiDirRel)
const guiTop = guiDirRel.split("/")[0]
if (pkg.files === undefined || !pkg.files.some((entry) => {
  const normalized = entry.replace(/^\.\//, "").replace(/\/$/, "")
  return normalized === guiTop || normalized === guiDirRel || normalized.startsWith(`${guiDirRel}/`)
})) {
  fail(`files must include the GUI folder (${guiDirRel})`)
}

const manifestPath = join(root, guiExport)
if (!existsSync(manifestPath)) fail(`missing ${toPosix(relative(root, manifestPath))}`)
for (const file of ["tsconfig.json"]) {
  if (!existsSync(join(guiDirAbs, file))) fail(`missing ${toPosix(relative(root, join(guiDirAbs, file)))}`)
}

const toml = readFileSync(manifestPath, "utf8")
const field = (name: string) => new RegExp(`^${name}\\s*=\\s*"([^"]*)"`, "m").exec(toml)?.[1]
const id = field("id")
const version = field("version")
const contract = field("contract")
const entry = field("entry")

if (id === undefined || !/^[a-z][a-z0-9-]{0,63}$/.test(id)) fail(`invalid plugin.toml id: ${id}`)
if (version === undefined || version !== pkg.version) {
  fail(`plugin.toml version ${version ?? "missing"} must match package.json ${pkg.version}`)
}
if (contract === undefined || !/^\d+\.\d+$/.test(contract)) fail(`invalid plugin.toml contract: ${contract}`)
if (entry === undefined || entry === "" || entry.startsWith("/") || entry.includes("..")) {
  fail(`invalid plugin.toml entry: ${entry ?? "missing"}`)
}
const entryAbs = resolve(guiDirAbs, entry)
const entryRel = relative(guiDirAbs, entryAbs)
if (entryRel.startsWith("..") || entryRel === "" || !existsSync(entryAbs) || !statSync(entryAbs).isFile()) {
  fail(`plugin.toml entry is missing or escapes the GUI folder: ${entry}`)
}
const entryExt = extname(entry).toLowerCase()
if (!new Set([".js", ".jsx", ".ts", ".tsx"]).has(entryExt)) {
  fail(`unsupported GUI entry extension: ${entry} (expected .js, .jsx, .ts or .tsx)`)
}
const entryText = readFileSync(entryAbs, "utf8")
if (!/\bmodule\.exports\s*=/.test(entryText)) {
  fail("GUI entry must assign plugin.defineWindow(...) to module.exports; the host reads __half directly on module.exports")
}
if (
  (entryExt === ".ts" || entryExt === ".tsx") &&
  /^\s*export\s+(?:default|const|let|var|function|class|async|\{|\*)/m.test(entryText)
) {
  fail("GUI entry must not use top-level ESM export; export default lowers to exports.default and the host cannot find __half")
}

const capMatch = /^capabilities\s*=\s*\[([\s\S]*?)\]/m.exec(toml)
const capBody = capMatch?.[1] ?? ""
const capabilities = new Set([...capBody.matchAll(/"([^"]+)"/g)].map((match) => match[1]))
const knownCapabilities = new Set([
  "process",
  "network",
  "workspace-write",
  "terminal",
  "server-write",
  "servers",
  "secrets",
  "embeds",
  "windows",
  "microphone",
  "clipboard-read",
  "power",
])
for (const capability of capabilities) {
  if (capability === undefined) continue
  if (!knownCapabilities.has(capability)) fail(`unknown plugin.toml capability: ${capability}`)
}
const storedNames = new Set(
  [...toml.matchAll(/\[\[stores\]\][\s\S]*?name\s*=\s*"([^"]+)"/g)]
    .map((match) => match[1])
    .filter((name): name is string => name !== undefined),
)

const SCRIPT_EXTS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"])
const RESOLVE_EXTS = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".json"]
const SKIP_DIRS = new Set([".git", ".hg", ".svn", "node_modules", "dist", ".dist-build", ".dist-old", "release-assets", "coverage", ".codegraph"])

function walk(dir: string, prefix: string, depth = 0): string[] {
  if (depth > 12) return []
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix === "" ? entry.name : `${prefix}/${entry.name}`
    if (entry.isDirectory()) {
      if (entry.name.startsWith(".") || SKIP_DIRS.has(entry.name)) continue
      out.push(...walk(join(dir, entry.name), rel, depth + 1))
    } else if (entry.isFile()) {
      out.push(rel)
    }
  }
  return out
}

function readText(rel: string): string {
  return readFileSync(join(root, rel), "utf8")
}

function specifiersOf(text: string): string[] {
  const out = new Set<string>()
  const patterns = [
    /\bfrom\s*["']([^"']+)["']/g,
    /^\s*import\s*["']([^"']+)["']/gm,
    /\bexport\s+\*\s+from\s*["']([^"']+)["']/g,
    /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
  ]
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) {
      if (match[1] !== undefined) out.add(match[1])
    }
  }
  return [...out]
}

function stripJsonComments(text: string): string {
  let out = ""
  let inString = false
  let escaped = false
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i] ?? ""
    const next = text[i + 1] ?? ""
    if (inString) {
      out += ch
      if (escaped) escaped = false
      else if (ch === "\\") escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') {
      inString = true
      out += ch
      continue
    }
    if (ch === "/" && next === "/") {
      while (i < text.length && text[i] !== "\n") i += 1
      out += "\n"
      continue
    }
    if (ch === "/" && next === "*") {
      i += 2
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i += 1
      i += 1
      continue
    }
    out += ch
  }
  return out.replace(/,\s*([}\]])/g, "$1")
}

const guiFiles = walk(guiDirAbs, guiDirRel)
let usesRpc = false
let usesI18n = false
const storeUses = new Set<string>()
const allowedBare = new Set(["@opencode/plugin", "@opencode/ui", "@rune/signal"])

for (const rel of guiFiles) {
  const ext = extname(rel)
  if (ext === ".css" || ext === ".scss" || ext === ".sass" || ext === ".less") {
    fail(`stylesheet is not allowed in the Psychoscript GUI: ${rel}`)
  }
  if (!SCRIPT_EXTS.has(ext) || rel.endsWith(".d.ts")) continue
  if ((entryExt === ".js" || entryExt === ".jsx") && (ext === ".ts" || ext === ".tsx")) {
    fail(`TS/TSX module present with a JS entry; the host loads only .js/.jsx siblings when entry is ${entry}: ${rel}`)
  }
  const text = readText(rel)
  if ((ext === ".js" || ext === ".jsx") && /(^|\n)\s*(?:import\s+(?!\()|export\s+(?:default|const|let|var|function|class|async|\{|\*))/.test(text)) {
    fail(`${ext} files in the GUI must be CommonJS; ESM import/export does not load: ${rel}`)
  }
  if (/\bServer\.(?:RpcAsync|PairAsync)\b|\bServer\.RequestAsync\s*\(\s*["'](?:POST|PUT|PATCH|DELETE)["']|\bComposer\.SendAttachment\b/.test(text)) {
    usesRpc = true
  }
  if (/\bI18n\.T\s*\(/.test(text)) usesI18n = true
  if (/\bserver\s*:\s*["']\*["']|\ballServers\s*:\s*true\b/.test(text)) {
    fail(`GUI must not subscribe to or request every server (server: "*" / allServers); omit the filter (a server-delivered plugin is pinned to its origin) and filter event.serverId: ${rel}`)
  }
  if (/\bStore\.global\s*\(/.test(text)) fail(`Store.global is not Psychoscript; use Store.Value: ${rel}`)
  for (const match of text.matchAll(/\bStore\.(?:Value|SessionValue)\s*\(\s*["']([^"']+)["']/g)) {
    if (match[1] !== undefined) storeUses.add(match[1])
  }
  if (/\b(?:document|window)\.(?:querySelector|querySelectorAll|getElementById|createElement|body|documentElement|addEventListener|dispatchEvent|location|history|requestAnimationFrame|getComputedStyle)\b|\b(?:HTMLElement|MutationObserver|ResizeObserver|IntersectionObserver|PopStateEvent|WheelEvent)\b/.test(text)) {
    fail(`DOM/browser API used in the Psychoscript GUI: ${rel}`)
  }
  if (/\b(?:process\.env|Bun\.|require\s*\()\b/.test(text)) fail(`Node/Bun global used in the Psychoscript GUI: ${rel}`)
  if (/\bIntl\./.test(text)) fail(`global Intl is not available in Psychoscript: ${rel}`)
  if (/\[data-(?:component|slot|state|variant)|\:has\s*\(/.test(text)) {
    fail(`host-internal CSS selector used in the Psychoscript GUI: ${rel}`)
  }
  if (ext === ".tsx" || ext === ".jsx") {
    const tag = /<(div|span|pre|input|textarea|label|img|a|ul|ol|li|p|section|article|header|footer|main|nav|table|thead|tbody|tr|td|th|svg|canvas|iframe|style)\b/.exec(text)
    if (tag !== null) fail(`DOM markup <${tag[1]}> used in the Psychoscript GUI: ${rel}`)
  }
  if (/\bPLUGIN_VERSION\b|from\s+["'][^"']*version["']/.test(text)) {
    fail(`GUI must read the installed version through the version RPC: ${rel}`)
  }
  for (const spec of specifiersOf(text)) {
    if (spec.includes("?raw") || spec.includes("?inline") || spec.split("?")[0]?.endsWith(".css")) {
      fail(`bundler asset import is not supported by Psychoscript: ${spec} (${rel})`)
    }
    if (spec.startsWith("@self/")) {
      const target = join(toPosix(dirname(rel)), spec.slice("@self/".length))
      if (![target, ...RESOLVE_EXTS.map((e) => target + e)].some((candidate) => existsSync(join(root, candidate)))) {
        fail(`local GUI module not found: ${spec} (${rel})`)
      }
      continue
    }
    if (spec.startsWith(".")) {
      const resolved = resolve(root, dirname(rel), spec.split("?")[0] ?? "")
      const relResolved = relative(guiDirAbs, resolved)
      if (relResolved.startsWith("..") || relResolved === "") {
        fail(`GUI import escapes the GUI folder: ${spec} (${rel})`)
      }
      const candidates = [
        resolved,
        ...RESOLVE_EXTS.map((e) => resolved + e),
        ...RESOLVE_EXTS.map((e) => join(resolved, `index${e}`)),
      ]
      if (!candidates.some((candidate) => existsSync(candidate) && statSync(candidate).isFile())) {
        fail(`GUI import does not resolve: ${spec} (${rel})`)
      }
      continue
    }
    if (!allowedBare.has(spec)) {
      fail(`GUI cannot import ${spec}; only @opencode/plugin, @opencode/ui, @rune/signal and local modules are allowed (${rel})`)
    }
  }
}
if (usesRpc && !capabilities.has("server-write")) {
  fail('plugin.toml must declare capabilities = ["server-write"] for Server.RpcAsync or mutating requests')
}
if (storeUses.size > 0) {
  for (const name of storeUses) {
    if (!storedNames.has(name)) fail(`Store.Value/SessionValue "${name}" must be declared under [[stores]] in plugin.toml`)
  }
}
if (usesI18n && !existsSync(join(guiDirAbs, "locales", "en.json"))) {
  fail("GUI uses I18n.T but locales/en.json is missing")
}

const localesDir = join(guiDirAbs, "locales")
if (existsSync(localesDir)) {
  const files = readdirSync(localesDir).filter((name) => name.endsWith(".json"))
  if (files.length === 0) fail("locales/ has no *.json catalog")
  for (const name of files) {
    const rel = toPosix(relative(root, join(localesDir, name)))
    try {
      const catalog = JSON.parse(readFileSync(join(localesDir, name), "utf8"))
      if (catalog === null || typeof catalog !== "object" || Array.isArray(catalog)) fail(`locale catalog must be a flat object: ${rel}`)
      for (const value of Object.values(catalog as Record<string, unknown>)) {
        if (typeof value !== "string") fail(`locale catalog must contain strings only: ${rel}`)
      }
    } catch (error) {
      fail(`invalid locale JSON ${rel}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
}

const iconsDir = join(guiDirAbs, "icons")
if (existsSync(iconsDir)) {
  for (const name of readdirSync(iconsDir).filter((entry) => entry.endsWith(".svg"))) {
    const rel = toPosix(relative(root, join(iconsDir, name)))
    const svg = readFileSync(join(iconsDir, name), "utf8")
    if (!/<svg\b/.test(svg) || !/(?:viewBox|width)\s*=/.test(svg)) fail(`invalid SVG icon: ${rel}`)
    if (/<script\b|\son[a-z]+\s*=/i.test(svg)) fail(`SVG icon contains script or event attributes: ${rel}`)
  }
}

const guiTsconfig = join(guiDirAbs, "tsconfig.json")
try {
  const parsed = JSON.parse(stripJsonComments(readFileSync(guiTsconfig, "utf8"))) as { extends?: unknown }
  const extendsList = Array.isArray(parsed.extends) ? parsed.extends : [parsed.extends]
  if (!extendsList.some((value) => typeof value === "string" && value.includes("@opencode/plugin/gui-experimental/tsconfig.json"))) {
    fail("GUI tsconfig.json must extend @opencode/plugin/gui-experimental/tsconfig.json")
  }
} catch (error) {
  fail(`invalid GUI tsconfig.json: ${error instanceof Error ? error.message : String(error)}`)
}

const libDirRel = guiDirRel === "" ? "lib" : `${guiDirRel}/lib`
const libDirAbs = join(root, libDirRel)
if (existsSync(libDirAbs)) {
  for (const rel of walk(libDirAbs, libDirRel).filter((file) => SCRIPT_EXTS.has(extname(file)) && !file.endsWith(".d.ts"))) {
    const text = readText(rel)
    for (const spec of specifiersOf(text)) {
      if (!spec.startsWith(".") && !spec.startsWith("#")) {
        fail(`shared pure module must use local imports only: ${spec} (${rel})`)
      }
    }
    if (/\b(?:process\.env|Bun\.|require\s*\(|document\.|window\.(?:location|history|addEventListener|dispatchEvent))\b/.test(text)) {
      fail(`shared pure module uses a host/browser global: ${rel}`)
    }
  }
}

for (const rel of walk(root, "")) {
  if (rel.startsWith(`${guiDirRel}/`) || rel.startsWith("scripts/")) continue
  if (/(^|\/)vite\.config\.(?:ts|js|mjs|cjs)$/.test(rel)) fail(`legacy Vite config remains: ${rel}`)
  if (rel === "tsconfig.gui.json") fail("legacy tsconfig.gui.json remains")
  if (!SCRIPT_EXTS.has(extname(rel)) || rel.endsWith(".d.ts")) continue
  const text = readText(rel)
  if (/from\s+["']@opencode\/plugin\/gui(?:\/vite)?["']|require\s*\(\s*["']@opencode\/plugin\/gui(?:\/vite)?["']\s*\)/.test(text)) {
    fail(`legacy @opencode/plugin/gui import remains: ${rel}`)
  }
}

for (const deps of [pkg.dependencies, pkg.devDependencies, pkg.peerDependencies]) {
  for (const name of Object.keys(deps ?? {})) {
    if (name === "vite" || name === "vite-plugin-solid" || name === "@opencode/plugin/gui") {
      fail(`${name} is not part of the 2.6 Psychoscript GUI`)
    }
  }
}

console.log(
  `check:package ok · ${Object.keys(pkg.exports ?? {}).length} exports · gui plugin.toml v${version} (contract ${contract})`,
)
