import type { OpenCodeClient } from "@opencode/client"
import { BranchGuardSettingsRpc } from "./rpc"
import { sanitizeSettings, settingsFromEnvelope, type PluginSettings } from "../gui/lib/settings"
import { errorText } from "../gui/lib/errors"

export type RpcLocation = { readonly directory?: string }

/**
 * RPC plumbing shared by the TUI and the Desktop settings page: connect to the
 * event stream, refresh on demand, save a full object, and reset to defaults.
 */
export type SettingsSync = {
  connect(): void
  refresh(): Promise<void>
  save(next: PluginSettings): Promise<boolean>
  reset(): Promise<boolean>
  stop(): void
}

export type SettingsSyncOptions = {
  /** Read the client where it is used: it changes after a server restart. */
  readonly client: () => OpenCodeClient
  /** Read the active location: TUI RPCs are location-scoped. */
  readonly location?: () => RpcLocation | undefined
  readonly set: (next: PluginSettings) => void
  /** Load failures: fetch or event subscription. */
  readonly onLoadError?: (message: string) => void
  /** Save and reset failures. */
  readonly onSaveError?: (message: string) => void
}

function callOptions(options: SettingsSyncOptions) {
  const directory = options.location?.()?.directory
  return directory === undefined ? {} : { location: { directory } }
}

export function createSettingsSync(options: SettingsSyncOptions): SettingsSync {
  let stopEvents: (() => void) | undefined
  let stopped = false

  function rpc() {
    const client = options.client()
    if (typeof client.rpc !== "function") return undefined
    return client.rpc(BranchGuardSettingsRpc)
  }

  async function refresh(): Promise<void> {
    const client = rpc()
    if (!client) return
    try {
      const next = settingsFromEnvelope(await client.get({}, callOptions(options)))
      if (stopped) return
      options.set(next)
    } catch (cause) {
      if (!stopped) options.onLoadError?.(errorText(cause))
    }
  }

  function connect(): void {
    stopped = false
    stopEvents?.()
    stopEvents = undefined
    const client = rpc()
    if (client) {
      try {
        stopEvents = client.events.on("updated", (event) => {
          if (stopped) return
          options.set(settingsFromEnvelope(event.data))
        })
      } catch (cause) {
        options.onLoadError?.(errorText(cause))
      }
    }
    void refresh()
  }

  async function save(next: PluginSettings): Promise<boolean> {
    const value = sanitizeSettings(next)
    options.set(value)
    const client = rpc()
    if (!client) return true
    try {
      const saved = settingsFromEnvelope(await client.set({ settings: value }, callOptions(options)))
      if (!stopped) options.set(saved)
      return true
    } catch (cause) {
      if (stopped) return false
      options.onSaveError?.(errorText(cause))
      await refresh()
      return false
    }
  }

  async function reset(): Promise<boolean> {
    const client = rpc()
    if (!client) {
      options.set(sanitizeSettings(undefined))
      return true
    }
    try {
      const saved = settingsFromEnvelope(await client.reset({}, callOptions(options)))
      if (!stopped) options.set(saved)
      return true
    } catch (cause) {
      if (stopped) return false
      options.onSaveError?.(errorText(cause))
      await refresh()
      return false
    }
  }

  return {
    connect,
    refresh,
    save,
    reset,
    stop: () => {
      stopped = true
      stopEvents?.()
      stopEvents = undefined
    },
  }
}
