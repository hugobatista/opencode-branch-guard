import { describe, expect, test } from "bun:test"
import { createGuiApi, type GuiHostContext } from "../gui/api"
import { DEFAULT_SETTINGS, type PluginSettings } from "../gui/lib/settings"

type Call = { rpcId: string; method: string; input?: unknown; options?: unknown }
type RequestCall = { method: string; path: string; body?: unknown; options?: unknown }

function fakeContext(config: {
  rpc?: (call: Call) => unknown
  request?: (call: RequestCall) => unknown
  routed?: { serverId?: string; directory?: string } | null
  current?: string | null
} = {}) {
  const rpcCalls: Call[] = []
  const requestCalls: RequestCall[] = []
  const ctx: GuiHostContext = {
    GetService(name: "Server" | "Sessions" | "Servers"): any {
      if (name === "Server") {
        return {
          async RpcAsync(rpcId: string, method: string, input?: unknown, options?: unknown) {
            const call = { rpcId, method, input, options }
            rpcCalls.push(call)
            return config.rpc?.(call) ?? { ok: true, status: 200, json: { output: { settings: DEFAULT_SETTINGS } } }
          },
          async RequestAsync(method: string, path: string, body?: unknown, options?: unknown) {
            const call = { method, path, body, options }
            requestCalls.push(call)
            return config.request?.(call) ?? { ok: true, status: 200, json: [] }
          },
        }
      }
      if (name === "Sessions") return { Routed: () => config.routed ?? null }
      return { Current: () => config.current ?? null }
    },
  }
  return { ctx, rpcCalls, requestCalls }
}

describe("GUI API", () => {
  test("prefers the routed session's server and falls back to the current server", () => {
    expect(createGuiApi(fakeContext({ routed: { serverId: "remote" }, current: "local" }).ctx).serverKey()).toBe("remote")
    expect(createGuiApi(fakeContext({ routed: null, current: "local" }).ctx).serverKey()).toBe("local")
    expect(createGuiApi(fakeContext({ routed: null, current: null }).ctx).serverKey()).toBeUndefined()
  })

  test("decodes settings from direct, output and data.output shapes", async () => {
    const payloads = [
      { output: { settings: { enabled: false } } },
      { data: { output: { settings: { enabled: false } } } },
      { settings: { enabled: false } },
    ]
    for (const payload of payloads) {
      const h = fakeContext({ current: "s1", rpc: () => ({ ok: true, status: 200, json: payload }) })
      const api = createGuiApi(h.ctx)
      const next = await api.getSettings("s1")
      expect(next.enabled).toBe(false)
      expect(h.rpcCalls).toHaveLength(1)
      expect(h.rpcCalls[0]).toMatchObject({
        rpcId: "branch-guard.settings",
        method: "get",
        options: { server: "s1" },
      })
    }
  })

  test("sends set/reset/version and reads the version from nested output", async () => {
    const h = fakeContext({ current: "s1", rpc: (call) => {
      if (call.method === "version") return { ok: true, status: 200, json: { data: { output: { version: "0.4.0" } } } }
      return { ok: true, status: 200, json: { output: { settings: { enabled: false, debug: true } } } }
    } })
    const api = createGuiApi(h.ctx)
    const settings: PluginSettings = { ...DEFAULT_SETTINGS, enabled: false, debug: true }
    expect((await api.setSettings(settings, "s1")).debug).toBe(true)
    expect((await api.resetSettings("s1")).enabled).toBe(false)
    expect(await api.version("s1")).toBe("0.4.0")
    expect(h.rpcCalls.map((call) => call.method)).toEqual(["set", "reset", "version"])
    expect(h.rpcCalls[0]?.input).toEqual({ settings })
  })

  test("surfaces RPC error messages and HTTP fallbacks", async () => {
    const h = fakeContext({ rpc: () => ({ ok: false, status: 500, error: "boom" }) })
    const api = createGuiApi(h.ctx)
    await expect(api.getSettings(undefined)).rejects.toThrow("boom")

    const h2 = fakeContext({ rpc: () => ({ ok: false, status: 503 }) })
    await expect(createGuiApi(h2.ctx).getSettings(undefined)).rejects.toThrow("HTTP 503")
  })

  test("loads project names with a read-only GET and handles direct or data-wrapped lists", async () => {
    const h = fakeContext({
      request: (call) => {
        if (call.path !== "/api/project" || call.method !== "GET") throw new Error("wrong endpoint")
        return { ok: true, status: 200, json: [{ id: "p1", name: "Alpha" }, { id: "p2", name: "" }] }
      },
    })
    expect(await createGuiApi(h.ctx).projectNames("s1")).toEqual({ p1: "Alpha" })
    expect(h.requestCalls[0]).toMatchObject({
      method: "GET",
      path: "/api/project",
      options: { server: "s1" },
    })

    const wrapped = fakeContext({
      request: () => ({ ok: true, status: 200, json: { data: [{ id: "p2", name: "Beta" }] } }),
    })
    expect(await createGuiApi(wrapped.ctx).projectNames(undefined)).toEqual({ p2: "Beta" })
  })

  test("maps debug and approval RPC methods", async () => {
    const h = fakeContext({
      rpc: (call) => {
        const json = (output: unknown) => ({ ok: true, status: 200, json: { output } })
        if (call.rpcId === "branch-guard.debug" && call.method === "info") {
          return json({ path: "/log", bytes: 12 })
        }
        if (call.rpcId === "branch-guard.debug" && call.method === "clear") return json({})
        if (call.method === "stats") return json({ entries: 2, projects: 1, projectOwners: 1, sessions: 0 })
        if (call.method === "owners") return json({ owners: [], next: 1 })
        if (call.method === "entries") return json({ entries: [] })
        if (call.method === "search") return json({ entries: [] })
        if (call.method === "remove" || call.method === "removeOwner") return json({ removed: true })
        if (call.method === "removeProject") return json({ removed: 2 })
        if (call.method === "purge") return json({ removed: 3 })
        return json({})
      },
    })
    const api = createGuiApi(h.ctx)
    expect(await api.debugInfo("s1")).toEqual({ path: "/log", bytes: 12 })
    await api.clearDebug("s1")
    expect((await api.approvalStats("s1")).entries).toBe(2)
    expect(await api.approvalOwners({ sort: "name", offset: 0, limit: 20 }, "s1")).toEqual({ owners: [], next: 1 })
    expect(await api.approvalEntries({ scope: "project", ownerID: "o", offset: 0, limit: 50 }, "s1")).toEqual({ entries: [] })
    expect(await api.approvalSearch({ query: "x", offset: 0, limit: 20 }, "s1")).toEqual({ entries: [] })
    expect(await api.approvalRemove({ scope: "project", ownerID: "o", entryID: "e" }, "s1")).toBe(true)
    expect(await api.approvalRemoveOwner({ scope: "project", ownerID: "o" }, "s1")).toBe(true)
    expect(await api.approvalRemoveProject("p", "s1")).toBe(2)
    expect(await api.approvalPurge("s1")).toBe(3)
  })
})
