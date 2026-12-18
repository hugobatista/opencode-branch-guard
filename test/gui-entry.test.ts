import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"

test("GUI entry exposes the window half through module.exports", () => {
  const entry = readFileSync(new URL("../gui/init.tsx", import.meta.url), "utf8")
  expect(entry).toMatch(/\bmodule\.exports\s*=/)
  expect(entry).not.toMatch(/^\s*export\s+(?:default|const|let|var|function|class|async|\{|\*)/m)
})
