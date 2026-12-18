import { expect, test } from "bun:test"
import { approvalCounts, formatWhen } from "../gui/lib/approval-format"

test("formats approval timestamps without Intl", () => {
  expect(formatWhen(undefined)).toBe("never")
  expect(formatWhen(new Date(2026, 11, 4, 9, 5).getTime())).toBe("04 Dec 2026, 09:05")
  expect(formatWhen(Number.NaN)).toBe("unknown")
})

test("formats approval counts", () => {
  expect(approvalCounts(undefined)).toBe("Loading…")
  expect(approvalCounts({ entries: 2, projects: 1, projectOwners: 1, sessions: 0 })).toBe(
    "2 operations across 1 project · 0 sessions",
  )
})
