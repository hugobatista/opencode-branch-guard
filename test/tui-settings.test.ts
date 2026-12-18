import { describe, expect, test } from "bun:test"
import type { Context } from "@opencode/plugin/tui/context"
import { allOverrides, sanitizeSettings, type PluginSettings } from "../gui/lib/settings"
import { openBranchGuardSettings, type SettingsDialogState } from "../tui/tui-settings"
import { PLUGIN_VERSION } from "../tui/version"
import type { DebugInfo } from "../tui/debug-client"
import type { ApprovalEntryView, ApprovalOwnerSummary, ApprovalStats } from "../gui/lib/approvals"
import type { ApprovalsClient } from "../tui/approvals-client"

type Responses = {
  selects: Array<string | number | undefined>
  prompts: Array<string | undefined>
  confirms: Array<boolean | undefined>
}

function harness(
  settings?: unknown,
  approvalsInput?: {
    stats?: ApprovalStats
    owners?: ApprovalOwnerSummary[]
    entries?: ApprovalEntryView[]
  },
) {
  let current = sanitizeSettings(settings)
  const saves: PluginSettings[] = []
  const alerts: unknown[] = []
  const menus: unknown[][] = []
  const responses: Responses = { selects: [], prompts: [], confirms: [] }
  let resets = 0
  let cleared = 0
  let stats: ApprovalStats = approvalsInput?.stats ?? { entries: 0, projects: 0, projectOwners: 0, sessions: 0 }
  const owners = approvalsInput?.owners ?? []
  const entries = approvalsInput?.entries ?? []
  const removed: string[] = []
  const purged: number[] = []
  const debugInfo: DebugInfo = { path: "/tmp/branch-guard/debug.log", bytes: 2048 }

  const approvals: ApprovalsClient = {
    stats: async () => stats,
    owners: async () => ({ owners }),
    entries: async () => ({ entries }),
    search: async () => ({ entries }),
    remove: async (input) => {
      removed.push(input.entryID)
      return true
    },
    removeOwner: async () => true,
    removeProject: async () => 1,
    purge: async () => {
      purged.push(stats.entries)
      return owners.length
    },
    subscribe: () => () => {},
  }

  const state: SettingsDialogState = {
    settings: () => current,
    save: async (next) => {
      current = sanitizeSettings(next)
      saves.push(current)
    },
    reset: async () => {
      current = sanitizeSettings(undefined)
      resets += 1
    },
    debugInfo: () => debugInfo,
    clearDebug: async () => {
      cleared += 1
    },
    approvals,
    approvalsStats: () => stats,
    refreshApprovals: async () => {
      stats = await approvals.stats()
    },
  }

  const ctx = {
    ui: {
      dialog: {
        select: async (options: { options: unknown[] }) => {
          menus.push(options.options)
          return responses.selects.shift() as never
        },
        prompt: async () => responses.prompts.shift(),
        confirm: async () => responses.confirms.shift(),
        alert: async (options: unknown) => {
          alerts.push(options)
        },
      },
      toast: {
        show: () => {},
      },
    },
  } as unknown as Context

  return { ctx, state, responses, saves, alerts, menus, removed, purged, resets: () => resets, cleared: () => cleared, current: () => current }
}

