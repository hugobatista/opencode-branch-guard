import { afterAll, describe, expect, test } from "bun:test"
import { createSettingsSync, type SettingsSyncApi } from "../gui/settings-sync"
import { DEFAULT_SETTINGS, type PluginSettings } from "../gui/lib/settings"

type Timer = { seconds: number; callback: () => void; cancelled: boolean; handle: { cancel(): void } }
const timers: Timer[] = []

const fakeTask = {
  delay(seconds: number, callback: () => void) {
    const entry: Timer = {
      seconds,
      callback,
      cancelled: false,
      handle: { cancel: () => { entry.cancelled = true } },
    }
    timers.push(entry)
    return entry.handle
  },
  cancel(handle: { cancel(): void }) {
    handle.cancel()
  },
}

const originalTask = (globalThis as any).task
;(globalThis as any).task = fakeTask
afterAll(() => {
  if (originalTask === undefined) delete (globalThis as any).task
  else (globalThis as any).task = originalTask
})

async function tick(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

async function advance(seconds: number): Promise<void> {
  const due = timers.filter((timer) => !timer.cancelled && timer.seconds <= seconds)
  for (const timer of due) timer.cancelled = true
  for (const timer of due) {
    timer.callback()
    await tick()
  }
}

function settings(value: Partial<PluginSettings> = {}): PluginSettings {
  return { ...DEFAULT_SETTINGS, ...value }
}

function fakeApi() {
  const calls = {
    get: [] as Array<string | undefined>,
    set: [] as Array<{ value: PluginSettings; server: string | undefined }>,
    reset: [] as Array<string | undefined>,
  }
  let getQueue: Array<Promise<PluginSettings>> = []
  let setImpl: (value: PluginSettings, server: string | undefined) => Promise<PluginSettings> = async (value) => value
  let resetImpl: (server: string | undefined) => Promise<PluginSettings> = async () => settings()
  const api: SettingsSyncApi = {
    getSettings(server) {
      calls.get.push(server)
      const next = getQueue.shift()
      return next ?? Promise.resolve(settings())
    },
    setSettings(value, server) {
      calls.set.push({ value, server })
      return setImpl(value, server)
    },
    resetSettings(server) {
      calls.reset.push(server)
      return resetImpl(server)
    },
  }
  return {
    api,
    calls,
    queueGet(promise: Promise<PluginSettings>) { getQueue.push(promise) },
    onSet(fn: typeof setImpl) { setImpl = fn },
    onReset(fn: typeof resetImpl) { resetImpl = fn },
  }
}

function syncHarness(initialServer?: string) {
  const fake = fakeApi()
  let server = initialServer
  let current: PluginSettings = settings()
  const applied: PluginSettings[] = []
  const loadErrors: Array<string | undefined> = []
  const saveErrors: string[] = []
  const sync = createSettingsSync({
    api: fake.api,
    server: () => server,
    set: (next) => {
      current = next
      applied.push(next)
    },
    onLoadError: (message) => loadErrors.push(message),
    onSaveError: (message) => saveErrors.push(message),
  })
  return {
    sync,
    fake,
    applied,
    loadErrors,
    saveErrors,
    get current() { return current },
    setServer(next: string | undefined) { server = next },
  }
}

describe("GUI settings sync", () => {
  test("refreshes, applies events, and ignores an own echo", async () => {
    timers.length = 0
    const h = syncHarness("s1")
    h.fake.queueGet(Promise.resolve(settings({ debug: true })))
    await h.sync.refresh()
    expect(h.current.debug).toBe(true)
    expect(h.fake.calls.get).toEqual(["s1"])

    const applied = h.applied.length
    h.sync.handleEvent({ settings: settings({ debug: true }) })
    expect(h.applied.length).toBe(applied)

    h.sync.handleEvent({ data: { settings: settings({ debug: false, enabled: false }) } })
    expect(h.current.enabled).toBe(false)
    expect(h.current.debug).toBe(false)
    h.sync.handleEvent({ data: {} })
    expect(h.current.enabled).toBe(false)
  })

  test("coalesces quick writes and resolves explicit saves", async () => {
    timers.length = 0
    const h = syncHarness("s1")
    await h.sync.refresh()
    h.sync.enqueue(settings({ debug: true }))
    h.sync.enqueue(settings({ debug: false }))
    expect(h.fake.calls.set.length).toBe(0)
    await advance(0.12)
    expect(h.fake.calls.set.length).toBe(1)
    expect(h.fake.calls.set[0]?.value.debug).toBe(false)
    expect(h.fake.calls.set[0]?.server).toBe("s1")

    const ok = h.sync.saveNow(settings({ enabled: false }))
    expect(await ok).toBe(true)
    expect(h.fake.calls.set.at(-1)?.value.enabled).toBe(false)
  })

  test("reports save failures, refreshes server values, and resolves false", async () => {
    timers.length = 0
    const h = syncHarness("s1")
    await h.sync.refresh()
    let fail = true
    h.fake.onSet(async (value) => {
      if (fail) throw new Error("offline")
      return value
    })
    h.fake.queueGet(Promise.resolve(settings({ debug: true })))
    const result = await h.sync.saveNow(settings({ debug: false }))
    expect(result).toBe(false)
    expect(h.saveErrors).toEqual(["offline"])
    expect(h.current.debug).toBe(true)
    fail = false
  })

  test("handles reset success and failure with refresh", async () => {
    timers.length = 0
    const h = syncHarness("s1")
    await h.sync.refresh()
    h.fake.onReset(async () => settings())
    expect(await h.sync.reset()).toBe(true)

    h.fake.onReset(async () => { throw new Error("reset failed") })
    h.fake.queueGet(Promise.resolve(settings({ alwaysScope: "session" })))
    expect(await h.sync.reset()).toBe(false)
    expect(h.saveErrors).toContain("reset failed")
    expect(h.current.alwaysScope).toBe("session")
  })

  test("keeps per-server state isolated and ignores stale reads", async () => {
    timers.length = 0
    const h = syncHarness("s1")
    await h.sync.refresh()
    let resolveOld!: (value: PluginSettings) => void
    h.fake.queueGet(new Promise<PluginSettings>((resolve) => { resolveOld = resolve }))
    void h.sync.refresh()
    h.setServer("s2")
    h.sync.setServer("s2")
    resolveOld(settings({ enabled: false }))
    await tick()
    await advance(0.12)
    expect(h.current.enabled).toBe(true)
    expect(h.fake.calls.get.slice(-1)).toEqual(["s2"])
  })

  test("ignores events while pending and refreshes after the queue drains", async () => {
    timers.length = 0
    const h = syncHarness("s1")
    await h.sync.refresh()
    let resolveSave!: (value: PluginSettings) => void
    h.fake.onSet(() => new Promise<PluginSettings>((resolve) => { resolveSave = resolve }))
    const saved = h.sync.saveNow(settings({ debug: true }))
    expect(h.fake.calls.set.length).toBe(1)
    h.sync.handleEvent({ settings: settings({ debug: false }) })
    expect(h.current.debug).toBe(true)
    h.fake.queueGet(Promise.resolve(settings({ debug: true, enabled: false })))
    resolveSave(settings({ debug: true }))
    expect(await saved).toBe(true)
    await tick()
    expect(h.current.enabled).toBe(false)
  })

  test("flushes a pending write to the old server before refreshing the new one", async () => {
    timers.length = 0
    const h = syncHarness("s1")
    await h.sync.refresh()
    let resolveSave!: (value: PluginSettings) => void
    h.fake.onSet(() => new Promise<PluginSettings>((resolve) => { resolveSave = resolve }))
    const saved = h.sync.saveNow(settings({ debug: true }))
    h.setServer("s2")
    h.sync.setServer("s2")
    h.fake.queueGet(Promise.resolve(settings({ debug: false, enabled: true })))
    resolveSave(settings({ debug: true, enabled: false }))
    expect(await saved).toBe(true)
    await tick()
    expect(h.fake.calls.set).toHaveLength(1)
    expect(h.fake.calls.set[0]?.server).toBe("s1")
    expect(h.fake.calls.get.at(-1)).toBe("s2")
    expect(h.current.enabled).toBe(true)
    expect(h.current.debug).toBe(false)
  })

  test("clears transient load errors, ignores malformed events, and rolls back failed debounced writes", async () => {
    timers.length = 0
    const h = syncHarness("s1")
    let failGet = true
    const original = h.fake.api
    const get = original.getSettings
    original.getSettings = async (server) => {
      if (failGet) throw new Error("offline")
      return get(server)
    }
    await h.sync.refresh()
    expect(h.loadErrors.at(-1)).toBe("offline")
    failGet = false
    await h.sync.refresh()
    expect(h.loadErrors.at(-1)).toBeUndefined()

    h.sync.handleEvent({ data: {} })
    expect(h.current.enabled).toBe(true)

    h.fake.onSet(async () => { throw new Error("nope") })
    h.fake.queueGet(Promise.resolve(settings({ debug: true })))
    h.sync.enqueue(settings({ debug: false }))
    await advance(0.12)
    expect(h.saveErrors).toContain("nope")
    expect(h.current.debug).toBe(true)
  })

  test("resolves an aborted in-flight save as false when stopped", async () => {
    timers.length = 0
    const h = syncHarness("s1")
    await h.sync.refresh()
    let resolveSave!: (value: PluginSettings) => void
    h.fake.onSet(() => new Promise<PluginSettings>((resolve) => { resolveSave = resolve }))
    const saved = h.sync.saveNow(settings({ enabled: false }))
    h.sync.stop()
    resolveSave(settings({ enabled: false }))
    expect(await saved).toBe(false)
    expect(await h.sync.saveNow(settings({ debug: true }))).toBe(false)
    expect(await h.sync.reset()).toBe(false)
    expect(await h.sync.refresh()).toBeUndefined()
  })

  test("does not let a stale refresh overwrite a newer refresh or event", async () => {
    timers.length = 0
    const h = syncHarness("s1")
    let resolveOne!: (value: PluginSettings) => void
    let resolveTwo!: (value: PluginSettings) => void
    h.fake.queueGet(new Promise<PluginSettings>((resolve) => { resolveOne = resolve }))
    h.fake.queueGet(new Promise<PluginSettings>((resolve) => { resolveTwo = resolve }))
    const one = h.sync.refresh()
    const two = h.sync.refresh()
    resolveTwo(settings({ debug: true }))
    await two
    resolveOne(settings({ debug: false }))
    await one
    expect(h.current.debug).toBe(true)

    let resolveThree!: (value: PluginSettings) => void
    h.fake.queueGet(new Promise<PluginSettings>((resolve) => { resolveThree = resolve }))
    const three = h.sync.refresh()
    h.sync.handleEvent({ settings: settings({ debug: false, enabled: false }) })
    resolveThree(settings({ debug: true, enabled: true }))
    await three
    expect(h.current.debug).toBe(false)
    expect(h.current.enabled).toBe(false)
  })

  test("keeps pending writes for each server when switching during an in-flight save", async () => {
    timers.length = 0
    const h = syncHarness("s1")
    await h.sync.refresh()
    const resolvers: Array<(value: PluginSettings) => void> = []
    h.fake.onSet(() => new Promise<PluginSettings>((resolve) => { resolvers.push(resolve) }))

    const first = h.sync.saveNow(settings({ debug: true }))
    h.sync.enqueue(settings({ debug: true, enabled: false }))
    h.setServer("s2")
    h.sync.setServer("s2")
    h.sync.enqueue(settings({ debug: true, enabled: true, alwaysScope: "session" }))
    expect(h.fake.calls.set).toHaveLength(1)

    resolvers[0]?.(settings({ debug: true }))
    expect(await first).toBe(true)
    await tick()
    await advance(0)
    expect(h.fake.calls.set).toHaveLength(2)
    expect(h.fake.calls.set[1]).toMatchObject({
      server: "s1",
      value: settings({ debug: true, enabled: false }),
    })

    resolvers[1]?.(settings({ debug: true, enabled: false }))
    await tick()
    await advance(0)
    expect(h.fake.calls.set).toHaveLength(3)
    expect(h.fake.calls.set[2]).toMatchObject({
      server: "s2",
      value: settings({ debug: true, enabled: true, alwaysScope: "session" }),
    })

    h.fake.queueGet(Promise.resolve(settings({ debug: true, enabled: true, alwaysScope: "session" })))
    resolvers[2]?.(settings({ debug: true, enabled: true, alwaysScope: "session" }))
    await tick()
    await advance(0)
    expect(h.current.enabled).toBe(true)
    expect(h.current.alwaysScope).toBe("session")
    expect(h.fake.calls.get.at(-1)).toBe("s2")
  })

  test("flushes a write queued while a reset is in flight", async () => {
    timers.length = 0
    const h = syncHarness("s1")
    await h.sync.refresh()
    let resolveReset!: (value: PluginSettings) => void
    h.fake.onReset(() => new Promise<PluginSettings>((resolve) => { resolveReset = resolve }))

    const reset = h.sync.reset()
    const saved = h.sync.saveNow(settings({ debug: true }))
    resolveReset(settings())
    expect(await reset).toBe(true)
    await tick()
    await advance(0)

    expect(h.fake.calls.set).toHaveLength(1)
    expect(h.fake.calls.set[0]?.server).toBe("s1")
    expect(h.fake.calls.set[0]?.value.debug).toBe(true)
    expect(await saved).toBe(true)
    expect(h.current.debug).toBe(true)
  })

})
