import { expect, test } from "bun:test"
import { approvalsContract, debugContract, settingsContract } from "../gui/lib/contracts"
import { rpcOutput, settingsEnvelope, versionEnvelope } from "../gui/lib/wire"

test("pure RPC contracts keep their stable ids and version method", () => {
  expect(settingsContract.id).toBe("branch-guard.settings")
  expect(Object.keys(settingsContract.methods)).toEqual(["get", "set", "reset", "version"])
  expect(debugContract.id).toBe("branch-guard.debug")
  expect(approvalsContract.id).toBe("branch-guard.approvals")
  expect(settingsContract.methods.version.output.required).toContain("version")
})

test("rpcOutput unwraps both host response envelopes", () => {
  expect(rpcOutput({ output: { settings: { enabled: true } } })).toEqual({ settings: { enabled: true } })
  expect(rpcOutput({ data: { output: { version: "1.2.3" } } })).toEqual({ version: "1.2.3" })
  expect(rpcOutput({ settings: { enabled: true } })).toEqual({ settings: { enabled: true } })
})

test("settingsEnvelope accepts direct and nested event payloads", () => {
  const settings = { enabled: false, debug: true }
  expect(settingsEnvelope({ settings })).toEqual(settings)
  expect(settingsEnvelope({ data: { settings } })).toEqual(settings)
  expect(settingsEnvelope({ data: { output: { settings } } })).toEqual(settings)
})

test("versionEnvelope accepts direct and nested version answers", () => {
  expect(versionEnvelope({ version: "0.4.0" })).toBe("0.4.0")
  expect(versionEnvelope({ data: { output: { version: "0.4.0" } } })).toBe("0.4.0")
})
