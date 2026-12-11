import { afterAll, describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import plugin from "../src/index"
import {
  OPS,
  type BranchPolicy,
  type BranchRulePolicy,
  type Config,
  type Effect,
  type GitOp,
} from "../src/core"
import { MIGRATION_KEY, MIGRATION_MARKER, SETTINGS_KEY, sanitizeSettings, type PluginSettings } from "../src/settings"

type Evaluation = {
  action: string
  sessionID: string
  resources: string[]
  effect: "allow" | "ask" | "deny"
  message?: string
}

type RpcHandlers = {
  get: () => Promise<{ settings: PluginSettings }>
  set: (input: { settings: PluginSettings }) => Promise<{ settings: PluginSettings }>
  reset: () => Promise<{ settings: PluginSettings }>
}

const SESSION = "ses_test"

function makeRepo(branch: string): string {
  const directory = mkdtempSync(join(tmpdir(), "branch-guard-test-"))
  execFileSync("git", ["init", "-b", branch, directory])
  return directory
}

const MAIN_REPO = makeRepo("main")
const FEATURE_REPO = makeRepo("feature/x")

afterAll(() => {
  rmSync(MAIN_REPO, { recursive: true, force: true })
  rmSync(FEATURE_REPO, { recursive: true, force: true })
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
  const fallback = { location: { directory } }
  const stored = storage ?? new Map<string, unknown>()
  if (settings !== undefined) stored.set(SETTINGS_KEY, settings)
  const events: Array<{ name: string; data: unknown }> = []
  const registrations = new Map<string, unknown>()
  const settingsHandlers = (): RpcHandlers => registrations.get("branch-guard.settings") as RpcHandlers
  let storageReads = 0
  let sessionReads = 0
  let storageFailures = 0
  let sessionFailures = 0

  const ctx = {
    options,
    location: { directory },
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
    },
    session: {
      get: async () => {
        sessionReads += 1
        if (sessionFailures > 0) {
          sessionFailures -= 1
          throw new Error("session unavailable")
        }
        return fallback
      },
    },
    permission: {
      hook: async (name: string, callback: (event: Evaluation) => Promise<void> | void) => {
        if (name === "evaluate") evaluations.push(callback)
        return { dispose: async () => {} }
      },
    },
    rpc: {
      register: async (definition: { id: string }, value: RpcHandlers) => {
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
    ): Promise<Evaluation> {
      const event: Evaluation = { action, sessionID: SESSION, resources, effect: initial }
      for (const callback of evaluations) await callback(event)
      return event
    },
    get: () => settingsHandlers().get(),
    set: (settings: PluginSettings) => settingsHandlers().set({ settings }),
    reset: () => settingsHandlers().reset(),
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
})
