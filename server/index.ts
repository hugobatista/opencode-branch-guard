import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { Plugin } from "@opencode/plugin"
import { BranchGuardDebugRpc } from "./debug-rpc"
import { clearDebug, debugPath, debugSize, writeDebug } from "./debug"
import { decideAll, gitOps, resolvePolicy } from "../gui/lib/core"
import { BranchGuardApprovalsRpc, BranchGuardSettingsRpc } from "./rpc"
import { createApprovalStore } from "./approvals-store"
import {
  entryView,
  matchingEntryIDs,
  parseEntriesInput,
  parseOwnerInput,
  parseOwnersInput,
  parseRemoveInput,
  parseSearchInput,
  summarizeOwner,
  type ApprovalOwner,
  type ApprovalScope,
  type AlwaysScope,
} from "../gui/lib/approvals"
import {
  sanitizeSettings,
  settingsFromEnvelope,
  toConfig,
  type PluginSettings,
} from "../gui/lib/settings"
import { readSettings, resetSettings, saveSettings } from "./settings-store"
import { PLUGIN_VERSION } from "./version"

const execFileAsync = promisify(execFile)

/** Marks the prompts Branch Guard escalates itself, never a core `ask`. */
export const BRANCH_GUARD_MARKER = "Branch Guard: "

type SessionInfo = {
  readonly id: string
  readonly parentID?: string
  readonly projectID: string
  readonly title?: string
  readonly directory: string
}

type RootInfo = {
  readonly id: string
  readonly projectID: string
  readonly title?: string
  readonly directory: string
}

type PendingAsk = {
  readonly sessionID: string
  readonly resources: string[]
}

type EventLocation = {
  readonly directory: string
  readonly workspaceID?: string
}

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

