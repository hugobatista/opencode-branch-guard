# opencode-branch-guard

[![GitHub Tag](https://img.shields.io/github/v/tag/hugobatista/opencode-branch-guard?logo=github&label=latest)](https://go.hugobatista.com/gh/opencode-branch-guard/releases)
[![CI](https://img.shields.io/github/actions/workflow/status/hugobatista/opencode-branch-guard/ci.yml?label=CI)](https://go.hugobatista.com/gh/opencode-branch-guard/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/opencode-branch-guard.svg)](https://www.npmjs.com/package/opencode-branch-guard)
[![Check my other OpenCode addons](https://img.shields.io/badge/Check_my_other-OpenCode_addons-1f6feb?logo=opencode&logoColor=white)](https://github.com/stars/hugobatista/lists/my-opencode-addons)

OpenCode plugin. Controls git mutations (`commit`, `push`, `merge`, `rebase`,
`reset`, …) based on the current branch or repository, so protected branches
stay clean. Allow an operation, ask the user for approval, or deny it. Deny a
whole branch, allow a different policy per repository, and keep read-only
commands untouched. Settings are stored by the plugin's server and shared by the
TUI and OpenCode Desktop.

> **Requires OpenCode V2.** OpenCode V2 changed the plugin API; V1 plugin
> implementations do not run in V2. This plugin is built against
> `@opencode/plugin` V2 only.

## Motivation

OpenCode V2 already ships permissions with `allow`, `ask`, and `deny`. You can
write `{ "action": "shell", "resource": "git push *", "effect": "deny" }`. Those
rules are static: they match the command text. They cannot see the current
branch or the repository.

The problem: `git commit` has the same text on `main` and on `feat/x`. A static
rule cannot allow it on `feat/x` and ask on `main`. To protect `main`, you must
ask or deny `git commit` everywhere, including feature branches.

This plugin adds the missing input: the VCS state at command time. It resolves
the branch and the checkout directory, then decides per git operation.

### Differences from the built-in `ask`

| Aspect | Built-in permissions (V2) | branch-guard |
|---|---|---|
| Decision input | Command text pattern | Branch + directory + git operation |
| When decided | Config load (static) | Command time (dynamic) |
| Git awareness | None; raw shell patterns | Recognizes git mutations |
| Branch scope | None | Per exact branch name |
| Repository scope | None | Per checkout directory |
| Default | Permissive (`allow`); `ask` only where configured | Deny (fail-closed); unlisted mutation is blocked |
| Read-only commands | Need an explicit `allow` pattern | Pass automatically |
| Compound commands | Scanner splits into command resources | Parses the git op; aggregates `deny > ask > allow` |
| Persistence | "Allow always" saves project `allow` rules | Shared settings; "Allow always" is mirrored per the Always scope |

### When to use which

They compose. The built-in rules run first, and the plugin hooks into the
resolution:

- **Use built-in `deny` for absolute blocks.** A configured `deny` is final and
  the plugin never sees it. Example: block `git push` in every repository.
- **Use built-in `allow`/`ask` for tool-level rules** that do not depend on the
  branch, such as allowing `git status`.
- **Use the plugin for branch- and repository-aware policy** — the case the
  built-in rules cannot express.

The plugin escalates but never downgrades. If the core resolved `ask`, the
plugin keeps `ask`. See [About `ask`](#about-ask) for the interaction details.

## Demo

The screenshots come from a demo repository. The settings allow `commit` on a
feature branch, ask for `commit` on `main`, and deny `push` on `main`.

**Allowed on a feature branch.** The agent runs `git commit` with no prompt.

![OpenCode runs git commit on a feature branch without a prompt](https://raw.githubusercontent.com/hugobatista/opencode-branch-guard/main/docs/allow-feature.png)

**Asked on `main`.** The same command opens the permission prompt.

![OpenCode asks for approval before running git commit on main](https://raw.githubusercontent.com/hugobatista/opencode-branch-guard/main/docs/ask-on-main.png)

**Denied on `main`.** `git push` is blocked and the message explains why.

![OpenCode blocks git push on main with a config message](https://raw.githubusercontent.com/hugobatista/opencode-branch-guard/main/docs/deny-on-main.png)

## What it does

- Intercepts the `shell` permission via `ctx.permission.hook("evaluate")` and
  returns `effect: "allow" | "ask" | "deny"` when a git mutation matches the
  resolved policy.
- Reads the shared policy from server storage on every git mutation. The plugin
  runs once per location, so storage — not a per-location cache — is the source
  of truth: a save from any TUI or Desktop window applies to every location on
  the next command, without a restart.
- Records the git operations approved in the host's **Allow always** replies for
  its own prompts, according to the **Always scope** setting, and manages the
  mirror in the settings page. A project approval covers every session; a
  session approval covers its subagent sessions; **Ignore in Branch Guard**
  records nothing.
- Resolves the branch with `git -C <directory> branch --show-current`; the
  directory comes from the session (`ctx.session.get().location.directory`), not
  the plugin instance. A repository rule layers on top of the branch rule, so
  the branch is resolved whenever branch rules exist.
- Resolves each operation through the default policy, the matching branch
  rules in order, and then the repository rule. A rule stores only its
  exceptions; an operation without an override inherits the next layer. A
  `deny` in the default policy is a hard deny.
- Applies the same decision to every resource of a compound command, so
  `cd /tmp && git commit` is caught. Precedence across resources is
  `deny > ask > allow`.
- Passes read-only commands (`status`, `log`, `diff`, `fetch`, …) and anything
  that is not a known git mutation.
- Fails closed: with no settings, every git mutation is denied.

## Requirements

- **OpenCode V2.** The V2 release changed the plugin API; V1 plugin
  implementations do not run in V2.
- **OpenCode Desktop 2.4+** for the Desktop settings page. The TUI works in any
  OpenCode V2 client.
- [Bun](https://bun.sh) to install dependencies (dev only).

## Install

```sh
opencode plugin add opencode-branch-guard
```

Or add the package to `opencode.jsonc` (project or
`~/.config/opencode/opencode.jsonc`):

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["opencode-branch-guard"]
}
```

With no settings the plugin is **fail-closed**: it denies every git mutation.
Open **Settings → Branch Guard** in OpenCode Desktop, or run
`/branch-guard` in the TUI, to configure the policy. An upgrade from an older
version imports its `options` once.

> Settings are stored on the server and shared by every TUI and Desktop window.
> The `opencode.json(c)` file only registers the package; it does not carry the
> policy.

### Install from source (local dev)

1. Clone the repository, install dependencies and build the package:

   ```sh
   git clone https://github.com/hugobatista/opencode-branch-guard.git ~/code/projects/opencode-branch-guard
   cd ~/code/projects/opencode-branch-guard
   bun install
   bun run build
   ```

2. Register the package root in your `opencode.jsonc`. The root is required
   because the host resolves `./tui` and `./gui-experimental` from the package
   exports:

   ```jsonc
   {
     "$schema": "https://opencode.ai/config.json",
     "plugins": ["/home/your-user/code/projects/opencode-branch-guard"]
   }
   ```

3. Restart OpenCode and open **Settings → Branch Guard** or `/branch-guard`.

## Settings

Settings live on the server in the plugin's storage and are shared by every TUI
and Desktop window. The policy is read from storage for every permission
decision, so a change applies to all locations on the next git command; no
restart or plugin reload is needed. The plugin keeps only the last successfully
read policy as a fallback if a storage read fails. On the first start after
upgrading, the old `options` from `opencode.json(c)` are imported once; after
that they are ignored.

- **Desktop:** Settings → Branch Guard.
- **TUI:** command palette → **Branch Guard settings**, or `/branch-guard`
  (`/branchguard` also works).

The page shows the installed plugin version in its **About** section. Both
editors change the same object; the Desktop page keeps unsaved edits local until
you press **Save changes**. When the plugin is disabled, only **General → Enabled** and **About** remain; enable it to edit the other settings.

### Policy shape

Each known git operation has one of four settings:

| Setting | Result |
|---|---|
| Allow | The operation runs without prompting. |
| Ask | The client asks the user to approve the operation. |
| Deny | The operation is blocked in that rule. |
| Not set / Inherit | The next layer decides. In the default policy, Not set means denied unless a rule allows it. |

The **default policy** is the baseline. A **branch rule** matches one or more
exact branch names and overrides individual operations. **Branch rules are
ordered**: when several match, each later rule overrides the earlier ones for
the operations it sets. A **repository rule** overrides individual operations
for one exact session directory, after every matching branch rule. An operation
a rule does not list inherits the next layer.

The Desktop page and the TUI show one row per operation with a selector. The
JSON blocks below are reference shapes for the stored policy, not
`opencode.json(c)` content.

### Settings fields

| Field | Default | Description |
|---|---|---|
| Enabled | `true` | Enforce the policy. Off lets the host's own permissions decide. |
| Default policy | every operation Not set (fail-closed) | Baseline for every branch and repository. Not set denies the operation unless a rule allows it; Never is a hard deny no rule can override. |
| Branch rules | none | Ordered rules, each matching one or more exact branch names. A later matching rule overrides earlier ones for the operations it sets. Stores only its overrides. |
| Repository rules | none | One rule per absolute session directory. Its overrides win over the branch rule; unset operations still inherit the branch rule. |
| Always scope | this project | What the host's **Allow always** reply means to Branch Guard: **Ignore in Branch Guard**, **this project**, or **this session** (including its subagents). See [Allow always approvals](#allow-always-approvals). |
| Debug logging | `false` | Write `[branch-guard]` diagnostic lines to the plugin log file on the server. |

Rules are edited as cards in the Desktop page and as list entries in the TUI.
Each rule has one or more exact branch names, or one directory, and only its
exceptions. Branch rules also have a position in the override order. The Desktop
rule editor shows the inherited effect next to every operation and has
**Inherit all** and **Deny all** actions.

### Allow always approvals

OpenCode's **Allow always** saves a durable `allow` rule for the project. A
Branch Guard `ask` is evaluated after that rule, so the host's saved rule alone
does not stop the plugin from asking again. The plugin therefore records the git
operations in the request, not the host's shell patterns.

The **Always scope** setting chooses what the mirror means:

| Always scope | Branch Guard behaviour |
|---|---|
| Ignore in Branch Guard | The plugin does not record the reply and keeps asking. The host still saves its own project rule. |
| This project | The plugin stops asking in every session of the project. |
| This session | The plugin stops asking only in the session where you approved it, including its subagent sessions. Other sessions ask again. |

The mirror applies only to Branch Guard's own prompts. A core `ask` from your
`permissions` config is never downgraded, and an explicit `deny` is never
overridden. Removing an operation makes Branch Guard ask again for that
operation; it does not remove the host's own saved rule. Existing mirror entries
from an earlier version are migrated when possible: `git add *` becomes `add`,
`git commit *` becomes `commit`, and patterns that do not name a git operation,
such as `git -C *` or `tail *`, are discarded.

Manage the mirror in **Settings → Branch Guard → Approvals**. The Projects view is
grouped by project; the Sessions view groups root sessions by their project. The
list stays usable with many projects. It shows
the project path, the session title, the approved operations, the last use and
the use count. You can remove one operation, remove every operation for a project
or session, or purge everything. The purge is global and asks for confirmation.
When the scope is **Ignore**, existing entries are kept but marked as not in use.

The mirror is stored in the plugin's server storage, separate from the policy.
**Reset settings** does not delete it; use **Approvals → Purge all** for that.

### Debug log

**Debug logging** writes permission decisions, settings changes and errors to a
per-user file. It never includes command output, prompts, tokens or credentials.

- Linux: `$XDG_STATE_HOME/opencode/branch-guard/debug.log`, falling back to
  `~/.local/state/opencode/branch-guard/debug.log`.
- macOS: `~/Library/Application Support/opencode/branch-guard/debug.log`.
- Windows: `%LOCALAPPDATA%\opencode\branch-guard\debug.log`.

The file is capped at 1 MiB and rotated to `debug.log.1`. The Desktop **Debug**
section shows its server-side path and can copy, reveal or clear it; the TUI
dialog shows the same path and can clear it. Errors are written even when debug
logging is off.

### Breaking change in 0.3.0

Plugin `options` in `opencode.json(c)` are imported **once** at startup when no
shared settings exist yet. After that the shared settings are canonical and the
options are ignored. **Reset** removes the shared settings but does not import
the options again; re-enter the policy in **Settings → Branch Guard** (Desktop)
or `/branch-guard` (TUI). Until settings exist, the plugin is fail-closed and
denies every git mutation.

Rules store only their exceptions. The old rule lists are read as full
overrides, so an existing policy keeps exactly the same decisions until you edit
it. A legacy `match` string becomes a one-branch `matches` list.

Branch rules are ordered and may overlap. A later matching branch rule
overrides the earlier one for the operations it sets; operations it does not
list inherit from the previous matching rule. Repository rules apply after every
branch rule. The stored settings and the RPC shape changed; the migration is
transparent.

### How a policy is resolved

For an operation on branch `B` in directory `D`:

1. If the default policy says **Never**, the operation is denied. No branch or
   repository rule can override this.
2. Otherwise, start with the default policy: Allow, Ask, or Not set (denied).
3. Apply every branch rule that lists `B`, in order. Each rule that sets the
   operation overrides the previous value; an operation it does not set keeps
   the previous value.
4. Apply the repository rule for `D`. Its overrides win over the branch chain;
   operations it does not set keep the branch result.
5. Every operation not allowed or asked is denied. This keeps the plugin
   fail-closed.

The **Preview** in the Desktop settings shows the winning rule for each
operation, including `branch rule (main, master)` and `repository rule
(/path)`. Use **Never** in the default policy for a block that no rule may lift.

When OpenCode checks a compound command, the plugin aggregates every resource
with `deny > ask > allow`: one denied operation blocks the command, otherwise
one ask escalates it, otherwise it runs.

### Examples

Each example shows the stored policy shape. Use the Desktop page or the TUI
selector to enter the same values; the JSON blocks are reference shapes, not
`opencode.json(c)` content. A rule only stores its exceptions: an operation it
does not list inherits the next layer.

#### Common recipes

| Goal | Use |
|---|---|
| Allow work on normal branches, ask on protected branches | `default.allow` plus a branch rule with `matches` and `ask` overrides |
| Block every mutation on protected branches | The rule editor's **Deny all** action (a `deny` override for every operation) |
| Ask for every mutation | `default.ask` with every operation |
| Block one operation everywhere | `default.deny` (Never is absolute) |
| Different policy for one checkout | Repository `overrides` on top of the branch chain |
| Group branches and add an exception | Two ordered branch rules; the later one overrides only its operations |

#### 1. Allow on normal branches, ask on protected branches

```jsonc
{
  "default": {
    "allow": ["add", "checkout", "switch", "commit", "merge", "push", "rebase", "stash"]
  },
  "branches": [
    {
      "matches": ["main", "master"],
      "overrides": {
        "add": "ask", "checkout": "ask", "switch": "ask", "commit": "ask",
        "merge": "ask", "push": "ask", "rebase": "ask", "stash": "ask"
      }
    }
  ]
}
```

| Command | Feature branch | `main` / `master` |
|---|---|---|
| `git commit` | `allow` | `ask` |
| `git push` | `allow` | `ask` |
| `git switch` | `allow` | `ask` |
| `git reset` | `deny` | `deny` |
| `git tag` | `deny` | `deny` |
| `git status` | `allow` | `allow` |

The branch rule lists two exact branches. `reset` and `tag` are not in the
default allow list, so they stay denied on every branch.

#### 2. Block every mutation on protected branches

Use the rule editor's **Deny all** action. It writes a `deny` override for all
17 operations:

```jsonc
{
  "default": { "allow": ["commit", "push"] },
  "branches": [
    {
      "matches": ["main", "master"],
      "overrides": {
        "add": "deny", "branch": "deny", "checkout": "deny", "cherry-pick": "deny",
        "clean": "deny", "commit": "deny", "merge": "deny", "mv": "deny", "push": "deny",
        "rebase": "deny", "reset": "deny", "restore": "deny", "revert": "deny",
        "rm": "deny", "stash": "deny", "switch": "deny", "tag": "deny"
      }
    }
  ]
}
```

#### 3. Ask for every mutation

```jsonc
{
  "default": {
    "ask": ["add", "branch", "checkout", "cherry-pick", "clean", "commit", "merge", "mv", "push", "rebase", "reset", "restore", "revert", "rm", "stash", "switch", "tag"]
  }
}
```

Every mutation asks on every branch. Read-only commands pass. The user decides
each one.

#### 4. Ask on `main`, hard-deny `push` there

```jsonc
{
  "default": { "allow": ["commit", "push"] },
  "branches": [
    { "matches": ["main"], "overrides": { "commit": "ask", "push": "deny" } }
  ]
}
```

| Command | Feature branch | `main` |
|---|---|---|
| `git commit` | `allow` | `ask` |
| `git push` | `allow` | `deny` |
| `git merge` | `deny` | `deny` |

`merge` is not in the default allow list, so it is denied in both scopes.
`push` is denied only on `main`; a repository rule could still override it.

#### 5. Block `push` everywhere

```jsonc
{
  "default": {
    "allow": ["add", "checkout", "switch", "commit", "merge", "rebase", "stash"],
    "deny": ["push"]
  }
}
```

A `deny` in the default policy is a hard deny. `push` is blocked on every branch
and in every repository, even if a rule sets it to allow.

#### 6. Allow only a small set of operations

```jsonc
{
  "default": { "allow": ["commit", "push"] }
}
```

Only `commit` and `push` are permitted. Every other mutation is denied on every
branch. This is the strictest permissive form.

#### 7. Protect a release branch

```jsonc
{
  "default": { "allow": ["commit", "push", "merge"] },
  "branches": [
    {
      "matches": ["release"],
      "overrides": { "merge": "ask", "tag": "ask", "push": "deny", "reset": "deny", "clean": "deny" }
    }
  ]
}
```

On the branch named exactly `release`: `merge` and `tag` ask; `push`, `reset`
and `clean` are denied; `commit` inherits the default allow. Branch names match
exactly. There are no globs.

#### 8. Per-repository override

Allow work in a single checkout even on a protected branch by keying it on the
session directory:

```jsonc
{
  "default": { "allow": ["commit", "push"] },
  "branches": [
    { "matches": ["main"], "overrides": { "commit": "ask", "push": "deny" } }
  ],
  "repos": [
    {
      "matches": ["/home/you/code/projects/scratch"],
      "overrides": { "commit": "allow", "push": "allow", "reset": "allow" }
    }
  ]
}
```

In `/home/you/code/projects/scratch` the repository rule overrides `commit`,
`push` and `reset`. Operations it does not list still follow the `main` branch
rule, then the default. A worktree is a different directory: add its exact path
as another rule if it needs the same exceptions.

#### 9. Group branches and add an exception

Branch rules are ordered. The later rule overrides only the operations it sets,
so an exception does not repeat the whole group policy:

```jsonc
{
  "default": { "allow": ["commit", "push", "merge"] },
  "branches": [
    {
      "matches": ["main", "master", "release"],
      "overrides": { "commit": "ask", "push": "ask", "merge": "ask" }
    },
    {
      "matches": ["release"],
      "overrides": { "push": "allow" }
    }
  ]
}
```

| Command | `main` / `master` | `release` |
|---|---|---|
| `git commit` | `ask` (rule 1) | `ask` (rule 1) |
| `git push` | `ask` (rule 1) | **`allow` (rule 2)** |
| `git merge` | `ask` (rule 1) | `ask` (rule 1) |

If the two rules were reversed, `release` would get `push: ask` from rule 1.
Use **Move up** / **Move down** in the Desktop page or TUI to change the order.
A branch may appear in several rules.

#### 10. Compound commands

```jsonc
{
  "default": { "allow": ["add", "commit"], "deny": ["push"] }
}
```

| Command | Result |
|---|---|
| `git add . && git commit -m x` | `allow` (both allowed) |
| `git add . && git push` | `deny` (one resource denied) |
| `git add . && git reset` | `deny` (one resource not allowed) |

The plugin applies the policy to every resource of the command. Precedence is
`deny > ask > allow`.

#### 11. Effect precedence

```jsonc
{
  "default": { "allow": ["commit"], "ask": ["commit"] }
}
```

`commit` is in both `allow` and `ask`, so it asks: `ask` wins over `allow`.
A `deny` in the default policy wins over both and cannot be overridden.

## Limitations

The plugin inspects the shell command string, so it can be bypassed by:

- Git hidden behind a wrapper the scanner does not unwrap (`sudo git commit`,
  shell aliases, scripts that call git).
- Git invoked through a tool other than the shell tool (for example a
  subprocess started by a program the agent runs).
- Compound commands the scanner cannot split.

Also note that `branch` is treated as a mutation, so `git branch` and
`git branch --show-current` are blocked or asked on a protected branch. Use
`git rev-parse --abbrev-ref HEAD` if you need a read-only branch check there.

The branch and repository policy uses the **session directory**. If the session
is opened in a parent directory and the agent `cd`s into a repository, the
plugin cannot see that repository. Open the session in the repository; the
`Always` approval is still scoped to the session or project as configured.

### About `ask`

The `ask` effect sends the operation to the OpenCode permission prompt. It has
these limits:

- **An explicit `deny` in your own `permissions` config is final.** The plugin
  hook runs only for `allow` and `ask` decisions, so a `deny` rule in
  `opencode.json(c)` blocks the command before the plugin sees it.
- **Non-interactive clients decide how to handle `ask`.** A run without a user
  (for example CI) may reject or stall. Keep `deny` for those environments.
- **"Allow always" is recorded.** The host still saves its durable project
  `allow` rule, and Branch Guard records the approved git operations according
  to the **Always scope** setting. With **Ignore in Branch Guard**, the plugin
  does not record the reply and keeps asking. The mirror only covers Branch
  Guard's own prompts; a core `ask` is unchanged.
- **The plugin never downgrades.** If the core resolved an `ask` from your
  config, the plugin does not turn it into `allow`.

It is a guardrail against accidental mutations, not a security boundary.

## Verify

After configuring, restart OpenCode and try:

1. With an empty default policy: ask the agent to run `git commit` — the command
   is denied with `Blocked: git commit is not allowed by config`.
2. With the default set to ask for `commit`: the same command opens a permission
   prompt.
3. With the default set to allow `commit` on a feature branch: the same command
   runs without a prompt.
4. `git status` and `git log` are always allowed.
5. In a directory with a repository rule, its overrides apply; operations it does
   not list still follow the branch rule.
6. With the default allowing `commit` and `push`, and a `main` branch rule that
   asks for `commit` and denies `push`: `git push` is denied and `git commit`
   asks on `main`.
7. With **Always scope** set to **This project**, choose **Allow always** on a
   `git commit` prompt on `main`. A later `git commit` in that project runs
   without a prompt; a different project still asks.
8. With **Always scope** set to **This session**, the same approval only stops
   prompts in that session and its subagents; another session asks again.
9. With **Always scope** set to **Ignore in Branch Guard**, **Allow always** does
   not stop the Branch Guard prompt.

## Uninstall

```sh
opencode plugin remove opencode-branch-guard
```

Or remove the entry from `plugins` in your `opencode.jsonc` and restart
OpenCode.

## Development

```sh
bun install
bun run typecheck   # tsc --noEmit for the server/TUI and the Desktop page
bun test            # unit (core/settings) + functional (mocked plugin context)
bun run build       # server, RPC, TUI and Desktop bundles in dist/
bun run check:package
```

- `src/core.ts` — pure logic: git operation parsing, layered policy resolution,
  and the `allow`/`ask`/`deny` decision. No OpenCode imports. Fully unit-tested.
- `src/settings.ts` — the shared policy shape, sanitisation, legacy-rule
  migration and the conversion to the core `Config`.
- `src/settings-store.ts` — the storage-backed settings readers and writers.
- `src/index.ts` — the server plugin (`id: "branch-guard"`), a
  `Plugin.define({ id, setup })` from `@opencode/plugin`. It registers the
  settings RPC and hooks `ctx.permission.hook("evaluate")`.
- `src/tui.ts` + `src/tui-settings.ts` — TUI command and native settings dialogs.
- `src/gui.tsx` + `src/settings-page.tsx` — Desktop settings page.
- `src/rule-editor.tsx`, `src/policy-editor.tsx`, `src/preview-section.tsx`,
  `src/operation-picker.tsx` — the Desktop rule/default editors and preview.
- `src/rpc.ts` — the shared `get`/`set`/`reset` contract and `updated` event.
- `scripts/build.ts` — bundles `src/index.ts`, `src/rpc.ts` and `src/tui.ts`,
  emits declarations, then builds the Desktop bundle with Vite.

Run the [pre-release checklist](CONTRIBUTING.md#pre-release-checklist) before
publishing.

## License

MIT — see [LICENSE](./LICENSE). Author: Hugo Batista
(<https://github.com/hugobatista>).
