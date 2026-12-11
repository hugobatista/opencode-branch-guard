import { createSignal } from "solid-js"
import { usePlugin } from "@opencode/plugin/gui"
import { defaultSetting, type DefaultSetting } from "./core"
import { OperationPicker } from "./operation-picker"
import { setDefaultSetting, type Policy } from "./settings"

const OPTIONS: ReadonlyArray<{ value: DefaultSetting; label: string }> = [
  { value: "unset", label: "Not set (deny unless a rule allows)" },
  { value: "allow", label: "Allow" },
  { value: "ask", label: "Ask" },
  { value: "never", label: "Never (hard deny)" },
]

export function PolicyEditor(props: {
  readonly initial: Policy
  readonly onSave: (policy: Policy) => void
  readonly onClose: () => void
}) {
  const ui = usePlugin().ui
  const [policy, setPolicy] = createSignal<Policy>({
    allow: [...props.initial.allow],
    ask: [...props.initial.ask],
    deny: [...props.initial.deny],
  })
  const [search, setSearch] = createSignal("")

  return (
    <ui.Dialog
      title="Default policy"
      description="Not set denies the operation unless a branch or repository rule allows it. Never is a hard deny that no rule can override."
      size="x-large"
      footer={
        <div style={{ display: "flex", gap: "6px", "justify-content": "flex-end" }}>
          <ui.Button size="small" variant="ghost" onClick={props.onClose}>
            Cancel
          </ui.Button>
          <ui.Button size="small" variant="contrast" onClick={() => props.onSave(policy())}>
            Save policy
          </ui.Button>
        </div>
      }
    >
      <OperationPicker
        search={search()}
        onSearch={(value) => setSearch(value)}
        options={() => OPTIONS}
        value={(op) => defaultSetting(policy(), op)}
        onChange={(op, setting) => setPolicy(setDefaultSetting(policy(), op, setting))}
      />
    </ui.Dialog>
  )
}
