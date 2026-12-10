import { Command, Plugin, SettingsPage } from "@opencode/plugin/gui"
import { createSignal, onCleanup } from "solid-js"
import { createSettingsSync } from "./settings-client"
import { sanitizeSettings, type PluginSettings } from "./settings"
import { BranchGuardSettingsPage } from "./settings-page"

export default Plugin.define({
  setup(ctx) {
    const [settings, setSettings] = createSignal<PluginSettings>(sanitizeSettings(undefined))
    const [error, setError] = createSignal<string>()

    const sync = createSettingsSync({
      client: () => ctx.client,
      set: (next) => {
        setSettings(next)
        setError(undefined)
      },
      onLoadError: setError,
      onSaveError: (message) => {
        setError(message)
        ctx.toast.show({
          title: "Branch Guard settings",
          description: "Could not save the shared settings. Showing the server's values.",
          variant: "error",
        })
      },
    })
    sync.connect()

    ctx.add(SettingsPage, {
      id: "branch-guard",
      title: "Branch Guard",
      render: () => (
        <BranchGuardSettingsPage
          settings={settings}
          error={error}
          save={(next) => sync.save(next)}
          reset={() => sync.reset()}
          refresh={() => void sync.refresh()}
        />
      ),
    })

    ctx.add(Command, () => ({
      id: "branch-guard.settings",
      title: "Branch Guard settings",
      description: "Default, branch and repository policies",
      group: "Branch Guard",
      run: () => ctx.layout.settings("branch-guard"),
    }))

    onCleanup(() => sync.stop())
  },
})
