import { Plugin } from "@opencode/plugin/tui"
import type { Context } from "@opencode/plugin/tui/context"
import { createDebugClient, type DebugInfo } from "./debug-client"
import { createSettingsSync } from "./settings-client"
import { sanitizeSettings, type PluginSettings } from "./settings"
import { openBranchGuardSettings, type SettingsDialogState } from "./tui-settings"

export default Plugin.define({
  id: "branch-guard",
  setup(ctx: Context) {
    // The TUI renders no reactive badge, so a plain variable is enough; the
    // settings dialog reads it every time it opens.
    let settings: PluginSettings = sanitizeSettings(undefined)

    const sync = createSettingsSync({
      client: () => ctx.client,
      set: (next) => {
        settings = next
      },
      onSaveError: (message) => {
        ctx.ui.toast.show({ variant: "error", message: `Branch Guard settings: ${message}` })
      },
    })
    sync.connect()

    const debug = createDebugClient(() => ctx.client)
    let debugInfo: DebugInfo | undefined
    void debug.info().then((info) => {
      debugInfo = info
    })

    const state: SettingsDialogState = {
      settings: () => settings,
      save: async (next) => {
        await sync.save(next)
      },
      reset: async () => {
        await sync.reset()
      },
      debugInfo: () => debugInfo,
      clearDebug: () => debug.clear(),
    }

    // `mode: "global"` is required for palette and slash commands.
    ctx.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "branch-guard.settings",
          title: "Branch Guard settings",
          description: "Default, branch and repository policies",
          group: "Branch Guard",
          bind: false,
          palette: true,
          slash: { name: "branch-guard", aliases: ["branchguard"] },
          run: () => openBranchGuardSettings(ctx, state),
        },
      ],
    }))

    return () => sync.stop()
  },
})
