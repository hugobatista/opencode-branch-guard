import { errorText } from "./lib/errors"
import { sanitizeSettings, type PluginSettings } from "./lib/settings"
import { settingsEnvelope } from "./lib/wire"

export type SettingsSyncApi = {
  getSettings(server: string | undefined): Promise<PluginSettings>
  setSettings(next: PluginSettings, server: string | undefined): Promise<PluginSettings>
  resetSettings(server: string | undefined): Promise<PluginSettings>
}

export type SettingsSyncOptions = {
  readonly api: SettingsSyncApi
  readonly server: () => string | undefined
  readonly set: (next: PluginSettings) => void
  readonly onLoadError?: (message: string | undefined) => void
  readonly onSaveError?: (message: string) => void
}

type PendingWrite = {
  value: PluginSettings
  server: string | undefined
  generation: number
  waiters: Array<(ok: boolean) => void>
}

function sameSettings(left: PluginSettings, right: PluginSettings): boolean {
  return JSON.stringify(left) === JSON.stringify(right)
}

function decodeSettings(output: unknown): PluginSettings {
  return sanitizeSettings(output)
}

/**
 * Desktop half of the shared-settings sync. It follows the routed server,
 * keeps local edits optimistic, coalesces quick writes, ignores own echoes and
 * events while a save is pending, and refreshes after the queue drains.
 */
