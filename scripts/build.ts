// Build the server, RPC and TUI entries with Bun, emit declarations, then swap
// the complete staging directory into `dist`. The Desktop GUI is a zero-build
// Psychoscript folder under gui/ and is not bundled here.
//
// The running plugin service watches `dist`; replacing it in place would make
// it observe missing entrypoints for the whole build.
import { existsSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const root = join(import.meta.dir, "..")
const dist = join(root, "dist")
const staging = join(root, ".dist-build")
const previous = join(root, ".dist-old")

// A build killed between the two renames leaves the last working tree in
// `.dist-old`. Restore it before anything else, so a stale build never leaves
// the package without an entrypoint.
if (!existsSync(dist) && existsSync(previous)) renameSync(previous, dist)

rmSync(staging, { recursive: true, force: true })

const external = [
  "@opencode/plugin",
  "@opencode/plugin/rpc",
  "@opencode/plugin/tui",
  "@opencode/plugin/tui/context",
  "@opencode/theme",
  "@opentui/core",
  "@opentui/solid",
  "solid-js",
]

// Build each public entry separately so its output keeps the package's
// existing root names (dist/index.js, dist/rpc.js, dist/tui.js).
for (const entrypoint of ["server/index.ts", "server/rpc.ts", "tui/tui.ts"]) {
  const result = await Bun.build({
    entrypoints: [entrypoint],
    outdir: staging,
    target: "bun",
    format: "esm",
    sourcemap: "external",
    // Host-provided modules stay external.
    external,
  })
  for (const log of result.logs) {
    if (log.level === "error") console.error(log.message)
  }
  if (!result.success) {
    console.error(`bun build failed for ${entrypoint}`)
    process.exit(1)
  }
}

// Run the TypeScript entry directly: `tsc` on PATH depends on node_modules/.bin
// and resolves to a .cmd shim on Windows, which spawn cannot execute.
const tsc = join(root, "node_modules", "typescript", "lib", "tsc.js")
const declarations = Bun.spawnSync([process.execPath, tsc, "-p", "tsconfig.build.json", "--outDir", staging], {
  cwd: root,
  stdio: ["ignore", "inherit", "inherit"],
})
if (declarations.exitCode !== 0) {
  console.error("tsc declarations failed")
  process.exit(1)
}

// `tsconfig.build.json` uses the repository root as rootDir so declarations
// under server/, tui/ and gui/lib/ keep their relative imports. Keep the
// public declaration entrypoints at their existing dist/*.d.ts paths with
// small re-export shims.
writeFileSync(
  join(staging, "index.d.ts"),
  'export * from "./server/index.js"\nexport { default } from "./server/index.js"\n',
)
writeFileSync(join(staging, "rpc.d.ts"), 'export * from "./server/rpc.js"\n')
writeFileSync(
  join(staging, "tui.d.ts"),
  'export * from "./tui/tui.js"\nexport { default } from "./tui/tui.js"\n',
)

// Swap the complete staging directory in one rename. The old tree is moved
// aside first, then restored if the final rename fails, so a failed build
// leaves the last working `dist` intact.
rmSync(previous, { recursive: true, force: true })
try {
  if (existsSync(dist)) renameSync(dist, previous)
  renameSync(staging, dist)
} catch (error) {
  if (!existsSync(dist) && existsSync(previous)) renameSync(previous, dist)
  console.error(`could not replace dist: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
}
rmSync(previous, { recursive: true, force: true })

console.log("built dist/index.js, dist/rpc.js, dist/tui.js and declarations; gui/ ships as source")
