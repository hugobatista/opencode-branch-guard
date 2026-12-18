import { afterAll, describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import plugin, { BRANCH_GUARD_MARKER } from "../server/index"
import pkg from "../package.json"
import {
  OPS,
  type BranchPolicy,
  type BranchRulePolicy,
  type Config,
  type Effect,
  type GitOp,
} from "../gui/lib/core"
import { MIGRATION_KEY, MIGRATION_MARKER, SETTINGS_KEY, sanitizeSettings, type PluginSettings } from "../gui/lib/settings"
import { ownerKey } from "../gui/lib/approvals"

type Evaluation = {
  action: string
  sessionID: string
  resources: string[]
  effect: "allow" | "ask" | "deny"
  message?: string
}

type SettingsHandlers = {
  get: () => Promise<{ settings: PluginSettings }>
  set: (input: { settings: PluginSettings }) => Promise<{ settings: PluginSettings }>
  reset: () => Promise<{ settings: PluginSettings }>
  version: () => Promise<{ version: string }>
}

type ApprovalsHandlers = {
  stats: () => Promise<unknown>
  owners: (input?: unknown) => Promise<unknown>
  entries: (input?: unknown) => Promise<unknown>
  search: (input?: unknown) => Promise<unknown>
  remove: (input?: unknown) => Promise<unknown>
  removeOwner: (input?: unknown) => Promise<unknown>
  removeProject: (input?: unknown) => Promise<unknown>
  purge: (input?: unknown) => Promise<unknown>
}

type SessionRecord = {
  id: string
  parentID?: string
  projectID: string
  title?: string
  location: { directory: string }
}

type TestEvent = {
  type: string
  data: Record<string, unknown>
  location?: { directory: string; workspaceID?: string }
}

const SESSION = "ses_test"
const PROJECT = "project_test"

function makeRepo(branch: string): string {
  const directory = mkdtempSync(join(tmpdir(), "branch-guard-test-"))
  execFileSync("git", ["init", "-b", branch, directory])
  return directory
}

const MAIN_REPO = makeRepo("main")
const FEATURE_REPO = makeRepo("feature/x")
const TEST_STATE_HOME = mkdtempSync(join(tmpdir(), "branch-guard-state-"))
const PREVIOUS_STATE_ENV = {
  XDG_STATE_HOME: process.env.XDG_STATE_HOME,
  HOME: process.env.HOME,
  USERPROFILE: process.env.USERPROFILE,
  LOCALAPPDATA: process.env.LOCALAPPDATA,
}
// These tests intentionally trigger debug-log warning paths; keep them out
// of the developer's real plugin log.
process.env.XDG_STATE_HOME = TEST_STATE_HOME
process.env.HOME = TEST_STATE_HOME
process.env.USERPROFILE = TEST_STATE_HOME
process.env.LOCALAPPDATA = TEST_STATE_HOME

afterAll(() => {
  rmSync(MAIN_REPO, { recursive: true, force: true })
  rmSync(FEATURE_REPO, { recursive: true, force: true })
  rmSync(TEST_STATE_HOME, { recursive: true, force: true })
  for (const [key, value] of Object.entries(PREVIOUS_STATE_ENV)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
})

const policyOf = (value: BranchPolicy | undefined) => ({
  allow: value?.allow ?? [],
  ask: value?.ask ?? [],
  deny: value?.deny ?? [],
})

/** Expand a legacy-style policy into a full override map. */
function fullOverrides(policy: BranchPolicy): Partial<Record<GitOp, Effect>> {
  const overrides: Partial<Record<GitOp, Effect>> = {}
  for (const op of OPS) {
    overrides[op] = policy.deny?.includes(op)
      ? "deny"
      : policy.ask?.includes(op)
        ? "ask"
        : policy.allow?.includes(op)
          ? "allow"
          : "deny"
  }
  return overrides
}

function ruleOf(matches: string[], policy: BranchPolicy): BranchRulePolicy {
  return { matches, overrides: fullOverrides(policy) }
}

/** Convert the test config into the settings shape the plugin consumes. */
function settingsOf(config: Config): PluginSettings {
  return sanitizeSettings({
    default: policyOf(config.default),
    branches: (config.branches ?? []).map((value) => ({
      matches: [...value.matches],
      overrides: value.overrides,
    })),
    repos: Object.entries(config.repos ?? {}).map(([match, value]) => ({
      matches: [match],
      overrides: value.overrides,
    })),
  })
}

async function createHarness(
  settings: PluginSettings | undefined,
  directory: string,
  options?: Config,
  storage?: Map<string, unknown>,
) {
  const evaluations: Array<(event: Evaluation) => Promise<void> | void> = []
  const stored = storage ?? new Map<string, unknown>()
  if (settings !== undefined) stored.set(SETTINGS_KEY, settings)
  const events: Array<{ name: string; data: unknown }> = []
  const registrations = new Map<string, unknown>()
  const settingsHandlers = (): SettingsHandlers => registrations.get("branch-guard.settings") as SettingsHandlers
  const approvalsHandlers = (): ApprovalsHandlers => registrations.get("branch-guard.approvals") as ApprovalsHandlers
  let storageReads = 0
  let sessionReads = 0
  let storageFailures = 0
  let sessionFailures = 0

  const sessions = new Map<string, SessionRecord>()
  sessions.set(SESSION, {
    id: SESSION,
    projectID: PROJECT,
    title: "Test session",
    location: { directory },
  })
  const subscribers = new Set<(event: TestEvent) => void>()

  const ctx = {
    options,
    location: { directory, project: { id: PROJECT, directory } },
    storage: {
      get: async (key: string) => {
        storageReads += 1
        if (storageFailures > 0) {
          storageFailures -= 1
          throw new Error("storage unavailable")
        }
        return stored.get(key)
      },
      set: async (key: string, value: unknown) => {
        stored.set(key, value)
      },
      remove: async (key: string) => {
        stored.delete(key)
      },
      scan: async (input: { prefix: string; after?: string; limit?: number }) => {
        const keys = [...stored.keys()].filter((key) => key.startsWith(input.prefix)).sort()
        const start = input.after === undefined ? 0 : keys.indexOf(input.after) + 1
        const page = keys.slice(start, start + (input.limit ?? 100))
        const last = page[page.length - 1]
        return {
          entries: page.map((key) => ({ key, value: stored.get(key) })),
          ...(start + page.length < keys.length && last !== undefined ? { next: last } : {}),
        }
      },
    },
    session: {
      get: async ({ sessionID }: { sessionID: string }) => {
        sessionReads += 1
        if (sessionFailures > 0) {
          sessionFailures -= 1
          throw new Error("session unavailable")
        }
        return (
          sessions.get(sessionID) ?? {
            id: sessionID,
            projectID: PROJECT,
            location: { directory },
          }
        )
      },
    },
    permission: {
      hook: async (name: string, callback: (event: Evaluation) => Promise<void> | void) => {
        if (name === "evaluate") evaluations.push(callback)
        return { dispose: async () => {} }
      },
    },
    rpc: {
      register: async (definition: { id: string }, value: unknown) => {
        registrations.set(definition.id, value)
        return {
          events: {
            emit: async (name: string, data: unknown) => {
              events.push({ name, data })
            },
          },
        }
      },
    },
    event: {
      subscribe: () => {
        const queue: TestEvent[] = []
        let wake: (() => void) | undefined
        const push = (event: TestEvent) => {
          queue.push(event)
          wake?.()
          wake = undefined
        }
        subscribers.add(push)
        return {
          [Symbol.asyncIterator]() {
            return {
              async next(): Promise<IteratorResult<TestEvent>> {
                while (queue.length === 0) {
                  await new Promise<void>((resolve) => {
                    wake = resolve
                  })
                }
                return { value: queue.shift()!, done: false }
              },
              async return(): Promise<IteratorResult<TestEvent>> {
                subscribers.delete(push)
                return { value: undefined, done: true }
              },
            }
          },
        }
      },
    },
  }

  await plugin.setup(ctx as never)
  // Measure the permission path only: setup may migrate legacy options.
  storageReads = 0
  sessionReads = 0

  return {
    registered: evaluations.length,
    async evaluate(
      action: string,
      resources: string[],
      initial: Evaluation["effect"] = "allow",
      sessionID = SESSION,
    ): Promise<Evaluation> {
      const event: Evaluation = { action, sessionID, resources, effect: initial }
      for (const callback of evaluations) await callback(event)
      return event
    },
    async emit(event: TestEvent): Promise<void> {
      for (let attempt = 0; attempt < 50 && subscribers.size === 0; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0))
      }
      for (const push of subscribers) push(event)
      await new Promise((resolve) => setTimeout(resolve, 0))
      await new Promise((resolve) => setTimeout(resolve, 0))
    },
    addSession(session: SessionRecord): void {
      sessions.set(session.id, session)
    },
    get: () => settingsHandlers().get(),
    set: (settings: PluginSettings) => settingsHandlers().set({ settings }),
    reset: () => settingsHandlers().reset(),
    version: () => settingsHandlers().version(),
    approvals: () => approvalsHandlers(),
    stored: () => stored.get(SETTINGS_KEY),
    storage: stored,
    events,
    failStorageRead: (times = 1) => {
      storageFailures = times
    },
    failSessionLookup: (times = 1) => {
      sessionFailures = times
    },
    storageReads: () => storageReads,
    sessionReads: () => sessionReads,
  }
}