describe("branch-guard TUI settings", () => {
  test("sets an operation in the default policy", async () => {
    const h = harness()
    h.responses.selects.push("default", "commit", "allow", "done", "done")
    await openBranchGuardSettings(h.ctx, h.state)
    expect(h.current().default.allow).toEqual(["commit"])
    expect(h.saves).toHaveLength(1)
  })

  test("moves a default operation to a hard deny", async () => {
    const h = harness({ default: { allow: ["commit"] } })
    h.responses.selects.push("default", "commit", "never", "done", "done")
    await openBranchGuardSettings(h.ctx, h.state)
    expect(h.current().default.allow).toEqual([])
    expect(h.current().default.deny).toEqual(["commit"])
  })

  test("adds a branch rule with several branches and one override", async () => {
    const h = harness()
    h.responses.selects.push(
      "branches",
      "add",
      "operations",
      "push",
      "deny",
      "done",
      "done",
      "done",
      "done",
    )
    h.responses.prompts.push("main", "master", "")
    await openBranchGuardSettings(h.ctx, h.state)
    expect(h.current().branches).toEqual([
      { matches: ["main", "master"], overrides: { push: "deny" } },
    ])
    expect(h.saves).toHaveLength(2)
  })

  test("adds a repository rule with one path", async () => {
    const h = harness()
    h.responses.selects.push(
      "repos",
      "add",
      "operations",
      "push",
      "deny",
      "done",
      "done",
      "done",
      "done",
    )
    h.responses.prompts.push("/repo")
    await openBranchGuardSettings(h.ctx, h.state)
    expect(h.current().repos).toEqual([{ matches: ["/repo"], overrides: { push: "deny" } }])
    expect(h.saves).toHaveLength(2)
  })

  test("rejects a relative repository path", async () => {
    const h = harness()
    h.responses.selects.push("repos", "add", "done", "done")
    h.responses.prompts.push("relative/path")
    await openBranchGuardSettings(h.ctx, h.state)
    expect(h.alerts).toHaveLength(1)
    expect(h.saves).toHaveLength(0)
    expect(h.current().repos).toHaveLength(0)
  })

  test("allows overlapping branch names across rules", async () => {
    const h = harness({ branches: [{ matches: ["main"], overrides: {} }] })
    h.responses.selects.push("branches", "add", "done", "done", "done")
    h.responses.prompts.push("main", "")
    await openBranchGuardSettings(h.ctx, h.state)
    expect(h.alerts).toHaveLength(0)
    expect(h.current().branches).toHaveLength(2)
    expect(h.saves).toHaveLength(1)
  })

  test("denies every operation in a rule after confirmation", async () => {
    const h = harness({ branches: [{ matches: ["main"], overrides: { commit: "ask" } }] })
    h.responses.selects.push("branches", 0, "denyAll", "done", "done", "done")
    h.responses.confirms.push(true)
    await openBranchGuardSettings(h.ctx, h.state)
    expect(h.current().branches[0]?.overrides).toEqual(allOverrides("deny"))
    expect(h.saves).toHaveLength(1)
  })

  test("clears every override in a rule", async () => {
    const h = harness({ branches: [{ matches: ["main"], overrides: { commit: "ask" } }] })
    h.responses.selects.push("branches", 0, "inheritAll", "done", "done", "done")
    await openBranchGuardSettings(h.ctx, h.state)
    expect(h.current().branches[0]?.overrides).toEqual({})
    expect(h.saves).toHaveLength(1)
  })

  test("removes a branch rule after confirmation", async () => {
    const h = harness({ branches: [{ matches: ["main"], overrides: { commit: "allow" } }] })
    h.responses.selects.push("branches", 0, "remove", "done", "done")
    h.responses.confirms.push(true)
    await openBranchGuardSettings(h.ctx, h.state)
    expect(h.current().branches).toEqual([])
    expect(h.saves).toHaveLength(1)
  })

  test("cancelling the removal keeps the rule", async () => {
    const h = harness({ branches: [{ matches: ["main"], overrides: { commit: "allow" } }] })
    h.responses.selects.push("branches", 0, "remove", "done", "done")
    h.responses.confirms.push(false)
    await openBranchGuardSettings(h.ctx, h.state)
    expect(h.current().branches).toHaveLength(1)
  })

  test("adds and removes branch names", async () => {
    const h = harness({ branches: [{ matches: ["main"], overrides: {} }] })
    h.responses.selects.push("branches", 0, "names", "add", 1, "done", "done", "done", "done")
    h.responses.prompts.push("master")
    h.responses.confirms.push(true)
    await openBranchGuardSettings(h.ctx, h.state)
    expect(h.current().branches[0]?.matches).toEqual(["main"])
    expect(h.saves).toHaveLength(2)
  })

  test("rejects a duplicate branch inside one rule", async () => {
    const h = harness({ branches: [{ matches: ["main"], overrides: {} }] })
    h.responses.selects.push("branches", 0, "names", "add", "done", "done", "done", "done")
    h.responses.prompts.push("main")
    await openBranchGuardSettings(h.ctx, h.state)
    expect(h.alerts).toHaveLength(1)
    expect(h.saves).toHaveLength(0)
  })

  test("moves a branch rule down", async () => {
    const h = harness({
      branches: [
        { matches: ["main"], overrides: {} },
        { matches: ["release"], overrides: { push: "ask" } },
      ],
    })
    h.responses.selects.push("branches", 0, "moveDown", "done", "done", "done")
    await openBranchGuardSettings(h.ctx, h.state)
    expect(h.current().branches.map((rule) => rule.matches[0])).toEqual(["release", "main"])
    expect(h.saves).toHaveLength(1)
  })

  test("edits a branch operation against the inherited default", async () => {
    const h = harness({
      default: { allow: ["commit"] },
      branches: [{ matches: ["main"], overrides: {} }],
    })
    h.responses.selects.push(
      "branches",
      0,
      "operations",
      "commit",
      "ask",
      "done",
      "done",
      "done",
      "done",
    )
    await openBranchGuardSettings(h.ctx, h.state)
    expect(h.current().branches[0]?.overrides).toEqual({ commit: "ask" })
  })

  test("resets after confirmation and stores no policy", async () => {
    const h = harness({ default: { allow: ["commit"] } })
    h.responses.selects.push("reset", "done")
    h.responses.confirms.push(true)
    await openBranchGuardSettings(h.ctx, h.state)
    expect(h.resets()).toBe(1)
    expect(h.current()).toEqual(sanitizeSettings(undefined))
  })

  test("shows the installed version", async () => {
    const h = harness()
    h.responses.selects.push("done")
    await openBranchGuardSettings(h.ctx, h.state)
    const menu = h.menus[0] as Array<{ title?: string; description?: string; disabled?: boolean }>
    const version = menu.find((option) => option.title === "Version")
    expect(version?.description).toBe(`v${PLUGIN_VERSION}`)
    expect(version?.disabled).toBe(true)
  })

  test("shows only Enabled and About when disabled", async () => {
    const h = harness({ enabled: false })
    h.responses.selects.push("done")
    await openBranchGuardSettings(h.ctx, h.state)
    const menu = h.menus[0] as Array<{ title?: string; disabled?: boolean }>
    expect(menu.map((option) => option.title)).toEqual(["Enabled", "Version", "Done"])
    expect(menu.find((option) => option.title === "Version")?.disabled).toBe(true)
  })

  test("toggles the master switch", async () => {
    const h = harness()
    h.responses.selects.push("enabled", "done")
    await openBranchGuardSettings(h.ctx, h.state)
    expect(h.current().enabled).toBe(false)
    expect(h.saves).toHaveLength(1)
  })

  test("shows the debug entries", async () => {
    const h = harness()
    h.responses.selects.push("done")
    await openBranchGuardSettings(h.ctx, h.state)
    const menu = h.menus[0] as Array<{ title?: string; description?: string; disabled?: boolean }>
    expect(menu.find((option) => option.title === "Debug logging")?.description).toBe("off")
    expect(menu.find((option) => option.title === "Log file")?.description).toBe("/tmp/branch-guard/debug.log · 2.0 KB")
    expect(menu.find((option) => option.title === "Clear debug log")).toBeDefined()
  })

  test("toggles debug logging", async () => {
    const h = harness()
    h.responses.selects.push("debug", "done")
    await openBranchGuardSettings(h.ctx, h.state)
    expect(h.current().debug).toBe(true)
    expect(h.saves).toHaveLength(1)
  })

  test("clears the debug log", async () => {
    const h = harness()
    h.responses.selects.push("debugClear", "done")
    await openBranchGuardSettings(h.ctx, h.state)
    expect(h.cleared()).toBe(1)
  })

  test("changes the always scope", async () => {
    const h = harness()
    h.responses.selects.push("alwaysScope", "session", "done")
    await openBranchGuardSettings(h.ctx, h.state)
    expect(h.current().alwaysScope).toBe("session")
    expect(h.saves).toHaveLength(1)
  })

  test("shows the stored approvals summary", async () => {
    const h = harness(undefined, { stats: { entries: 3, projects: 1, projectOwners: 1, sessions: 1 } })
    h.responses.selects.push("done")
    await openBranchGuardSettings(h.ctx, h.state)
    const menu = h.menus[0] as Array<{ title?: string; description?: string }>
    expect(menu.find((option) => option.title === "Stored approvals")?.description).toBe("3 (1 project, 1 session)")
  })

  test("browses project approvals and backs out", async () => {
    const owner: ApprovalOwnerSummary = {
      scope: "project",
      ownerID: "project_test",
      projectID: "project_test",
      directory: "/home/hugob/code/projects/branch-guard",
      count: 1,
      createdAt: 1000,
      lastUsedAt: 2000,
      active: true,
    }
    const entry: ApprovalEntryView = {
      id: "entry_1",
      op: "commit",
      createdAt: 1000,
      lastUsedAt: 2000,
      uses: 1,
      scope: "project",
      ownerID: "project_test",
      projectID: "project_test",
      directory: owner.directory,
      active: true,
    }
    const h = harness(undefined, {
      stats: { entries: 1, projects: 1, projectOwners: 1, sessions: 0 },
      owners: [owner],
      entries: [entry],
    })
    h.responses.selects.push("approvals", "projects", 0, "done", "done", "done", "done")
    await openBranchGuardSettings(h.ctx, h.state)
    const titles = h.menus.flat().map((option) => (option as { title?: string }).title)
    expect(titles).toContain("branch-guard")
    expect(h.alerts).toHaveLength(0)
  })

  test("purges every stored approval after confirmation", async () => {
    const h = harness(undefined, { stats: { entries: 2, projects: 1, projectOwners: 1, sessions: 0 } })
    h.responses.selects.push("approvals", "purge", "done", "done")
    h.responses.confirms.push(true)
    await openBranchGuardSettings(h.ctx, h.state)
    expect(h.purged).toEqual([2])
  })


  test("groups sessions by project in the sessions view", async () => {
    const owner: ApprovalOwnerSummary = {
      scope: "session",
      ownerID: "ses_1",
      projectID: "project_1",
      directory: "/home/hugob/code/projects/branch-guard",
      sessionID: "ses_1",
      sessionTitle: "Fix prompts",
      count: 1,
      createdAt: 1000,
      lastUsedAt: 2000,
      active: true,
    }
    const entry: ApprovalEntryView = {
      id: "entry_1",
      op: "commit",
      createdAt: 1000,
      lastUsedAt: 2000,
      uses: 1,
      scope: "session",
      ownerID: "ses_1",
      projectID: "project_1",
      directory: owner.directory,
      sessionID: "ses_1",
      sessionTitle: "Fix prompts",
      active: true,
    }
    const h = harness(undefined, {
      stats: { entries: 1, projects: 1, projectOwners: 0, sessions: 1 },
      owners: [owner],
      entries: [entry],
    })
    h.responses.selects.push("approvals", "sessions", 0, "done", "done", "done", "done")
    await openBranchGuardSettings(h.ctx, h.state)
    const menu = h.menus.find((options) =>
      options.some((option) => (option as { category?: string }).category === "branch-guard"),
    ) as Array<{ value?: unknown; category?: string }> | undefined
    expect(menu?.find((option) => option.value === 0)?.category).toBe("branch-guard")
  })

})