export function createSettingsSync(options: SettingsSyncOptions) {
  let stopped = false
  let generation = 0
  let currentServer: string | undefined = options.server()
  const pendingWrites: PendingWrite[] = []
  let pendingTimer: TaskHandle | undefined
  let activeOperation: Promise<void> | undefined
  let saving = false
  let skippedEvent = false
  let pendingRefresh = false
  let lastKnown: PluginSettings | undefined
  let mutationEpoch = 0
  let refreshSequence = 0

  function clearTimer(): void {
    if (pendingTimer !== undefined) {
      task.cancel(pendingTimer)
      pendingTimer = undefined
    }
  }

  function resolveBatch(batch: PendingWrite, ok: boolean): void {
    for (const resolve of batch.waiters) resolve(ok)
  }

  function apply(next: PluginSettings, mutation = true): void {
    if (mutation) mutationEpoch += 1
    lastKnown = next
    options.set(next)
  }

  function scheduleFlush(delaySeconds: number): void {
    if (pendingTimer !== undefined) task.cancel(pendingTimer)
    pendingTimer = task.delay(delaySeconds, () => {
      pendingTimer = undefined
      void flush()
    })
  }

  function flush(): Promise<void> {
    if (stopped || activeOperation !== undefined || pendingWrites.length === 0) {
      return activeOperation ?? Promise.resolve()
    }
    clearTimer()
    const batch = pendingWrites.shift()
    if (batch === undefined) return activeOperation ?? Promise.resolve()
    saving = true
    let failed = false
    let fallback: PluginSettings | undefined
    const run = (async () => {
      try {
        const out = await options.api.setSettings(batch.value, batch.server)
        const saved = decodeSettings(out)
        if (!stopped && batch.generation === generation) {
          if (pendingWrites.length === 0) apply(saved)
          options.onLoadError?.(undefined)
        }
        if (!stopped) resolveBatch(batch, true)
      } catch (cause) {
        failed = true
        if (stopped) return
        options.onSaveError?.(errorText(cause))
        const hadPending = pendingWrites.length > 0
        if (pendingWrites.length > 0) {
          for (const discarded of pendingWrites.splice(0, pendingWrites.length)) {
            resolveBatch(discarded, false)
          }
        }
        clearTimer()
        skippedEvent = false
        pendingRefresh = false
        fallback = hadPending ? lastKnown : undefined
      } finally {
        saving = false
      }
    })()
    const full = run.then(async () => {
      if (activeOperation === full) activeOperation = undefined
      if (stopped) {
        resolveBatch(batch, false)
        return
      }
      if (failed) {
        await refresh(true, fallback)
        resolveBatch(batch, false)
        return
      }
      if (pendingWrites.length > 0) {
        scheduleFlush(0)
        return
      }
      if (skippedEvent || pendingRefresh) {
        skippedEvent = false
        pendingRefresh = false
        await refresh()
      }
      if (batch.generation !== generation) await refresh()
    })
    activeOperation = full
    return full
  }

  async function refresh(force = false, fallback?: PluginSettings): Promise<PluginSettings | undefined> {
    if (stopped) return undefined
    const token = generation
    if (saving || activeOperation !== undefined || pendingWrites.length > 0) {
      pendingRefresh = true
      return undefined
    }
    const sequence = ++refreshSequence
    const mutation = mutationEpoch
    try {
      const out = await options.api.getSettings(currentServer)
      const next = decodeSettings(out)
      if (!stopped && token === generation && sequence === refreshSequence && mutation === mutationEpoch) {
        if (saving || pendingWrites.length > 0) {
          pendingRefresh = true
        } else if (force || fallback === undefined || sameSettings(next, fallback)) {
          apply(next, false)
        }
        options.onLoadError?.(undefined)
        return next
      }
    } catch (cause) {
      if (!stopped && token === generation && sequence === refreshSequence && mutation === mutationEpoch) {
        options.onLoadError?.(errorText(cause))
      }
    }
    return undefined
  }

  function queueWrite(
    next: PluginSettings,
    immediate: boolean,
    waiter?: (ok: boolean) => void,
  ): void {
    if (stopped) {
      if (waiter !== undefined) waiter(false)
      return
    }
    const value = sanitizeSettings(next)
    const server = options.server()
    apply(value)
    const last = pendingWrites[pendingWrites.length - 1]
    if (last !== undefined && last.server === server && last.generation === generation) {
      last.value = value
      if (waiter !== undefined) last.waiters.push(waiter)
    } else {
      pendingWrites.push({
        value,
        server,
        generation,
        waiters: waiter === undefined ? [] : [waiter],
      })
    }
    if (immediate) {
      clearTimer()
      void flush()
    } else {
      scheduleFlush(0.12)
    }
  }

  /** Optimistic, coalesced write for switches and quick edits. */
  function enqueue(next: PluginSettings): void {
    queueWrite(next, false)
  }

  /** Optimistic write that resolves when the queued batch lands. */
  function saveNow(next: PluginSettings): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      queueWrite(next, true, resolve)
    })
  }

  async function reset(): Promise<boolean> {
    if (stopped) return false
    if (activeOperation !== undefined) await activeOperation
    if (stopped) return false
    clearTimer()
    if (pendingWrites.length > 0) {
      for (const discarded of pendingWrites.splice(0, pendingWrites.length)) {
        resolveBatch(discarded, false)
      }
    }
    generation += 1
    const token = generation
    saving = true
    let ok = true
    let failed = false
    const operation = (async () => {
      try {
        const out = await options.api.resetSettings(currentServer)
        const saved = decodeSettings(out)
        if (!stopped && token === generation) {
          apply(saved)
          options.onLoadError?.(undefined)
        }
      } catch (cause) {
        failed = true
        ok = false
        if (!stopped) options.onSaveError?.(errorText(cause))
      } finally {
        saving = false
      }
    })()
    activeOperation = operation
    await operation
    if (activeOperation === operation) activeOperation = undefined
    if (!stopped) {
      if (failed) {
        if (pendingWrites.length === 0) await refresh(true)
        else pendingRefresh = true
      } else if (pendingWrites.length === 0 && (skippedEvent || pendingRefresh || token !== generation)) {
        skippedEvent = false
        pendingRefresh = false
        await refresh(true)
      }
      if (pendingWrites.length > 0) scheduleFlush(0)
    }
    return ok && !stopped
  }

  function handleEvent(eventData: unknown): void {
    if (stopped) return
    if (pendingWrites.length > 0 || saving || activeOperation !== undefined) {
      skippedEvent = true
      return
    }
    const envelope = settingsEnvelope(eventData)
    if (envelope === undefined) return
    const decoded = sanitizeSettings(envelope)
    if (lastKnown !== undefined && sameSettings(lastKnown, decoded)) return
    apply(decoded)
    options.onLoadError?.(undefined)
  }

  function setServer(server: string | undefined): void {
    if (server === currentServer) return
    if (pendingWrites.length > 0 && activeOperation === undefined) {
      clearTimer()
      void flush()
    }
    currentServer = server
    generation += 1
    skippedEvent = false
    pendingRefresh = false
    void refresh(true)
  }

  function stop(): void {
    stopped = true
    clearTimer()
    if (pendingWrites.length > 0) {
      for (const discarded of pendingWrites.splice(0, pendingWrites.length)) {
        resolveBatch(discarded, false)
      }
    }
  }

  return {
    refresh,
    enqueue,
    saveNow,
    reset,
    handleEvent,
    setServer,
    stop,
  }
}

export type SettingsSync = ReturnType<typeof createSettingsSync>
