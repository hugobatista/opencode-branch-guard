# opencode-branch-guard

[![GitHub Tag](https://img.shields.io/github/v/tag/hugobatista/opencode-branch-guard?logo=github&label=latest)](https://go.hugobatista.com/gh/opencode-branch-guard/releases)
[![CI](https://img.shields.io/github/actions/workflow/status/hugobatista/opencode-branch-guard/ci.yml?label=CI)](https://go.hugobatista.com/gh/opencode-branch-guard/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/opencode-branch-guard.svg)](https://www.npmjs.com/package/opencode-branch-guard)
[![Check my other OpenCode addons](https://img.shields.io/badge/Check_my_other-OpenCode_addons-1f6feb?logo=opencode&logoColor=white)](https://github.com/stars/hugobatista/lists/my-opencode-addons)

OpenCode plugin. Controls git mutations (`commit`, `push`, `merge`, `rebase`,
`reset`, …) based on the current branch or repository, so protected branches
stay clean. Allow an operation, ask for approval, or deny it. Keep read-only
commands untouched. Settings are stored by the plugin's server and shared by the
TUI and OpenCode Desktop.

> **Requires OpenCode V2.** This plugin is built against `@opencode/plugin` V2
> only; V1 plugin implementations do not run in V2.

## Motivation

OpenCode permissions match command text. `git commit` has the same text on
`main` and `feat/x`, so a static rule cannot allow it on feature branches and
ask on `main`. This plugin adds the VCS state at command time: it resolves the
branch and the session directory, then decides per git operation.

| Aspect | Built-in permissions | branch-guard |
|---|---|---|
| Decision input | Command text pattern | Branch + directory + git operation |
| When decided | Config load | Command time |
| Branch scope | None | Per exact branch name |
| Repository scope | None | Per checkout directory |
| Default | Permissive (`allow`); `ask` only where configured | Fail-closed; unlisted mutation is blocked |
| Read-only commands | Need an explicit `allow` pattern | Pass automatically |
| Compound commands | Split by the scanner | Aggregated with `deny > ask > allow` |
| "Allow always" | Saves project shell rules | Recorded as approved git operations |

Use built-in `deny` for absolute blocks, built-in `allow`/`ask` for tool-level
rules, and this plugin for branch- and repository-aware policy. The plugin
escalates but never downgrades a core `ask`.

## Demo

The screenshots come from a demo repository: `commit` is allowed on a feature
branch, asked on `main`, and `push` is denied on `main`.

![OpenCode runs git commit on a feature branch without a prompt](https://raw.githubusercontent.com/hugobatista/opencode-branch-guard/main/docs/allow-feature.png)

![OpenCode asks for approval before running git commit on main](https://raw.githubusercontent.com/hugobatista/opencode-branch-guard/main/docs/ask-on-main.png)

![OpenCode blocks git push on main with a config message](https://raw.githubusercontent.com/hugobatista/opencode-branch-guard/main/docs/deny-on-main.png)

## What it does

- Hooks `ctx.permission.hook("evaluate")` for the `shell` action and resolves
  the git operations in the command.
- Reads the shared policy from server storage on every decision. A save from any
  TUI or Desktop window applies to the next command; no restart is needed.
- Applies the default policy, then matching branch rules in order, then the
  repository rule. A rule stores only its exceptions.
- Records the git operations approved in the host's "Allow always" replies,
  according to the **Always scope** setting.
- Applies `deny > ask > allow` across a compound command, passes read-only
  commands, and fails closed when no policy exists.

## Requirements

- **OpenCode V2.**
- **OpenCode Desktop 2.4+** for the Desktop settings page. The TUI works in any
  OpenCode V2 client.
- [Bun](https://bun.sh) for development.

## Install

```sh
opencode plugin add opencode-branch-guard
```

Or add the package to `opencode.jsonc`:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["opencode-branch-guard"]
}
```

With no settings the plugin is fail-closed. Open **Settings → Branch Guard** in
Desktop, or run `/branch-guard` in the TUI, to configure the policy. Settings
live on the server and are shared by every TUI and Desktop window; the
`opencode.json(c)` file only registers the package. On the first start after an
upgrade, the old `options` are imported once.

<details>
<summary>Install from source (local dev)</summary>

```sh
git clone https://github.com/hugobatista/opencode-branch-guard.git
cd opencode-branch-guard
bun install
bun run build
```

Register the package root in `opencode.jsonc` (the host resolves `./tui` and
`./gui-experimental` from the exports):

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["/absolute/path/to/opencode-branch-guard"]
}
```

Restart OpenCode.

</details>

## Settings

The Desktop page is **Settings → Branch Guard**. The TUI command is
`/branch-guard` (or **Branch Guard settings** in the palette). Both editors
change the same server-side object; Desktop keeps unsaved edits until **Save
changes**. When the plugin is disabled, only **General → Enabled** and **About**
remain.

### Policy shape

| Setting | Result |
|---|---|
| Allow | Runs without prompting. |
| Ask | Prompts for approval. |
| Deny | Blocked in that rule. |
| Not set / Inherit | The next layer decides. In the default policy, Not set is denied. |

The **default policy** is the baseline. A **branch rule** matches one or more
exact branch names and overrides individual operations; later matching rules
override earlier ones. A **repository rule** overrides operations for one exact
session directory, after every branch rule. An operation a rule does not list
inherits the next layer. A **Never** in the default policy is a hard deny no
rule can override.

### Settings fields

| Field | Default | Description |
|---|---|---|
| Enabled | `true` | Enforce the policy. Off lets the host decide. |
| Default policy | all Not set | Fail-closed baseline. Not set denies unless a rule allows; Never is a hard deny. |
| Branch rules | none | Ordered rules with exact branch names and sparse overrides. |
| Repository rules | none | One rule per absolute session directory; overrides branch rules. |
| Always scope | this project | What "Allow always" means: ignore, project, or session with subagents. |
| Debug logging | `false` | Write `[branch-guard]` lines to the server log. |

Rules are edited as cards in Desktop and as list entries in the TUI. The Desktop
rule editor shows the inherited effect and has **Inherit all** and **Deny all**.

Stored shape (reference, not `opencode.json(c)`):

```jsonc
{
  "enabled": true,
  "default": { "allow": ["add", "commit", "push"], "ask": [], "deny": [] },
  "branches": [
    {
      "matches": ["main", "master"],
      "overrides": { "commit": "ask", "push": "ask", "reset": "deny" }
    }
  ],
  "repos": [
    { "matches": ["/srv/repo"], "overrides": { "push": "allow" } }
  ],
  "debug": false,
  "alwaysScope": "project"
}
```

### How a policy is resolved

For an operation on branch `B` in directory `D`:

1. A **Never** in the default policy denies the operation. No rule can override it.
2. Otherwise, start with the default: Allow, Ask, or Not set (denied).
3. Apply every branch rule that lists `B`, in order; later rules override the operations they set.
4. Apply the repository rule for `D`; its overrides win.
5. Anything not allowed or asked is denied.

The Desktop **Preview** shows the winning rule. For a compound command, the
plugin aggregates every resource with `deny > ask > allow`.

### Allow always approvals

OpenCode's **Allow always** saves project shell rules such as `git commit *`.
The plugin separately records the **git operations** in the request (`add`,
`commit`, …), not the shell patterns. The **Always scope** setting chooses the
meaning:

| Always scope | Result |
|---|---|
| Ignore in Branch Guard | Nothing is recorded; the plugin keeps asking. The host still saves its own rule. |
| This project | Stops asking for that operation in every session of the project. |
| This session | Stops asking only in the session where you approved, including its subagents. |

The mirror applies only to Branch Guard's own prompts. A core `ask` is never
downgraded and a `deny` is never overridden. Removing an operation makes the
plugin ask again; it does not remove the host's rule. Entries from older
versions migrate: `git add *` becomes `add`, `git commit *` becomes `commit`,
and patterns that do not name a git operation are discarded.

Manage approvals in **Settings → Branch Guard → Approvals**. The Projects view
lists project-scoped approvals; the Sessions view groups sessions by project. The
list shows approved operations and last use; the detail shows the use count,
project path and session ID. You can remove one operation, remove an
owner/project, or purge everything globally. **Reset settings** keeps the
approvals.

### Debug log

The log lives at `$XDG_STATE_HOME/opencode/branch-guard/debug.log` on Linux
(fallback `~/.local/state/opencode/branch-guard/debug.log`),
`~/Library/Application Support/opencode/branch-guard/debug.log` on macOS, and
`%LOCALAPPDATA%\opencode\branch-guard\debug.log` on Windows. It is capped at
1 MiB and rotated. Desktop can copy, reveal or clear it; the TUI can clear it.
Errors are written even when debug is off. The log never includes command
output, prompts, tokens or credentials.

### Breaking change in 0.3.0

Plugin `options` are imported **once** when no shared settings exist. After
that, the shared settings are canonical and `opencode.json(c)` options are
ignored. **Reset** does not re-import them; enter the policy in Desktop or the
TUI. Old rule lists are read as full overrides, and a legacy `match` string
becomes a one-branch `matches` list.

## Common policies

| Goal | Default | Branch rule | Repository rule |
|---|---|---|---|
| Allow on feature branches, ask on `main` | allow `add`, `commit`, `push` | `main`, `master`: `commit` ask, `push` ask | none |
| Block every mutation on `main` | allow | `main`: **Deny all** | none |
| Hard-deny `push` everywhere | Never `push` | none | none |
| Allow only a small set | allow those operations | none | none |
| Per-repository exception | allow `commit`, `push` | `main`: `commit` ask, `push` ask | `/srv/repo`: `push` allow |
| Protect a release branch | allow | `release`: `push` ask | none |

The buttons and selectors in Desktop or the TUI are the primary way to enter
these values. The JSON shape above is the stored reference.

## Limitations

The plugin inspects the shell command string, so it can be bypassed by:

- Git behind a wrapper the scanner does not unwrap (`sudo git commit`, aliases,
  scripts that call git).
- Git invoked through something other than the shell tool.
- Compound commands the scanner cannot split.

`branch` is treated as a mutation, so `git branch` and
`git branch --show-current` are blocked or asked on a protected branch. Use
`git rev-parse --abbrev-ref HEAD` for a read-only branch check.

The branch and repository policy uses the **session directory**. If the session
is opened in a parent directory and the agent `cd`s into a repository, the
plugin cannot see that repository. Open the session in the repository.

### About `ask`

- **A configured `deny` is final.** The plugin hook runs only for `allow` and
  `ask`, so a `deny` in `opencode.json(c)` blocks the command before the plugin.
- **Non-interactive clients decide how to handle `ask`.** CI may reject or
  stall; keep `deny` for those environments.
- **"Allow always" is recorded** as approved git operations per the **Always
  scope**. A core `ask` is unchanged.
- **The plugin never downgrades.** A core `ask` stays `ask`.

It is a guardrail against accidental mutations, not a security boundary.

## Verify

1. Empty default policy: `git commit` is denied with a config message.
2. Default allows `commit`, `main` rule asks: the same command asks on `main`
   and runs on a feature branch.
3. A repository rule overrides the branch rule; unset operations still inherit.
4. With **Always scope → This project**, approving `commit` once stops later
   prompts for `commit` in that project; another project still asks.
5. With **Always scope → This session**, the approval stops prompts only in that
   session and its subagents.
6. With **Always scope → Ignore in Branch Guard**, "Allow always" does not stop
   the prompt.

## Uninstall

```sh
opencode plugin remove opencode-branch-guard
```

Or remove the entry from `plugins` and restart OpenCode. Settings and approvals
remain in plugin storage; reset the settings or purge approvals before
uninstalling if you want to remove them.

## Development

```sh
bun install
bun run typecheck
bun test
bun run build
bun run check:package
bun run check:tarball
```

`src/core.ts` holds the pure policy logic, `src/index.ts` the server plugin,
`src/tui*` and `src/gui*` the clients, and `src/approvals*` the approval mirror.
See [CONTRIBUTING.md](CONTRIBUTING.md) for the full pre-release checklist.

## License

MIT — see [LICENSE](./LICENSE). Author: Hugo Batista
(<https://github.com/hugobatista>).
