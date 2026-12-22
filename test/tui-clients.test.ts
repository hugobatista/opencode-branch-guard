import { describe, expect, test } from "bun:test"
import type { OpenCodeClient } from "@opencode/client"
import { errorText } from "../gui/lib/errors"
import { sanitizeSettings } from "../gui/lib/settings"
import { createApprovalsClient } from "../tui/approvals-client"
import { createDebugClient } from "../tui/debug-client"
import { createSettingsSync } from "../tui/settings-client"

type RpcCall = { method: string; args: unknown[] }

function fakeClient(overrides: Record<string, (...args: unknown[]) => Promise<unknown>> = {}) {
  const calls: RpcCall[] = []
  const record = (method: string, result: unknown) => async (...args: unknown[]) => {
    calls.push({ method, args })
    return result
  }
  const defaults: Record<string, (...args: unknown[]) => Promise<unknown>> = {
    get: record("get", { settings: { enabled: true } }),
    set: record("set", { settings: { enabled: true } }),
    reset: record("reset", { settings: { enabled: true } }),
    write: record("write", {}),
    info: record("info", { path: "/tmp/branch-guard/debug.log", bytes: 10 }),
    clear: record("clear", {}),
    stats: record("stats", { entries: 0, projects: 0, projectOwners: 0, sessions: 0 }),
    owners: record("owners", { owners: [] }),
    entries: record("entries", { entries: [] }),
    search: record("search", { entries: [] }),
    remove: record("remove", { removed: true }),
    removeOwner: record("removeOwner", { removed: true }),
    removeProject: record("removeProject", { removed: 1 }),
    purge: record("purge", { removed: 0 }),
  }
  const methods = { ...defaults, ...overrides }
  for (const [method, fn] of Object.entries(overrides)) {
    methods[method] = async (...args: unknown[]) => {
      calls.push({ method, args })
      return fn(...args)
    }
  }
  const rpc = {
    ...methods,
    events: { on: () => () => {} },
  }
  const client = { rpc: () => rpc } as unknown as OpenCodeClient
  return { client, calls }
}

describe("TUI RPC clients", () => {
  test("settings sync passes location on get, set and reset", async () => {
    const fake = fakeClient()
    const sync = createSettingsSync({
      client: () => fake.client,
      location: () => ({ directory: "/repo" }),
      set: () => {},
    })
    await sync.refresh()
    await sync.save(sanitizeSettings(undefined))
    await sync.reset()
    expect(fake.calls.map((call) => call.method)).toEqual(["get", "set", "reset"])
    for (const call of fake.calls) {
      expect(call.args).toHaveLength(2)
      expect(call.args[1]).toEqual({ location: { directory: "/repo" } })
    }
  })

  test("settings errors use the object rejection message", async () => {
    let getCalls = 0
    const fake = fakeClient({
      get: async () => {
        getCalls += 1
        if (getCalls === 1) throw { type: "rpc", message: "directory not found" }
        return { settings: { enabled: true } }
      },
      set: async () => {
        throw { type: "rpc", message: "write failed" }
      },
    })
    const loadErrors: string[] = []
    const saveErrors: string[] = []
    const sync = createSettingsSync({
      client: () => fake.client,
      set: () => {},
      onLoadError: (message) => loadErrors.push(message),
      onSaveError: (message) => saveErrors.push(message),
    })
    await sync.refresh()
    expect(await sync.save(sanitizeSettings(undefined))).toBe(false)
    expect(loadErrors).toEqual(["directory not found"])
    expect(saveErrors).toEqual(["write failed"])
  })

  test("debug client passes location and formats object errors", async () => {
    const fake = fakeClient()
    const debug = createDebugClient(() => fake.client, () => ({ directory: "/repo" }))
    const original = console.error
    console.error = () => {}
    try {
      debug.error("failed", { type: "rpc", message: "debug unavailable" })
    } finally {
      console.error = original
    }
    await debug.info()
    await debug.clear()
    expect(fake.calls.map((call) => call.method)).toEqual(["write", "info", "clear"])
    for (const call of fake.calls) {
      expect(call.args).toHaveLength(2)
      expect(call.args[1]).toEqual({ location: { directory: "/repo" } })
    }
    expect(fake.calls[0]?.args[0]).toEqual({
      level: "error",
      message: "failed",
      details: JSON.stringify({ error: "debug unavailable" }),
    })
  })

  test("approvals client passes location to every method", async () => {
    const fake = fakeClient()
    const approvals = createApprovalsClient(() => fake.client, () => ({ directory: "/repo" }))
    await approvals.stats()
    await approvals.owners({ sort: "lastUsed", offset: 0, limit: 10 })
    await approvals.entries({ scope: "project", ownerID: "o1", offset: 0, limit: 10 })
    await approvals.search({ query: "commit", offset: 0, limit: 10 })
    await approvals.remove({ scope: "project", ownerID: "o1", entryID: "e1" })
    await approvals.removeOwner({ scope: "project", ownerID: "o1" })
    await approvals.removeProject("p1")
    await approvals.purge()
    expect(fake.calls).toHaveLength(8)
    for (const call of fake.calls) {
      expect(call.args).toHaveLength(2)
      expect(call.args[1]).toEqual({ location: { directory: "/repo" } })
    }
  })

  test("errorText handles Error, object rejections and fallbacks", () => {
    expect(errorText(new Error("real error"))).toBe("real error")
    expect(errorText({ type: "rpc", message: "object error" })).toBe("object error")
    expect(errorText("plain")).toBe("plain")
  })
})
