import { describe, expect, test } from "bun:test"
import {
  DEFAULT_SETTINGS,
  MIGRATION_MARKER,
  formatOps,
  fromLegacyOptions,
  hasRules,
  parseOps,
  sanitizeSettings,
  settingsFromEnvelope,
  toConfig,
} from "../src/settings"

describe("parseOps", () => {
  test("parses, trims and deduplicates operations", () => {
    expect(parseOps(" commit, push ,commit ")).toEqual({ ops: ["commit", "push"], invalid: [] })
  })

  test("reports unknown operations and keeps the valid ones", () => {
    expect(parseOps("commit, nope, push")).toEqual({ ops: ["commit", "push"], invalid: ["nope"] })
  })

  test("empty text is an empty list", () => {
    expect(parseOps("  ")).toEqual({ ops: [], invalid: [] })
  })

  test("lowercases operations", () => {
    expect(parseOps("COMMIT")).toEqual({ ops: ["commit"], invalid: [] })
  })
})

test("formatOps joins with commas", () => {
  expect(formatOps(["commit", "push"])).toBe("commit, push")
  expect(formatOps([])).toBe("")
})

describe("sanitizeSettings", () => {
  test("the default is fail-closed", () => {
    expect(DEFAULT_SETTINGS).toEqual({
      enabled: true,
      default: { allow: [], ask: [], deny: [] },
      branches: [],
      repos: [],
      debug: false,
    })
  })

  test("drops unknown operations and duplicates", () => {
    const settings = sanitizeSettings({
      default: { allow: ["commit", "nope", "commit"], ask: ["push"], deny: ["reset", "bogus"] },
    })
    expect(settings.default).toEqual({ allow: ["commit"], ask: ["push"], deny: ["reset"] })
  })

  test("drops rules without a name and keeps the last duplicate", () => {
    const settings = sanitizeSettings({
      branches: [
        { match: "", allow: ["commit"] },
        { match: "main", allow: ["commit"] },
        { match: "main", ask: ["push"] },
      ],
    })
    expect(settings.branches).toEqual([{ match: "main", allow: [], ask: ["push"], deny: [] }])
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
})

test("settingsFromEnvelope reads the envelope", () => {
  expect(settingsFromEnvelope({ settings: { default: { allow: ["commit"] } } })).toEqual({
    enabled: true,
    default: { allow: ["commit"], ask: [], deny: [] },
    branches: [],
    repos: [],
    debug: false,
  })
  expect(settingsFromEnvelope(undefined)).toEqual(DEFAULT_SETTINGS)
})

test("toConfig maps rules to the core shape", () => {
  const settings = sanitizeSettings({
    default: { allow: ["commit"] },
    branches: [{ match: "main", allow: [], ask: ["push"] }],
    repos: [{ match: "/repo", deny: ["reset"] }],
  })
  expect(toConfig(settings)).toEqual({
    default: { allow: ["commit"], ask: [], deny: [] },
    branches: { main: { allow: [], ask: ["push"], deny: [] } },
    repos: { "/repo": { allow: [], ask: [], deny: ["reset"] } },
  })
})

test("hasRules detects exceptions", () => {
  expect(hasRules(DEFAULT_SETTINGS)).toBe(false)
  expect(hasRules(sanitizeSettings({ branches: [{ match: "main" }] }))).toBe(true)
})

describe("fromLegacyOptions", () => {
  test("converts the options records into rules", () => {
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
        { match: "main", allow: [], ask: ["push"], deny: [] },
        { match: "release", allow: [], ask: [], deny: ["reset"] },
      ],
      repos: [{ match: "/repo", allow: ["push"], ask: [], deny: [] }],
      debug: false,
    })
  })

  test("accepts the settings shape too", () => {
    const settings = {
      enabled: true,
      default: { allow: ["commit"], ask: [], deny: [] },
      branches: [{ match: "main", allow: [], ask: ["push"], deny: [] }],
      repos: [],
      debug: false,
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
