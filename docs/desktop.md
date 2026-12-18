# Desktop GUI (OpenCode 2.6+)

The Desktop settings page and command are a zero-build Psychoscript plugin
folder:

```text
gui/
  plugin.toml      manifest (id, version, contract 1.21, entry init.tsx)
  init.tsx         window half: settings page, command and dialogs
  lib/             pure kernel shared with server/ and tui/
```

Desktop loads `gui/plugin.toml` and calls `plugin.defineWindow(...)` from
`gui/init.tsx`. There is no Vite build, no Solid JSX runtime in the manifest
folder and no `dist/gui-experimental.cjs` bundle. The package export
`./gui-experimental` points at `./gui/plugin.toml`; the last legacy release
(`0.3.0`) is frozen for OpenCode `<2.6`.

## Trust prompt and capabilities

`gui/plugin.toml` declares only `capabilities = ["server-write"]`. That grants
the GUI's `Server.RpcAsync` calls to the plugin server RPCs:

- `branch-guard.settings` — `get`, `set`, `reset`, `version`;
- `branch-guard.debug` — `info`, `clear`;
- `branch-guard.approvals` — `stats`, `owners`, `entries`, `search`, `remove`,
  `removeOwner`, `removeProject`, `purge`.

These calls edit the shared policy, manage the approval mirror, read/clear the
server debug log and read the installed version. The GUI also reads project
names through a GET request to `/api/project`. No other capability is requested.

On first load Desktop displays the manifest folder provenance and the requested
capability. Approval is tied to the SHA-256 hash of the files in `gui/`; editing
or replacing any GUI file asks for trust again. Disable or remove the plugin in
**Settings → Extensions → Plugins**.

## How it talks to the server

- The server owns the canonical settings in `ctx.storage` (`settings` and the
  one-time `settings.migrated` marker). The TUI and Desktop edit the same
  object; saving/removing settings emits the settings RPC `updated` event.
- The Desktop sync helper follows the routed session's server (`Sessions`),
  keeps local edits optimistic, debounces/coalesces writes, ignores own event
  echoes and events while a save is pending, refreshes after the queue drains
  and on `Server.Connected` reconnects, and keeps per-server state isolated.
- Approvals load page-by-page through the approval RPC; search is debounced
  with `task.delay`. Debug log info/clear and the About version use their RPC
  methods. The GUI uses host services (`System.CopyText`, `System.Reveal`,
  `Dialog`, `Toast`, `Layout`, `Server`, `Sessions`, `Servers`).
- Shared pure code and RPC schemas live in `gui/lib/` because Psychoscript can
  only import files inside the manifest folder. `server/` and `tui/` import the
  same pure modules with relative paths; host-bound `Rpc.define(...)` bindings
  stay in `server/` and `tui/`.

## Local sidecar and remote servers

The Desktop GUI loads from the local sidecar only. A plugin installed only on a
remote server still provides its server and TUI parts on that server, but the
local Desktop app does not load its GUI for the remote session. Desktop trust
approval also applies only to the local manifest folder.

## Upgrading from the legacy GUI

Upgrading from `0.3.0` (CommonJS bundle) to `0.4.0` (`plugin.toml`) requires a
running OpenCode background service to be restarted (`opencode service restart`
or stop/start the service or app), not only the Desktop window: the service
caches `package.json` entrypoints at startup. Stale logs point at the old
`dist/gui-experimental.cjs` and mention `Unsupported ./gui-experimental target`
or `ignoring invalid ./gui-experimental export`. Changes to `gui/` alone only
replace the resolved folder and ask for trust again.

The migrated GUI keeps the same surfaces and shared storage: the Branch Guard
settings page and command, General/Default policy/branch rules/repository
rules/Approvals/Preview/Debug/Reset/About, project and session approval views,
and the debug copy/reveal/clear actions. It uses `ui.*` nodes and semantic
theme tokens instead of legacy inline CSS, and follows the active interface
theme automatically.

## Local development

```sh
bun install
bun run typecheck
bun run build
opencode-desktop --plugin-dir "$PWD/gui" --plugin-hot
```

`bun run typecheck` checks the server/TUI program and `gui/tsconfig.json`
separately. `bun run build` writes `dist/index.js`, `dist/rpc.js`,
`dist/tui.js` and declarations; `gui/` ships as source. Restart or reload the
Desktop app after changing plugin config or manifest exports.
