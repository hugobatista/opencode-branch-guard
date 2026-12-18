import { describe, expect, test } from "bun:test"
import { OPS } from "../gui/lib/core"
import {
  DEFAULT_SETTINGS,
  MIGRATION_MARKER,
  OP_GROUPS,
  allOverrides,
  formatOps,
  fromLegacyOptions,
  policySummary,
  ruleOverrideCount,
  ruleSummary,
  sanitizeSettings,
  setDefaultSetting,
  settingsFromEnvelope,
  toConfig,
  type PluginSettings,
  type Rule,
} from "../gui/lib/settings"

function fullOverrides(policy: { allow?: string[]; ask?: string[]; deny?: string[] }): Record<string, string> {
  const overrides: Record<string, string> = {}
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

test("formatOps joins with commas", () => {
  expect(formatOps(["commit", "push"])).toBe("commit, push")
  expect(formatOps([])).toBe("")
})

test("the operation groups cover every operation exactly once", () => {
  const grouped = OP_GROUPS.flatMap((group) => group.ops)
  expect(new Set(grouped).size).toBe(grouped.length)
  expect([...grouped].sort()).toEqual([...OPS].sort())
})

describe("sanitizeSettings", () => {
  test("the default is fail-closed", () => {
    expect(DEFAULT_SETTINGS).toEqual({
      enabled: true,
      default: { allow: [], ask: [], deny: [] },
      branches: [],
      repos: [],
      debug: false,
      alwaysScope: "project",
    })
  })

  test("drops unknown default operations and duplicates", () => {
    const settings = sanitizeSettings({
      default: { allow: ["commit", "nope", "commit"], ask: ["push"], deny: ["reset", "bogus"] },
    })
    expect(settings.default).toEqual({ allow: ["commit"], ask: ["push"], deny: ["reset"] })
  })

  test("keeps sparse overrides and drops unknown operations or effects", () => {
    const settings = sanitizeSettings({
      branches: [
        {
          matches: ["main"],
          overrides: { commit: "ask", push: "bogus", nope: "allow" },
        },
      ],
    })
    expect(settings.branches).toEqual([{ matches: ["main"], overrides: { commit: "ask" } }])
  })

  test("an empty overrides map means inherit everything", () => {
    const settings = sanitizeSettings({ branches: [{ matches: ["main"], overrides: {} }] })
    expect(settings.branches).toEqual([{ matches: ["main"], overrides: {} }])
  })

  test("expands a legacy rule into full overrides", () => {
    const settings = sanitizeSettings({ branches: [{ match: "main", ask: ["push"] }] })
    expect(settings.branches).toEqual([
      { matches: ["main"], overrides: fullOverrides({ ask: ["push"] }) },
    ])
  })

  test("a legacy match string becomes a matches list", () => {
    const settings = sanitizeSettings({ branches: [{ match: "main", overrides: {} }] })
    expect(settings.branches).toEqual([{ matches: ["main"], overrides: {} }])
  })

  test("deduplicates names inside a rule and preserves overlaps between rules", () => {
    const settings = sanitizeSettings({
      branches: [
        { matches: ["main", "main", "master"], overrides: { commit: "allow" } },
        { matches: ["main"], overrides: { push: "ask" } },
      ],
    })
    expect(settings.branches).toEqual([
      { matches: ["main", "master"], overrides: { commit: "allow" } },
      { matches: ["main"], overrides: { push: "ask" } },
    ])
  })

  test("repository rules keep one path and later duplicates win", () => {
    const settings = sanitizeSettings({
      repos: [
        { matches: ["/repo", "/other"], overrides: { commit: "allow" } },
        { matches: ["/repo"], overrides: { push: "ask" } },
      ],
    })
    expect(settings.repos).toEqual([{ matches: ["/repo"], overrides: { push: "ask" } }])
  })

  test("drops rules without a name", () => {
    const settings = sanitizeSettings({
      branches: [
        { matches: [], overrides: { commit: "allow" } },
        { match: "", overrides: { push: "ask" } },
      ],
    })
    expect(settings.branches).toEqual([])
  })

  test("normalizes missing fields to empty lists", () => {
    expect(sanitizeSettings({})).toEqual(DEFAULT_SETTINGS)
    expect(sanitizeSettings(null)).toEqual(DEFAULT_SETTINGS)
  })

  test("accepts the debug boolean and ignores other values", () => {
    expect(sanitizeSettings({ debug: true }).debug).toBe(true)
    expect(sanitizeSettings({ debug: "yes" }).debug).toBe(false)
    expect(sanitizeSettings({ enabled: false }).enabled).toBe(false)
    expect(sanitizeSettings({ enabled: "no" }).enabled).toBe(true)
  })

  test("accepts the three always scopes and defaults to project", () => {
    expect(sanitizeSettings({ alwaysScope: "none" }).alwaysScope).toBe("none")
    expect(sanitizeSettings({ alwaysScope: "session" }).alwaysScope).toBe("session")
    expect(sanitizeSettings({ alwaysScope: "project" }).alwaysScope).toBe("project")
    expect(sanitizeSettings({ alwaysScope: "sometimes" }).alwaysScope).toBe("project")
    expect(sanitizeSettings({}).alwaysScope).toBe("project")
  })
})

test("setDefaultSetting moves an operation between lists", () => {
  const policy = { allow: ["commit", "push"], ask: ["tag"], deny: ["reset"] }
  expect(setDefaultSetting(policy, "commit", "ask")).toEqual({
    allow: ["push"],
    ask: ["tag", "commit"],
    deny: ["reset"],
  })
  expect(setDefaultSetting(policy, "tag", "never")).toEqual({
    allow: ["commit", "push"],
    ask: [],
    deny: ["reset", "tag"],
  })
  expect(setDefaultSetting(policy, "reset", "unset")).toEqual({
    allow: ["commit", "push"],
    ask: ["tag"],
    deny: [],
  })
})

test("policySummary counts each list", () => {
  expect(policySummary({ allow: ["commit", "push"], ask: [], deny: ["reset"] })).toBe(
    "2 allowed · 1 never",
  )
  expect(policySummary({ allow: [], ask: [], deny: [] })).toBe("fail-closed")
})

test("ruleSummary describes the explicit exceptions", () => {
  const rule: Rule = {
    matches: ["main"],
    overrides: { reset: "allow", commit: "ask", push: "deny" },
  }
  expect(ruleOverrideCount(rule)).toBe(3)
  expect(ruleSummary(rule)).toBe("allow reset · ask commit · deny push")
  expect(ruleSummary({ matches: ["main"], overrides: {} })).toBe("inherits everything")
  expect(ruleSummary({ matches: ["main"], overrides: allOverrides("deny") })).toBe(
    "all operations (17 deny)",
  )
  expect(
    ruleSummary({
      matches: ["main"],
      overrides: { add: "allow", restore: "allow", clean: "allow", stash: "allow" },
    }),
  ).toBe("allow add, clean, restore +1")
})

test("settingsFromEnvelope reads the envelope", () => {
  expect(settingsFromEnvelope({ settings: { default: { allow: ["commit"] } } })).toEqual({
    enabled: true,
    default: { allow: ["commit"], ask: [], deny: [] },
    branches: [],
    repos: [],
    debug: false,
    alwaysScope: "project",
  })
  expect(settingsFromEnvelope(undefined)).toEqual(DEFAULT_SETTINGS)
})

test("toConfig maps rules to the core shape and keeps branch order", () => {
  const settings = sanitizeSettings({
    default: { allow: ["commit"] },
    branches: [
      { matches: ["main", "master"], overrides: { push: "ask" } },
      { matches: ["main"], overrides: { commit: "allow" } },
    ],
    repos: [{ matches: ["/repo"], overrides: { reset: "deny" } }],
  })
  expect(toConfig(settings)).toEqual({
    default: { allow: ["commit"], ask: [], deny: [] },
    branches: [
      { matches: ["main", "master"], overrides: { push: "ask" } },
      { matches: ["main"], overrides: { commit: "allow" } },
    ],
    repos: { "/repo": { overrides: { reset: "deny" } } },
  })
})

describe("fromLegacyOptions", () => {
  test("converts the options records into full overrides", () => {
    expect(
      fromLegacyOptions({
        default: { allow: ["commit", "fetch"] },
        branches: {
          main: { allow: [], ask: ["push"] },
          release: { deny: ["reset", "bogus"] },
        },
        repos: { "/repo": { allow: ["push"] } },
      }),
    ).toEqual({
      enabled: true,
      default: { allow: ["commit"], ask: [], deny: [] },
      branches: [
        { matches: ["main"], overrides: fullOverrides({ ask: ["push"] }) },
        { matches: ["release"], overrides: fullOverrides({ deny: ["reset"] }) },
      ],
      repos: [{ matches: ["/repo"], overrides: fullOverrides({ allow: ["push"] }) }],
      debug: false,
      alwaysScope: "project",
    })
  })

  test("accepts the settings shape too", () => {
    const settings: PluginSettings = {
      enabled: true,
      default: { allow: ["commit"], ask: [], deny: [] },
      branches: [{ matches: ["main"], overrides: { push: "ask" } }],
      repos: [],
      debug: false,
      alwaysScope: "project",
    }
    expect(fromLegacyOptions(settings)).toEqual(settings)
  })

  test("returns undefined without legacy keys", () => {
    expect(fromLegacyOptions({})).toBeUndefined()
    expect(fromLegacyOptions({ debug: true })).toBeUndefined()
    expect(fromLegacyOptions(undefined)).toBeUndefined()
  })

  test("the marker is versioned", () => {
    expect(MIGRATION_MARKER).toEqual({ version: 1, from: "options" })
  })
})
