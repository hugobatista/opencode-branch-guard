import { expect, test } from "bun:test"
import { join } from "node:path"
import { formatBytes } from "../gui/lib/format"
import { debugPath } from "../server/debug"

test("the debug path follows the per-OS state directory", () => {
  expect(debugPath({ XDG_STATE_HOME: "/state" }, "linux")).toBe(join("/state", "opencode", "branch-guard", "debug.log"))
  expect(debugPath({ HOME: "/home/test" }, "darwin")).toBe(
    join("/home/test", "Library", "Application Support", "opencode", "branch-guard", "debug.log"),
  )
  expect(debugPath({ LOCALAPPDATA: "C:\\Data" }, "win32")).toBe(
    join("C:\\Data", "opencode", "branch-guard", "debug.log"),
  )
})

test("formats the debug log size", () => {
  expect(formatBytes(0)).toBe("0 B")
  expect(formatBytes(512)).toBe("512 B")
  expect(formatBytes(2048)).toBe("2.0 KB")
  expect(formatBytes(2 * 1024 * 1024)).toBe("2.0 MB")
})
