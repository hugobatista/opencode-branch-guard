import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { Plugin } from "@opencode/plugin"
import { BranchGuardDebugRpc } from "./debug-rpc"
import { clearDebug, debugPath, debugSize, writeDebug } from "./debug"
import { decide, gitOp, resolvePolicy, type Effect } from "./core"
import { BranchGuardSettingsRpc } from "./rpc"
import {
  MIGRATION_KEY,
  MIGRATION_MARKER,
  SETTINGS_KEY,
  fromLegacyOptions,
  hasRules,
  sanitizeSettings,
  settingsFromEnvelope,
  toConfig,
  type PluginSettings,
} from "./settings"

const execFileAsync = promisify(execFile)

// `ctx.vcs.get()` can return a stale or empty branch, so read it from git
// directly. Returns undefined outside a repository.
async function currentBranch(directory: string): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync(
      "git",
      ["-C", directory, "branch", "--show-current"],
      { timeout: 3000, windowsHide: true },
    )
    const branch = stdout.trim()
    return branch.length > 0 ? branch : undefined
  } catch {
    return undefined
  }
}

// The plugin context's location is not necessarily the session's repository, and
// the permission event does not carry a directory. Resolve it from the session.
async function sessionDirectory(ctx: Plugin.Context, sessionID: string): Promise<string | undefined> {
  try {
    return (await ctx.session.get({ sessionID })).location.directory
  } catch {
    return undefined
  }
}

// The settings are canonical after the first start. A pre-0.3.0 install can
// still carry the policy in `opencode.json(c)` options; import it exactly once,
// then record a marker so a later reset does not resurrect it.
async function loadSettings(ctx: Plugin.Context): Promise<PluginSettings> {
  const stored = await ctx.storage.get(SETTINGS_KEY)
  if (stored !== undefined) return sanitizeSettings(stored)

  const migrated = await ctx.storage.get(MIGRATION_KEY)
  if (migrated !== undefined) return sanitizeSettings(undefined)

  const legacy = fromLegacyOptions(ctx.options)
  if (legacy === undefined) return sanitizeSettings(undefined)

  await ctx.storage.set(SETTINGS_KEY, legacy)
  await ctx.storage.set(MIGRATION_KEY, MIGRATION_MARKER)
  return legacy
}

function details(value: Record<string, unknown> | undefined): string | undefined {
  if (value === undefined) return undefined
  try {
    return JSON.stringify(value)
  } catch {
    return "[unserializable details]"
  }
}

export default Plugin.define({
  id: "branch-guard",
  async setup(ctx) {
    // The server owns the policy. The settings page and the TUI edit the same
    // object over RPC; every change applies to the next permission event.
    let settings: PluginSettings = await loadSettings(ctx)
    const directories = new Map<string, string | null>()

    function debugLog(message: string, value?: Record<string, unknown>): void {
      if (!settings.debug) return
      writeDebug("debug", message, details(value))
    }

    // The handlers are built before the registration exists, but calls cannot
    // arrive until register resolves. The late binding lets every write notify
    // the other clients.
    let notify: ((settings: PluginSettings) => Promise<void>) | undefined

    function apply(next: PluginSettings): PluginSettings {
      settings = sanitizeSettings(next)
      return settings
    }

    const registration = await ctx.rpc.register(BranchGuardSettingsRpc, {
      get: async () => ({ settings }),
      set: async (input) => {
        const saved = apply(settingsFromEnvelope(input))
        await ctx.storage.set(SETTINGS_KEY, saved)
        await notify?.(saved)
        debugLog("settings saved", {
          branches: saved.branches.length,
          repos: saved.repos.length,
          allow: saved.default.allow.length,
          ask: saved.default.ask.length,
          deny: saved.default.deny.length,
        })
        return { settings: saved }
      },
      reset: async () => {
        await ctx.storage.remove(SETTINGS_KEY)
        const saved = apply(sanitizeSettings(undefined))
        await notify?.(saved)
        debugLog("settings reset")
        return { settings: saved }
      },
    })

    notify = (next) => registration.events.emit("updated", { settings: next })

    await ctx.rpc.register(BranchGuardDebugRpc, {
      info: async () => ({ path: debugPath(), bytes: debugSize() }),
      write: async (input) => {
        const value = input as { level?: unknown; message?: unknown; details?: unknown }
        if (value.level === "debug" || value.level === "warn" || value.level === "error") {
          if (typeof value.message === "string") {
            writeDebug(
              value.level,
              value.message,
              typeof value.details === "string" ? value.details : undefined,
            )
          }
        }
        return {}
      },
      clear: async () => {
        clearDebug()
        return {}
      },
    })

    await ctx.permission.hook("evaluate", async (event) => {
      // V2 names the shell action "shell"; ignore every other action.
      if (event.action !== "shell") return
      if (!settings.enabled) return

      // Read the policy where it is used: an RPC write may land while this
      // handler awaits git or the session lookup.
      const current = settings
      const config = toConfig(current)

      let directory: string | undefined
      if (hasRules(current)) {
        const cached = directories.get(event.sessionID)
        if (cached !== undefined) {
          directory = cached ?? undefined
        } else {
          directory = await sessionDirectory(ctx, event.sessionID)
          directories.set(event.sessionID, directory ?? null)
        }
      }

      const branch =
        current.branches.length > 0
          ? await currentBranch(directory ?? ctx.location.directory)
          : undefined
      const policy = resolvePolicy(config, branch, directory)

      // Aggregate every resource of a compound command. Precedence is
      // `deny > ask > allow`: a single denied operation blocks the command,
      // otherwise a single ask escalates it. Never downgrade an effect the
      // core already resolved (for example an `ask` from the user's config).
      let effect: Effect = "allow"
      let message: string | undefined
      const decisions: string[] = []
      for (const resource of event.resources) {
        const op = gitOp(resource)
        if (op === null) continue
        const decision = decide(op, policy)
        decisions.push(`${op}:${decision.effect}`)
        if (decision.effect === "deny") {
          effect = "deny"
          message = decision.message
          break
        }
        if (decision.effect === "ask") {
          effect = "ask"
          message ??= decision.message
        }
      }
      if (effect !== "allow") {
        event.effect = effect
        event.message = message
      }
      debugLog("permission", { branch, directory, effect, decisions })
    })
  },
})
