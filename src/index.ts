import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { Plugin } from "@opencode/plugin"
import { BranchGuardDebugRpc } from "./debug-rpc"
import { clearDebug, debugPath, debugSize, writeDebug } from "./debug"
import { decideAll, gitOps, resolvePolicy } from "./core"
import { BranchGuardSettingsRpc } from "./rpc"
import {
  sanitizeSettings,
  settingsFromEnvelope,
  toConfig,
  type PluginSettings,
} from "./settings"
import { readSettings, resetSettings, saveSettings } from "./settings-store"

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

function details(value: Record<string, unknown> | undefined): string | undefined {
  if (value === undefined) return undefined
  try {
    return JSON.stringify(value)
  } catch {
    return "[unserializable details]"
  }
}

// The plugin context's location is not necessarily the session's repository, and
// the permission event does not carry a directory. Resolve it from the session.
// Failures are not cached: a transient lookup must not disable repository rules
// for the rest of the session.
async function sessionDirectory(ctx: Plugin.Context, sessionID: string): Promise<string | undefined> {
  try {
    return (await ctx.session.get({ sessionID })).location.directory
  } catch (error) {
    writeDebug("warn", "session lookup failed", details({ sessionID, error: String(error) }))
    return undefined
  }
}

export default Plugin.define({
  id: "branch-guard",
  async setup(ctx) {
    // The plugin runs once per location, so a policy cached here would only
    // change when the host reloads this location. Storage is the shared source
    // of truth: every permission event re-reads it, and `lastKnown` is only a
    // fallback for a failed read.
    let lastKnown: PluginSettings | undefined

    async function currentSettings(): Promise<PluginSettings> {
      try {
        const current = await readSettings(ctx)
        lastKnown = current
        return current
      } catch (error) {
        writeDebug("warn", "settings read failed", details({ error: String(error) }))
        return lastKnown ?? sanitizeSettings(undefined)
      }
    }

    function debugLog(enabled: boolean, message: string, value?: Record<string, unknown>): void {
      if (!enabled) return
      writeDebug("debug", message, details(value))
    }

    // Import the pre-0.3.0 options once at startup, as before. The result is
    // deliberately not cached: currentSettings() re-reads storage every time.
    await currentSettings()

    // The handlers are built before the registration exists, but calls cannot
    // arrive until register resolves. The late binding lets every write notify
    // the other clients.
    let notify: ((settings: PluginSettings) => Promise<void>) | undefined

    const registration = await ctx.rpc.register(BranchGuardSettingsRpc, {
      get: async () => ({ settings: await currentSettings() }),
      set: async (input) => {
        const saved = await saveSettings(ctx, settingsFromEnvelope(input))
        lastKnown = saved
        await notify?.(saved)
        debugLog(saved.debug, "settings saved", {
          branches: saved.branches.length,
          repos: saved.repos.length,
          allow: saved.default.allow.length,
          ask: saved.default.ask.length,
          deny: saved.default.deny.length,
        })
        return { settings: saved }
      },
      reset: async () => {
        const saved = await resetSettings(ctx)
        lastKnown = saved
        await notify?.(saved)
        debugLog(saved.debug, "settings reset")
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

      // Parse before doing any work: a command without a known mutation needs
      // neither the policy nor the session and VCS lookups.
      const ops = gitOps(event.resources)
      if (ops.length === 0) return

      // A save from another location lands in storage while this handler may
      // be awaiting git; read the policy where it is used.
      const current = await currentSettings()
      if (!current.enabled) return
      const config = toConfig(current)

      // The branch (and the git call that resolves it) is only needed when no
      // repository rule matches; a repository rule replaces the branch rule.
      const needsDirectory = current.repos.length > 0 || current.branches.length > 0
      const directory = needsDirectory ? await sessionDirectory(ctx, event.sessionID) : undefined
      const repoRule = directory !== undefined ? config.repos?.[directory] : undefined
      const branch =
        current.branches.length > 0 && repoRule === undefined
          ? await currentBranch(directory ?? ctx.location.directory)
          : undefined
      const policy = resolvePolicy(config, branch, directory)

      // Never downgrade an effect the core already resolved (for example an
      // `ask` from the user's config): only escalate when needed.
      const decision = decideAll(ops, policy)
      if (decision.effect !== "allow") {
        event.effect = decision.effect
        event.message = decision.message
      }
      debugLog(current.debug, "permission", {
        branch,
        directory,
        effect: decision.effect,
        decisions: decision.decisions,
      })
    })
  },
})
