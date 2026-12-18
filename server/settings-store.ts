import type { Plugin } from "@opencode/plugin"
import {
  MIGRATION_KEY,
  MIGRATION_MARKER,
  SETTINGS_KEY,
  fromLegacyOptions,
  sanitizeSettings,
  type PluginSettings,
} from "../gui/lib/settings"

// The plugin runs once per location and the storage key has no location
// component, so storage is the only shared source of truth. Never cache the
// policy at setup: another location may save new settings at any time.

/**
 * Read the policy from server storage. A pre-0.3.0 install can still carry the
 * policy in `opencode.json(c)` options; import it exactly once, then record a
 * marker so a later reset does not resurrect it.
 */
export async function readSettings(ctx: Plugin.Context): Promise<PluginSettings> {
  const stored = await ctx.storage.get(SETTINGS_KEY)
  if (stored !== undefined) return sanitizeSettings(stored)

  const migrated = await ctx.storage.get(MIGRATION_KEY)
  if (migrated !== undefined) return sanitizeSettings(undefined)

  const legacy = fromLegacyOptions(ctx.options)
  if (legacy === undefined) return sanitizeSettings(undefined)

  await ctx.storage.set(SETTINGS_KEY, legacy)
  await ctx.storage.set(MIGRATION_KEY, MIGRATION_MARKER)
  return legacy
}

/** Replace the shared policy. Every location sees it on its next evaluation. */
export async function saveSettings(
  ctx: Plugin.Context,
  value: PluginSettings,
): Promise<PluginSettings> {
  const saved = sanitizeSettings(value)
  await ctx.storage.set(SETTINGS_KEY, saved)
  return saved
}

/** Remove the shared policy and return the fail-closed defaults. */
export async function resetSettings(ctx: Plugin.Context): Promise<PluginSettings> {
  await ctx.storage.remove(SETTINGS_KEY)
  return sanitizeSettings(undefined)
}
