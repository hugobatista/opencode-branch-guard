import { Plugin } from "@opencode/plugin/tui"
import type { Context } from "@opencode/plugin/tui/context"
import { createApprovalsClient } from "./approvals-client"
import type { ApprovalStats } from "../gui/lib/approvals"
import { createDebugClient, type DebugInfo } from "./debug-client"
import { createSettingsSync } from "./settings-client"
import { sanitizeSettings, type PluginSettings } from "../gui/lib/settings"
import { openBranchGuardSettings, type SettingsDialogState } from "./tui-settings"

export default Plugin.define({
  id: "branch-guard",
  setup(ctx: Context) {
    // The TUI renders no reactive badge, so a plain variable is enough. The
    // dialog refreshes it before opening; settings are global, so another
    // window may have changed them since this TUI started.
    let settings: PluginSettings = sanitizeSettings(undefined)

    const sync = createSettingsSync({
      client: () => ctx.client,
      location: () => ctx.location,
      set: (next) => {
        settings = next
      },
      onLoadError: (message) => {
        ctx.ui.toast.show({ variant: "error", message: `Branch Guard settings: ${message}` })
      },
      onSaveError: (message) => {
        ctx.ui.toast.show({ variant: "error", message: `Branch Guard settings: ${message}` })
      },
    })
    sync.connect()

    const debug = createDebugClient(() => ctx.client, () => ctx.location)
    let debugInfo: DebugInfo | undefined
    void debug.info().then((info) => {
      debugInfo = info
    })

    const approvals = createApprovalsClient(() => ctx.client, () => ctx.location)
    let approvalsStats: ApprovalStats | undefined
    async function refreshApprovals(): Promise<void> {
      try {
        approvalsStats = await approvals.stats()
      } catch {
        approvalsStats = undefined
      }
    }
    const stopApprovals = approvals.subscribe(() => {
      void refreshApprovals()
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
      approvals,
      approvalsStats: () => approvalsStats,
      refreshApprovals,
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
          run: async () => {
            await sync.refresh()
            openBranchGuardSettings(ctx, state)
          },
        },
      ],
    }))

    return () => {
      stopApprovals()
      sync.stop()
    }
  },
})
