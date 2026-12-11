import { For, Show, createMemo, createSignal, type Accessor } from "solid-js"
import { usePlugin } from "@opencode/plugin/gui"
import { OPS, decideAll, gitOps, resolveEffect, resolvePolicy, type PolicySource } from "./core"
import { EFFECT_LABEL, OP_GROUPS, toConfig, type PluginSettings } from "./settings"

const SOURCE_LABEL: Record<PolicySource, string> = {
  default: "default",
  branch: "branch rule",
  repository: "repository rule",
}

export function PreviewSection(props: {
  readonly settings: Accessor<PluginSettings>
  readonly currentDirectory: Accessor<string | undefined>
}) {
  const ui = usePlugin().ui
  const [branch, setBranch] = createSignal("main")
  const [directory, setDirectory] = createSignal(props.currentDirectory() ?? "")
  const [command, setCommand] = createSignal("git commit")

  const config = createMemo(() => toConfig(props.settings()))
  const scope = createMemo(() => ({
    branch: branch().trim() || undefined,
    directory: directory().trim() || undefined,
  }))
  const rows = createMemo(() => {
    const { branch, directory } = scope()
    return OPS.map((op) => ({ op, ...resolveEffect(config(), branch, directory, op) }))
  })
  const decision = createMemo(() => {
    const resources = command()
      .split(/\s*(?:&&|;|\n)\s*/)
      .filter((item) => item !== "")
    const ops = gitOps(resources)
    if (ops.length === 0) return undefined
    const { branch, directory } = scope()
    return { ops, ...decideAll(ops, resolvePolicy(config(), branch, directory)) }
  })

  return (
    <ui.SettingsSection title="Preview">
      <ui.SettingsRow
        title="Branch"
        description="Branch used to resolve branch rules. Leave empty to preview only the default and repository rules."
      >
        <div style={{ width: "320px", "max-width": "100%" }}>
          <ui.TextInput
            label="Preview branch"
            value={branch()}
            placeholder="main"
            onInput={(value) => setBranch(value)}
          />
        </div>
      </ui.SettingsRow>
      <ui.SettingsRow
        title="Directory"
        description="Exact session directory used for repository rules. A worktree has its own path."
      >
        <div style={{ display: "flex", gap: "6px", "align-items": "center", width: "520px", "max-width": "100%" }}>
          <div style={{ flex: "1", "min-width": "0" }}>
            <ui.TextInput
              label="Preview directory"
              value={directory()}
              placeholder="/absolute/repository/path"
              onInput={(value) => setDirectory(value)}
            />
          </div>
          <Show when={props.currentDirectory()}>
            {(current: Accessor<string>) => (
              <ui.Button size="small" variant="ghost" onClick={() => setDirectory(current())}>
                Use current
              </ui.Button>
            )}
          </Show>
        </div>
      </ui.SettingsRow>
      <ui.SettingsRow
        title="Command"
        description="One or more shell commands separated by && or ;. Only known git mutations are evaluated."
      >
        <div style={{ width: "420px", "max-width": "100%" }}>
          <ui.TextInput
            label="Preview command"
            value={command()}
            placeholder="git commit -m x"
            onInput={(value) => setCommand(value)}
          />
        </div>
      </ui.SettingsRow>
      <ui.SettingsRow
        title="Result"
        description={
          decision() === undefined
            ? "No known git mutation; the command passes."
            : `git ${decision()!.ops.join(", ")} → ${EFFECT_LABEL[decision()!.effect]}`
        }
      >
        <span>{decision() === undefined ? "pass" : EFFECT_LABEL[decision()!.effect]}</span>
      </ui.SettingsRow>
      <ui.SettingsRow title="Effective policy" description="What each operation resolves to in this scope.">
        <div style={{ width: "620px", "max-width": "100%", display: "grid", gap: "2px" }}>
          <For each={OP_GROUPS}>
            {(group) => (
              <>
                <div style={{ "font-weight": 600, "margin-top": "6px" }}>{group.title}</div>
                <For each={group.ops}>
                  {(op) => {
                    const row = () => rows().find((item) => item.op === op)!
                    return (
                      <div
                        style={{
                          display: "grid",
                          "grid-template-columns": "minmax(120px, 1fr) 70px minmax(120px, 1fr)",
                          gap: "8px",
                          "font-size": "12px",
                        }}
                      >
                        <span>{op}</span>
                        <span>{EFFECT_LABEL[row().effect]}</span>
                        <span>
                          {row().hardDeny
                            ? "default (never)"
                            : row().matched === undefined
                              ? SOURCE_LABEL[row().source]
                              : `${SOURCE_LABEL[row().source]} (${row().matched})`}
                        </span>
                      </div>
                    )
                  }}
                </For>
              </>
            )}
          </For>
        </div>
      </ui.SettingsRow>
    </ui.SettingsSection>
  )
}