describe("branch-guard plugin", () => {
  const base: Config = {
    default: { allow: ["commit", "push"] },
    branches: [ruleOf(["main"], { allow: [] })],
  }

  test("registers one evaluate hook", async () => {
    const harness = await createHarness(settingsOf(base), FEATURE_REPO)
    expect(harness.registered).toBe(1)
  })

  test("does nothing when disabled", async () => {
    const harness = await createHarness({ ...settingsOf(base), enabled: false }, MAIN_REPO)
    const event = await harness.evaluate("shell", ["git commit -m x"])
    expect(event.effect).toBe("allow")
  })

  test("ignores non-shell actions", async () => {
    const harness = await createHarness(settingsOf(base), MAIN_REPO)
    const event = await harness.evaluate("read", ["git commit"])
    expect(event.effect).toBe("allow")
  })

  test("blocks a denied mutation on a protected branch", async () => {
    const harness = await createHarness(settingsOf(base), MAIN_REPO)
    const event = await harness.evaluate("shell", ["git commit -m x"])
    expect(event.effect).toBe("deny")
    expect(event.message).toContain("commit")
  })

  test("allows a permitted mutation on a feature branch", async () => {
    const harness = await createHarness(settingsOf(base), FEATURE_REPO)
    const event = await harness.evaluate("shell", ["git commit -m x"])
    expect(event.effect).toBe("allow")
  })

  test("passes read-only commands", async () => {
    const harness = await createHarness(settingsOf(base), MAIN_REPO)
    const event = await harness.evaluate("shell", ["git status", "git log"])
    expect(event.effect).toBe("allow")
  })

  test("the repo override wins over the branch rule", async () => {
    const config: Config = {
      default: { allow: ["push"] },
      branches: [ruleOf(["main"], { allow: [] })],
      repos: { [MAIN_REPO]: { overrides: { commit: "allow" } } },
    }
    const harness = await createHarness(settingsOf(config), MAIN_REPO)
    const event = await harness.evaluate("shell", ["git commit -m x"])
    expect(event.effect).toBe("allow")
  })

  test("denies every mutation when fail-closed with no settings", async () => {
    const harness = await createHarness(sanitizeSettings(undefined), FEATURE_REPO)
    const event = await harness.evaluate("shell", ["git commit -m x"])
    expect(event.effect).toBe("deny")
  })

  test("stored settings win over legacy options", async () => {
    const stored = settingsOf({ default: { allow: ["push"] } })
    const harness = await createHarness(stored, FEATURE_REPO, { default: { allow: ["commit"] } })
    const commit = await harness.evaluate("shell", ["git commit -m x"])
    expect(commit.effect).toBe("deny")
    const push = await harness.evaluate("shell", ["git push"])
    expect(push.effect).toBe("allow")
    expect(harness.stored()).toEqual(stored)
  })

  test("migrates legacy options once when no settings exist", async () => {
    const harness = await createHarness(undefined, FEATURE_REPO, base)
    expect(await harness.get()).toEqual({ settings: settingsOf(base) })
    expect(harness.stored()).toEqual(settingsOf(base))
    expect(harness.storage.get(MIGRATION_KEY)).toEqual(MIGRATION_MARKER)

    const commit = await harness.evaluate("shell", ["git commit -m x"])
    expect(commit.effect).toBe("allow")

    const onMain = await createHarness(undefined, MAIN_REPO, base)
    const denied = await onMain.evaluate("shell", ["git commit -m x"])
    expect(denied.effect).toBe("deny")
  })

  test("does not import legacy options after a reset", async () => {
    const storage = new Map<string, unknown>()
    const first = await createHarness(undefined, FEATURE_REPO, base, storage)
    expect(first.stored()).toEqual(settingsOf(base))

    await first.reset()
    expect(first.stored()).toBeUndefined()
    expect(storage.get(MIGRATION_KEY)).toEqual(MIGRATION_MARKER)

    const second = await createHarness(undefined, FEATURE_REPO, base, storage)
    expect(await second.get()).toEqual({ settings: sanitizeSettings(undefined) })
    const event = await second.evaluate("shell", ["git commit -m x"])
    expect(event.effect).toBe("deny")
  })

  test("no options and no settings stays fail-closed without a migration marker", async () => {
    const harness = await createHarness(undefined, FEATURE_REPO)
    expect(await harness.get()).toEqual({ settings: sanitizeSettings(undefined) })
    expect(harness.stored()).toBeUndefined()
    expect(harness.storage.get(MIGRATION_KEY)).toBeUndefined()
  })

  test("checks every resource of a compound command", async () => {
    const harness = await createHarness(settingsOf(base), MAIN_REPO)
    const event = await harness.evaluate("shell", ["cd /tmp", "git commit -m x"])
    expect(event.effect).toBe("deny")
  })

  test("asks for a mutation listed in ask on a protected branch", async () => {
    const config: Config = {
      default: { allow: ["commit", "push"] },
      branches: [ruleOf(["main"], { allow: [], ask: ["commit"] })],
    }
    const harness = await createHarness(settingsOf(config), MAIN_REPO)
    const event = await harness.evaluate("shell", ["git commit -m x"])
    expect(event.effect).toBe("ask")
    expect(event.message).toContain("commit")
  })

  test("denies mutations not listed in ask on a protected branch", async () => {
    const config: Config = {
      default: { allow: ["commit", "push"] },
      branches: [ruleOf(["main"], { allow: [], ask: ["commit"] })],
    }
    const harness = await createHarness(settingsOf(config), MAIN_REPO)
    const event = await harness.evaluate("shell", ["git push"])
    expect(event.effect).toBe("deny")
  })

  test("a denied resource wins over an asked resource in a compound command", async () => {
    const config: Config = {
      default: { allow: [] },
      branches: [ruleOf(["main"], { allow: [], ask: ["commit"] })],
    }
    const harness = await createHarness(settingsOf(config), MAIN_REPO)
    const event = await harness.evaluate("shell", ["git commit -m x", "git push"])
    expect(event.effect).toBe("deny")
  })

  test("an asked resource escalates a compound command with allowed resources", async () => {
    const config: Config = {
      default: { allow: ["add"] },
      branches: [ruleOf(["main"], { allow: ["add"], ask: ["commit"] })],
    }
    const harness = await createHarness(settingsOf(config), MAIN_REPO)
    const event = await harness.evaluate("shell", ["git add .", "git commit -m x"])
    expect(event.effect).toBe("ask")
  })

  test("the repo override replaces the branch ask", async () => {
    const config: Config = {
      default: { allow: [] },
      branches: [ruleOf(["main"], { allow: [], ask: ["commit"] })],
      repos: { [MAIN_REPO]: { overrides: { commit: "allow" } } },
    }
    const harness = await createHarness(settingsOf(config), MAIN_REPO)
    const event = await harness.evaluate("shell", ["git commit -m x"])
    expect(event.effect).toBe("allow")
  })

  test("a branch rule can cover several branches", async () => {
    const config: Config = {
      default: { allow: ["commit"] },
      branches: [ruleOf(["main", "master"], { allow: [], ask: ["commit"] })],
    }
    const harness = await createHarness(settingsOf(config), MAIN_REPO)
    const event = await harness.evaluate("shell", ["git commit -m x"])
    expect(event.effect).toBe("ask")
  })

  test("a later branch rule overrides earlier operations", async () => {
    const config: Config = {
      default: { allow: ["commit", "push"] },
      branches: [
        { matches: ["main"], overrides: { commit: "ask", push: "ask" } },
        { matches: ["main"], overrides: { push: "allow" } },
      ],
    }
    const harness = await createHarness(settingsOf(config), MAIN_REPO)

    const commit = await harness.evaluate("shell", ["git commit -m x"])
    expect(commit.effect).toBe("ask")

    const push = await harness.evaluate("shell", ["git push"])
    expect(push.effect).toBe("allow")
  })

  test("a sparse repo rule inherits the branch rule for unset operations", async () => {
    const config: Config = {
      default: { allow: ["commit", "push"] },
      branches: [{ matches: ["main"], overrides: { push: "ask" } }],
      repos: { [MAIN_REPO]: { overrides: { commit: "allow" } } },
    }
    const harness = await createHarness(settingsOf(config), MAIN_REPO)

    const commit = await harness.evaluate("shell", ["git commit -m x"])
    expect(commit.effect).toBe("allow")

    const push = await harness.evaluate("shell", ["git push"])
    expect(push.effect).toBe("ask")
  })

  test("does not downgrade an ask already resolved by the core", async () => {
    const harness = await createHarness(settingsOf(base), FEATURE_REPO)
    const event = await harness.evaluate("shell", ["git commit -m x"], "ask")
    expect(event.effect).toBe("ask")
  })

  test("stores the policy under the settings key", async () => {
    const settings = settingsOf(base)
    const harness = await createHarness(settings, FEATURE_REPO)
    expect(harness.stored()).toEqual(settings)
  })

  test("a set applies to the next evaluation and persists", async () => {
    const harness = await createHarness(sanitizeSettings(undefined), FEATURE_REPO)
    const denied = await harness.evaluate("shell", ["git commit -m x"])
    expect(denied.effect).toBe("deny")

    const next = settingsOf({ default: { allow: ["commit"] } })
    const saved = await harness.set(next)
    expect(saved.settings).toEqual(next)
    expect(harness.stored()).toEqual(next)

    const allowed = await harness.evaluate("shell", ["git commit -m x"])
    expect(allowed.effect).toBe("allow")
  })

  test("set notifies the shared updated event", async () => {
    const harness = await createHarness(sanitizeSettings(undefined), FEATURE_REPO)
    const next = settingsOf({ default: { allow: ["commit"] } })
    await harness.set(next)
    expect(harness.events).toContainEqual({ name: "updated", data: { settings: next } })
  })

  test("version returns the installed package version", async () => {
    const harness = await createHarness(sanitizeSettings(undefined), FEATURE_REPO)
    expect(await harness.version()).toEqual({ version: pkg.version })
  })

  test("reset removes the stored key and restores fail-closed", async () => {
    const harness = await createHarness(settingsOf(base), FEATURE_REPO)
    const reset = await harness.reset()
    expect(reset.settings).toEqual(sanitizeSettings(undefined))
    expect(harness.stored()).toBeUndefined()

    const event = await harness.evaluate("shell", ["git commit -m x"])
    expect(event.effect).toBe("deny")
  })

  test("get returns the shared settings", async () => {
    const settings = settingsOf(base)
    const harness = await createHarness(settings, FEATURE_REPO)
    expect(await harness.get()).toEqual({ settings })
  })

  test("a settings change from another location applies to the next evaluation", async () => {
    const storage = new Map<string, unknown>()
    const before = settingsOf({
      default: { allow: [] },
      branches: [ruleOf(["main"], { allow: [], ask: ["add", "commit"] })],
    })
    const kleys = await createHarness(before, MAIN_REPO, undefined, storage)
    const other = await createHarness(undefined, FEATURE_REPO, undefined, storage)

    const asked = await kleys.evaluate("shell", ["git add .", "git commit -m x"])
    expect(asked.effect).toBe("ask")

    const after = settingsOf({
      default: { allow: [] },
      branches: [ruleOf(["main"], { allow: [], ask: ["add", "commit"] })],
      repos: { [MAIN_REPO]: { overrides: { add: "allow", commit: "allow" } } },
    })
    await other.set(after)

    const allowed = await kleys.evaluate("shell", ["git add .", "git commit -m x"])
    expect(allowed.effect).toBe("allow")
  })

  test("get reads the shared storage instead of an instance cache", async () => {
    const storage = new Map<string, unknown>()
    const first = await createHarness(settingsOf({ default: { allow: [] } }), MAIN_REPO, undefined, storage)
    const second = await createHarness(undefined, FEATURE_REPO, undefined, storage)

    const next = settingsOf({ default: { allow: ["commit"] } })
    await first.set(next)
    expect((await second.get()).settings).toEqual(next)
  })

  test("a failed session lookup is retried on the next evaluation", async () => {
    const config: Config = {
      default: { allow: [] },
      branches: [ruleOf(["main"], { allow: [], ask: ["commit"] })],
      repos: { [MAIN_REPO]: { overrides: { commit: "allow" } } },
    }
    const harness = await createHarness(settingsOf(config), MAIN_REPO)
    harness.failSessionLookup(1)

    const fallback = await harness.evaluate("shell", ["git commit -m x"])
    expect(fallback.effect).toBe("ask")

    const retried = await harness.evaluate("shell", ["git commit -m x"])
    expect(retried.effect).toBe("allow")
  })

  test("a command without a git mutation skips the policy and session lookups", async () => {
    const harness = await createHarness(settingsOf(base), MAIN_REPO)
    const event = await harness.evaluate("shell", ["ls -la", "cat README.md"])
    expect(event.effect).toBe("allow")
    expect(harness.storageReads()).toBe(0)
    expect(harness.sessionReads()).toBe(0)
  })

  test("uses the last known settings when a storage read fails", async () => {
    const harness = await createHarness(settingsOf({ default: { allow: ["commit"] } }), FEATURE_REPO)

    const allowed = await harness.evaluate("shell", ["git commit -m x"])
    expect(allowed.effect).toBe("allow")

    harness.failStorageRead(1)
    const fallback = await harness.evaluate("shell", ["git commit -m x"])
    expect(fallback.effect).toBe("allow")
  })

  function askConfig(): Config {
    return {
      default: { allow: ["add", "commit"] },
      branches: [ruleOf(["main"], { allow: ["add"], ask: ["commit"] })],
    }
  }

  async function recordAlways(
    harness: Awaited<ReturnType<typeof createHarness>>,
    input: {
      id: string
      sessionID?: string
      resources?: string[]
      save?: string[]
      message?: string
    },
  ): Promise<void> {
    const sessionID = input.sessionID ?? SESSION
    const message =
      input.message ??
      `${BRANCH_GUARD_MARKER}git commit requires approval by config (Allow always applies to this project.)`
    await harness.emit({
      type: "permission.asked",
      data: {
        id: input.id,
        sessionID,
        action: "shell",
        resources: input.resources ?? ["git commit -m x"],
        save: input.save ?? ["git commit *"],
        message,
      },
    })
    await harness.emit({
      type: "permission.replied",
      data: { sessionID, requestID: input.id, reply: "always" },
    })
  }

  test("permission events are handled only by the instance for their location", async () => {
    const settings = { ...settingsOf(askConfig()), alwaysScope: "project" as const }
    const owner = await createHarness(settings, MAIN_REPO)
    const other = await createHarness(settings, FEATURE_REPO)
    const location = { directory: MAIN_REPO }
    const message = `${BRANCH_GUARD_MARKER}git commit requires approval by config (Allow always applies to this project.)`
    const asked = {
      type: "permission.asked",
      location,
      data: {
        id: "per_scoped",
        sessionID: SESSION,
        action: "shell",
        resources: ["git commit -m x"],
        save: ["git commit *"],
        message,
      },
    }
    const replied = {
      type: "permission.replied",
      location,
      data: { sessionID: SESSION, requestID: "per_scoped", reply: "always" },
    }
    await owner.emit(asked)
    await other.emit(asked)
    await owner.emit(replied)
    await other.emit(replied)

    expect(owner.storage.has(ownerKey("project", PROJECT))).toBe(true)
    expect(other.storage.has(ownerKey("project", PROJECT))).toBe(false)
    const notify = (harness: Awaited<ReturnType<typeof createHarness>>) =>
      harness.events.filter((event) => event.name === "updated").length
    expect(notify(owner)).toBe(1)
    expect(notify(other)).toBe(0)
  })

  test("a permission event without location is ignored by a non-owning instance", async () => {
    const settings = { ...settingsOf(askConfig()), alwaysScope: "project" as const }
    const harness = await createHarness(settings, FEATURE_REPO)
    harness.addSession({
      id: SESSION,
      projectID: PROJECT,
      title: "Test session",
      location: { directory: MAIN_REPO },
    })
    const message = `${BRANCH_GUARD_MARKER}git commit requires approval by config (Allow always applies to this project.)`
    await harness.emit({
      type: "permission.asked",
      data: {
        id: "per_fallback_location",
        sessionID: SESSION,
        action: "shell",
        resources: ["git commit -m x"],
        save: ["git commit *"],
        message,
      },
    })
    await harness.emit({
      type: "permission.replied",
      data: { sessionID: SESSION, requestID: "per_fallback_location", reply: "always" },
    })

    expect(harness.storage.has(ownerKey("project", PROJECT))).toBe(false)
    expect(harness.events.filter((event) => event.name === "updated")).toHaveLength(0)
  })

  test("a project always approval stops the plugin from asking again", async () => {
    const harness = await createHarness({ ...settingsOf(askConfig()), alwaysScope: "project" }, MAIN_REPO)
    const ask = await harness.evaluate("shell", ["git commit -m x"])
    expect(ask.effect).toBe("ask")
    expect(ask.message?.startsWith(BRANCH_GUARD_MARKER)).toBe(true)

    await recordAlways(harness, { id: "per_project" })
    expect(harness.storage.has(ownerKey("project", PROJECT))).toBe(true)

    const allowed = await harness.evaluate("shell", ["git commit -m x"])
    expect(allowed.effect).toBe("allow")
    expect(allowed.message).toBeUndefined()
  })

  test("an approved operation covers a command with different arguments", async () => {
    const harness = await createHarness({ ...settingsOf(askConfig()), alwaysScope: "project" }, MAIN_REPO)
    await recordAlways(harness, { id: "per_other_args", resources: ["git commit -m x"] })
    const event = await harness.evaluate("shell", ["git commit -m y"])
    expect(event.effect).toBe("allow")
  })

  test("the host’s broad shell patterns are ignored by the mirror", async () => {
    const harness = await createHarness({ ...settingsOf(askConfig()), alwaysScope: "project" }, MAIN_REPO)
    await recordAlways(harness, {
      id: "per_broad_save",
      resources: ["git commit -m x"],
      save: ["[ *", "echo *", "git -C *"],
    })
    type EntryPage = { entries: Array<{ op: string }> }
    const entries = (await harness.approvals().entries({
      scope: "project",
      ownerID: PROJECT,
      offset: 0,
      limit: 20,
    })) as EntryPage
    expect(entries.entries.map((entry) => entry.op)).toEqual(["commit"])
  })

  test("a compound command still asks when one git resource is not covered", async () => {
    const harness = await createHarness({ ...settingsOf(askConfig()), alwaysScope: "project" }, MAIN_REPO)
    await recordAlways(harness, { id: "per_compound" })
    const event = await harness.evaluate("shell", ["git add .", "git commit -m x"])
    expect(event.effect).toBe("ask")
  })

  test("a session always approval belongs to the root session and covers subagents", async () => {
    const harness = await createHarness({ ...settingsOf(askConfig()), alwaysScope: "session" }, MAIN_REPO)
    harness.addSession({
      id: "ses_child",
      parentID: SESSION,
      projectID: PROJECT,
      title: "Child session",
      location: { directory: MAIN_REPO },
    })
    await recordAlways(harness, { id: "per_session" })
    expect(harness.storage.has(ownerKey("session", SESSION))).toBe(true)

    const child = await harness.evaluate("shell", ["git commit -m x"], "allow", "ses_child")
    expect(child.effect).toBe("allow")

    harness.addSession({
      id: "ses_late_child",
      parentID: SESSION,
      projectID: PROJECT,
      location: { directory: MAIN_REPO },
    })
    const late = await harness.evaluate("shell", ["git commit -m x"], "allow", "ses_late_child")
    expect(late.effect).toBe("allow")
  })

  test("project approvals are not used while the scope is session", async () => {
    const settings = { ...settingsOf(askConfig()), alwaysScope: "project" as const }
    const harness = await createHarness(settings, MAIN_REPO)
    await recordAlways(harness, { id: "per_switch" })
    expect(harness.storage.has(ownerKey("project", PROJECT))).toBe(true)

    await harness.set({ ...settings, alwaysScope: "session" })
    const event = await harness.evaluate("shell", ["git commit -m x"])
    expect(event.effect).toBe("ask")
  })

  test("the ignore scope records nothing and keeps asking", async () => {
    const harness = await createHarness({ ...settingsOf(askConfig()), alwaysScope: "none" }, MAIN_REPO)
    const ask = await harness.evaluate("shell", ["git commit -m x"])
    expect(ask.effect).toBe("ask")
    expect(ask.message).toContain("ignores Allow always")

    await recordAlways(harness, { id: "per_none" })
    expect(harness.storage.has(ownerKey("project", PROJECT))).toBe(false)
    const again = await harness.evaluate("shell", ["git commit -m x"])
    expect(again.effect).toBe("ask")
  })

  test("a core ask is never downgraded or marked as a Branch Guard ask", async () => {
    const harness = await createHarness({ ...settingsOf(askConfig()), alwaysScope: "project" }, MAIN_REPO)
    await recordAlways(harness, { id: "per_core" })
    const event = await harness.evaluate("shell", ["git commit -m x"], "ask")
    expect(event.effect).toBe("ask")
    expect(event.message?.startsWith(BRANCH_GUARD_MARKER)).not.toBe(true)
  })

  test("a deny is never overridden by an approval", async () => {
    const harness = await createHarness({ ...settingsOf(askConfig()), alwaysScope: "project" }, MAIN_REPO)
    await recordAlways(harness, {
      id: "per_deny",
      resources: ["git push"],
      save: ["git push *"],
    })
    const event = await harness.evaluate("shell", ["git push"])
    expect(event.effect).toBe("deny")
  })

  test("once and reject replies do not record an approval", async () => {
    const harness = await createHarness({ ...settingsOf(askConfig()), alwaysScope: "project" }, MAIN_REPO)
    const ask = await harness.evaluate("shell", ["git commit -m x"])
    await harness.emit({
      type: "permission.asked",
      data: {
        id: "per_once",
        sessionID: SESSION,
        action: "shell",
        resources: ["git commit -m x"],
        save: ["git commit *"],
        message: ask.message,
      },
    })
    await harness.emit({
      type: "permission.replied",
      data: { sessionID: SESSION, requestID: "per_once", reply: "once" },
    })
    expect(harness.storage.has(ownerKey("project", PROJECT))).toBe(false)
  })

  test("an ask without the Branch Guard marker is ignored", async () => {
    const harness = await createHarness({ ...settingsOf(askConfig()), alwaysScope: "project" }, MAIN_REPO)
    await recordAlways(harness, {
      id: "per_foreign",
      message: "git commit requires approval by config",
    })
    expect(harness.storage.has(ownerKey("project", PROJECT))).toBe(false)
  })

  test("deleting the root session removes its approvals", async () => {
    const harness = await createHarness({ ...settingsOf(askConfig()), alwaysScope: "session" }, MAIN_REPO)
    await recordAlways(harness, { id: "per_delete" })
    expect(harness.storage.has(ownerKey("session", SESSION))).toBe(true)

    await harness.emit({ type: "session.deleted", data: { sessionID: SESSION } })
    expect(harness.storage.has(ownerKey("session", SESSION))).toBe(false)
  })

  test("the approval RPC lists owners, entries and stats, and removes entries", async () => {
    const settings = { ...settingsOf(askConfig()), alwaysScope: "project" as const }
    const harness = await createHarness(settings, MAIN_REPO)
    await recordAlways(harness, { id: "per_list_project" })

    await harness.set({ ...settings, alwaysScope: "session" })
    await recordAlways(harness, { id: "per_list_session" })
    await harness.set(settings)

    type OwnerPage = {
      owners: Array<{
        scope: string
        ownerID: string
        projectID: string
        count: number
        active: boolean
      }>
    }
    type EntryPage = {
      owner?: { scope: string; ownerID: string; count: number }
      entries: Array<{ id: string; op: string; uses: number }>
    }
    type StatsPage = { entries: number; projects: number; sessions: number }
    type RemovedPage = { removed: boolean }
    type PurgedPage = { removed: number }

    const stats = (await harness.approvals().stats()) as StatsPage
    expect(stats).toEqual(expect.objectContaining({ entries: 2, projects: 1, sessions: 1 }))

    const owners = (await harness.approvals().owners({ sort: "lastUsed", offset: 0, limit: 20 })) as OwnerPage
    expect(owners.owners).toHaveLength(2)
    const project = owners.owners.find((owner) => owner.scope === "project")
    expect(project?.count).toBe(1)
    expect(project?.active).toBe(true)
    const session = owners.owners.find((owner) => owner.scope === "session")
    expect(session?.active).toBe(false)

    const entries = (await harness.approvals().entries({
      scope: "project",
      ownerID: PROJECT,
      offset: 0,
      limit: 20,
    })) as EntryPage
    expect(entries.entries).toHaveLength(1)
    expect(entries.entries[0]?.op).toBe("commit")

    const search = (await harness.approvals().search({ query: "commit", offset: 0, limit: 20 })) as {
      entries: Array<{ op: string }>
    }
    expect(search.entries).toHaveLength(2)

    const removed = (await harness.approvals().remove({
      scope: "project",
      ownerID: PROJECT,
      entryID: entries.entries[0]!.id,
    })) as RemovedPage
    expect(removed.removed).toBe(true)
    expect(((await harness.approvals().stats()) as StatsPage).entries).toBe(1)

    const purged = (await harness.approvals().purge({ confirm: true })) as PurgedPage
    expect(purged.removed).toBe(1)
    expect(((await harness.approvals().stats()) as StatsPage).entries).toBe(0)
  })

})
