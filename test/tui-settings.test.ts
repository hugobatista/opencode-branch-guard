import { describe, expect, test } from "bun:test"
import type { Context } from "@opencode/plugin/tui/context"
import { sanitizeSettings, type PluginSettings } from "../src/settings"
import { openBranchGuardSettings, type SettingsDialogState } from "../src/tui-settings"
import { PLUGIN_VERSION } from "../src/version"
import type { DebugInfo } from "../src/debug-client"

type Responses = {
  selects: Array<string | number | undefined>
  prompts: Array<string | undefined>
  confirms: Array<boolean | undefined>
}

function harness(settings?: unknown) {
  let current = sanitizeSettings(settings)
  const saves: PluginSettings[] = []
  const alerts: unknown[] = []
  const menus: unknown[][] = []
  const responses: Responses = { selects: [], prompts: [], confirms: [] }
  let resets = 0
  let cleared = 0
  const debugInfo: DebugInfo = { path: "/tmp/branch-guard/debug.log", bytes: 2048 }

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

  return { ctx, state, responses, saves, alerts, menus, resets: () => resets, cleared: () => cleared, current: () => current }
}

describe("branch-guard TUI settings", () => {
  test("edits the default allow list", async () => {
    const h = harness()
    h.responses.selects.push("default", "allow", "done", "done")
    h.responses.prompts.push("commit, push")
    await openBranchGuardSettings(h.ctx, h.state)
    expect(h.current().default.allow).toEqual(["commit", "push"])
    expect(h.saves).toHaveLength(1)
  })

  test("rejects an unknown operation", async () => {
    const h = harness()
    h.responses.selects.push("default", "allow", "done", "done")
    h.responses.prompts.push("commit, nope")
    await openBranchGuardSettings(h.ctx, h.state)
    expect(h.alerts).toHaveLength(1)
    expect(h.saves).toHaveLength(0)
    expect(h.current().default.allow).toEqual([])
  })

  test("adds a branch rule", async () => {
    const h = harness()
    h.responses.selects.push("branches", "add", "done", "done")
    h.responses.prompts.push("main", "", "", "push")
    await openBranchGuardSettings(h.ctx, h.state)
    expect(h.current().branches).toEqual([{ match: "main", allow: [], ask: [], deny: ["push"] }])
    expect(h.saves).toHaveLength(1)
  })

  test("rejects a duplicate branch rule", async () => {
    const h = harness({ branches: [{ match: "main", allow: [] }] })
    h.responses.selects.push("branches", "add", "done", "done")
    h.responses.prompts.push("main")
    await openBranchGuardSettings(h.ctx, h.state)
    expect(h.alerts).toHaveLength(1)
    expect(h.saves).toHaveLength(0)
    expect(h.current().branches).toHaveLength(1)
  })

  test("removes a branch rule after confirmation", async () => {
    const h = harness({ branches: [{ match: "main", allow: ["commit"] }] })
    h.responses.selects.push("branches", 0, "remove", "done", "done")
    h.responses.confirms.push(true)
    await openBranchGuardSettings(h.ctx, h.state)
    expect(h.current().branches).toEqual([])
    expect(h.saves).toHaveLength(1)
  })

  test("cancelling the removal keeps the rule", async () => {
    const h = harness({ branches: [{ match: "main", allow: ["commit"] }] })
    h.responses.selects.push("branches", 0, "remove", "done", "done")
    h.responses.confirms.push(false)
    await openBranchGuardSettings(h.ctx, h.state)
    expect(h.current().branches).toHaveLength(1)
  })

  test("edits a rule name and rejects a duplicate", async () => {
    const h = harness({
      branches: [
        { match: "main", allow: ["commit"] },
        { match: "release", allow: ["push"] },
      ],
    })
    h.responses.selects.push("branches", 1, "name", "done", "done")
    h.responses.prompts.push("main")
    await openBranchGuardSettings(h.ctx, h.state)
    expect(h.alerts).toHaveLength(1)
    expect(h.current().branches[1]?.match).toBe("release")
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
})