function askMessage(scope: AlwaysScope, message: string | undefined): string {
  const base = message ?? "git mutation requires approval by config"
  const hint =
    scope === "none"
      ? " (Branch Guard ignores Allow always.)"
      : scope === "session"
        ? " (Allow always applies to this session and its subagents.)"
        : " (Allow always applies to this project.)"
  return `${BRANCH_GUARD_MARKER}${base}${hint}`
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

    // The plugin context's location is not necessarily the session's repository,
    // and the permission event does not carry a directory. Resolve it from the
    // session. Failures are not cached: a transient lookup must not disable
    // repository rules or approvals for the rest of the session.
    async function sessionInfo(sessionID: string): Promise<SessionInfo | undefined> {
      try {
        const info = await ctx.session.get({ sessionID })
        return {
          id: info.id,
          ...(info.parentID === undefined ? {} : { parentID: info.parentID }),
          projectID: info.projectID,
          ...(info.title === undefined ? {} : { title: info.title }),
          directory: info.location.directory,
        }
      } catch (error) {
        writeDebug("warn", "session lookup failed", details({ sessionID, error: String(error) }))
        return undefined
      }
    }

    const roots = new Map<string, RootInfo>()

    // Session-scoped approvals belong to the root session, so a subagent
    // created before or after the approval uses the same grant.
    async function rootOf(sessionID: string, initial: SessionInfo): Promise<RootInfo> {
      const cached = roots.get(sessionID)
      if (cached !== undefined) return cached
      let current = initial
      const chain: SessionInfo[] = [current]
      for (let depth = 0; current.parentID !== undefined && depth < 20; depth += 1) {
        const parent = await sessionInfo(current.parentID)
        if (parent === undefined || parent.id === current.id) break
        chain.push(parent)
        current = parent
      }
      const root: RootInfo = {
        id: current.id,
        projectID: current.projectID,
        ...(current.title === undefined ? {} : { title: current.title }),
        directory: current.directory,
      }
      for (const item of chain) roots.set(item.id, root)
      return root
    }

    // Import the pre-0.3.0 options once at startup, as before. The result is
    // deliberately not cached: currentSettings() re-reads storage every time.
    await currentSettings()

    const approvals = createApprovalStore({ storage: ctx.storage })
    let notifyApprovals: (() => Promise<void>) | undefined

    // The handlers are built before the registration exists, but calls cannot
    // arrive until register resolves. The late binding lets every write notify
    // the other clients.
    let notify: ((settings: PluginSettings) => Promise<void>) | undefined

    const registration = await ctx.rpc.register(BranchGuardSettingsRpc, {
      get: async () => ({ settings: await currentSettings() }),
      set: async (input) => {
        const previous = await currentSettings()
        const saved = await saveSettings(ctx, settingsFromEnvelope(input))
        lastKnown = saved
        await notify?.(saved)
        if (previous.alwaysScope !== saved.alwaysScope) {
          await notifyApprovals?.()
        }
        debugLog(saved.debug, "settings saved", {
          branches: saved.branches.length,
          repos: saved.repos.length,
          allow: saved.default.allow.length,
          ask: saved.default.ask.length,
          deny: saved.default.deny.length,
          alwaysScope: saved.alwaysScope,
        })
        return { settings: saved }
      },
      reset: async () => {
        const previous = await currentSettings()
        const saved = await resetSettings(ctx)
        lastKnown = saved
        await notify?.(saved)
        if (previous.alwaysScope !== saved.alwaysScope) {
          await notifyApprovals?.()
        }
        debugLog(saved.debug, "settings reset")
        return { settings: saved }
      },
      version: async () => ({ version: PLUGIN_VERSION }),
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

    async function liveTitle(owner: ApprovalOwner): Promise<ApprovalOwner> {
      if (owner.scope !== "session" || owner.sessionID === undefined) return owner
      try {
        const info = await ctx.session.get({ sessionID: owner.sessionID })
        const title = info.title?.trim()
        return title === undefined || title === "" ? owner : { ...owner, sessionTitle: title }
      } catch {
        return owner
      }
    }

    const approvalsRegistration = await ctx.rpc.register(BranchGuardApprovalsRpc, {
      stats: async () => approvals.stats(),
      owners: async (input) => {
        const query = parseOwnersInput(input)
        const scope = (await currentSettings()).alwaysScope
        const page = await approvals.owners(query)
        const owners = await Promise.all(
          page.owners.map(async (owner) => summarizeOwner(await liveTitle(owner), owner.scope === scope)),
        )
        return { owners, ...(page.next === undefined ? {} : { next: page.next }) }
      },
      entries: async (input) => {
        const query = parseEntriesInput(input)
        const scope = (await currentSettings()).alwaysScope
        const page = await approvals.entries(query)
        if (page.owner === undefined) return { entries: [] }
        const owner = await liveTitle(page.owner)
        const active = owner.scope === scope
        return {
          owner: summarizeOwner(owner, active),
          entries: page.entries.map((entry) => entryView(owner, entry, active)),
          ...(page.next === undefined ? {} : { next: page.next }),
        }
      },
      search: async (input) => {
        const query = parseSearchInput(input)
        const scope = (await currentSettings()).alwaysScope
        const page = await approvals.search(query)
        return {
          entries: page.hits.map((hit) => entryView(hit.owner, hit.entry, hit.owner.scope === scope)),
          ...(page.next === undefined ? {} : { next: page.next }),
        }
      },
      remove: async (input) => {
        const parsed = parseRemoveInput(input)
        if (parsed === undefined) return { removed: false }
        const removed = await approvals.remove(parsed.scope, parsed.ownerID, parsed.entryID)
        if (removed) await notifyApprovals?.()
        return { removed }
      },
      removeOwner: async (input) => {
        const parsed = parseOwnerInput(input)
        if (parsed === undefined) return { removed: false }
        const removed = await approvals.removeOwner(parsed.scope, parsed.ownerID)
        if (removed) await notifyApprovals?.()
        return { removed }
      },
      removeProject: async (input) => {
        const value = input as { projectID?: unknown }
        const projectID = typeof value.projectID === "string" ? value.projectID.trim() : ""
        if (projectID === "") return { removed: 0 }
        const removed = await approvals.removeProject(projectID)
        if (removed > 0) await notifyApprovals?.()
        return { removed }
      },
      purge: async (input) => {
        const value = input as { confirm?: unknown }
        if (value.confirm !== true) return { removed: 0 }
        const removed = await approvals.purge()
        if (removed > 0) await notifyApprovals?.()
        return { removed }
      },
    })

    notifyApprovals = () => approvalsRegistration.events.emit("updated", {})

    const pendingAsks = new Map<string, PendingAsk>()
    const controller = new AbortController()

    function isCurrentLocation(location: EventLocation): boolean {
      return location.directory === ctx.location.directory &&
        (location.workspaceID ?? undefined) === (ctx.location.workspaceID ?? undefined)
    }

    // The server loads the plugin at every open location. Event delivery can
    // reach more than one instance, but only the instance that owns the event's
    // location may mutate the shared settings and approval mirror.
    function isLocalEvent(event: { readonly location?: EventLocation }): boolean {
      if (event.location === undefined) return true
      return isCurrentLocation(event.location)
    }

    async function recordApproval(ask: PendingAsk): Promise<void> {
      const current = await currentSettings()
      if (!current.enabled || current.alwaysScope === "none") return
      const ops = gitOps(ask.resources)
      if (ops.length === 0) return
      const info = await sessionInfo(ask.sessionID)
      if (info === undefined) return
      // Fallback for hosts that omit event.location: only the location that
      // owns the session may write its approval mirror entry.
      if (info.directory !== ctx.location.directory) return
      let scope: ApprovalScope = "project"
      let ownerID = info.projectID
      let directory = info.directory
      let sessionTitle: string | undefined
      let originSessionID: string | undefined
      if (current.alwaysScope === "session") {
        const root = await rootOf(ask.sessionID, info)
        scope = "session"
        ownerID = root.id
        directory = root.directory
        sessionTitle = root.title
        if (root.id !== ask.sessionID) originSessionID = ask.sessionID
      }
      const result = await approvals.record(scope, ownerID, {
        projectID: info.projectID,
        directory,
        ...(scope === "session" && sessionTitle !== undefined ? { sessionTitle } : {}),
        ...(scope === "session" && originSessionID !== undefined ? { originSessionID } : {}),
      }, ops)
      if (!result.changed) return
      await notifyApprovals?.()
      debugLog(current.debug, "approval recorded", {
        scope,
        ownerID,
        projectID: info.projectID,
        ops,
      })
    }

    if (ctx.event !== undefined) {
      void (async () => {
        try {
          for await (const event of ctx.event.subscribe({
            types: ["permission.asked", "permission.replied", "session.deleted"],
            signal: controller.signal,
          })) {
            try {
              if (!isLocalEvent(event)) continue
              if (event.type === "permission.asked") {
                if (event.data.action !== "shell") continue
                if (typeof event.data.message !== "string" || !event.data.message.startsWith(BRANCH_GUARD_MARKER)) {
                  continue
                }
                pendingAsks.set(event.data.id, {
                  sessionID: event.data.sessionID,
                  resources: [...event.data.resources],
                })
                if (pendingAsks.size > 500) {
                  const oldest = pendingAsks.keys().next().value
                  if (typeof oldest === "string") pendingAsks.delete(oldest)
                }
              } else if (event.type === "permission.replied") {
                const ask = pendingAsks.get(event.data.requestID)
                pendingAsks.delete(event.data.requestID)
                if (ask === undefined || event.data.reply !== "always") continue
                await recordApproval(ask)
              } else if (event.type === "session.deleted") {
                const removed = await approvals.removeOwner("session", event.data.sessionID)
                roots.clear()
                if (removed) await notifyApprovals?.()
              }
            } catch (error) {
              writeDebug("warn", "approval event failed", details({ type: event.type, error: String(error) }))
            }
          }
        } catch (error) {
          if (!controller.signal.aborted) {
            writeDebug("warn", "approval event stream failed", details({ error: String(error) }))
          }
        }
      })()
    }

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

      // A repository rule overrides individual operations on top of the branch
      // rule, so both layers may be needed. Resolve the directory when either
      // kind of rule exists, and the branch whenever a branch rule exists.
      const needsDirectory = current.repos.length > 0 || current.branches.length > 0
      const info = needsDirectory ? await sessionInfo(event.sessionID) : undefined
      const directory = info?.directory
      const branch =
        current.branches.length > 0
          ? await currentBranch(directory ?? ctx.location.directory)
          : undefined
      const policy = resolvePolicy(config, branch, directory)

      // Never downgrade an effect the core already resolved (for example an
      // `ask` from the user's config): only escalate when needed.
      const decision = decideAll(ops, policy)
      let granted = false
      if (decision.effect === "deny") {
        event.effect = "deny"
        event.message = decision.message
      } else if (decision.effect === "ask") {
        const coreAllowed = event.effect === "allow"
        if (coreAllowed && current.alwaysScope !== "none") {
          const session = info ?? (await sessionInfo(event.sessionID))
          if (session !== undefined) {
            const owner =
              current.alwaysScope === "project"
                ? { scope: "project" as const, ownerID: session.projectID }
                : { scope: "session" as const, ownerID: (await rootOf(event.sessionID, session)).id }
            try {
              const stored = await approvals.find(owner.scope, owner.ownerID)
              if (stored !== undefined) {
                const matched = matchingEntryIDs(stored.entries, ops)
                if (matched !== undefined) {
                  await approvals.markUsed(owner.scope, owner.ownerID, matched)
                  granted = true
                  debugLog(current.debug, "approval matched", {
                    scope: owner.scope,
                    ownerID: owner.ownerID,
                    entries: matched.length,
                  })
                }
              }
            } catch (error) {
              writeDebug("warn", "approval lookup failed", details({ error: String(error) }))
            }
          }
        }
        if (!granted) {
          event.effect = "ask"
          event.message = coreAllowed
            ? askMessage(current.alwaysScope, decision.message)
            : decision.message
        }
      }
      debugLog(current.debug, "permission", {
        branch,
        directory,
        effect: event.effect,
        decisions: decision.decisions,
        alwaysScope: current.alwaysScope,
        granted,
      })
    })

    return async () => {
      controller.abort()
      await approvals.flushUsage()
    }
  },
})
