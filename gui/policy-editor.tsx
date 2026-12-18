import { defaultSetting, type DefaultSetting, type GitOp } from "./lib/core"
import { setDefaultSetting, type Policy } from "./lib/settings"
import { OperationPicker } from "./operation-picker"

const OPTIONS: ReadonlyArray<{ readonly value: DefaultSetting; readonly label: string }> = [
  { value: "unset", label: "Not set (deny unless a rule allows)" },
  { value: "allow", label: "Allow" },
  { value: "ask", label: "Ask" },
  { value: "never", label: "Never (hard deny)" },
]

export function PolicyEditorView(props: {
  readonly policy: Policy
  readonly search: string
  readonly searchEditor: Editor
  readonly onChange: (op: GitOp, setting: DefaultSetting) => void
  readonly onSave: () => void
  readonly onCancel: () => void
}) {
  return (
    <col w="full" h="full" gap={12}>
      <dialogHeader
        title="Default policy"
        description="Not set denies the operation unless a branch or repository rule allows it. Never is a hard deny that no rule can override."
      />
      <col w="full" grow={1} minH={0} gap={12} scrollY px={16} pt={8} pb={8}>
        <OperationPicker
          search={props.search}
          searchEditor={props.searchEditor}
          options={() => OPTIONS}
          value={(op) => defaultSetting(props.policy, op)}
          onChange={(op, setting) => props.onChange(op, setting as DefaultSetting)}
        />
      </col>
      <row w="full" gap={6} justify="end" px={16} pb={16}>
        <button size="small" variant="ghost" text="Cancel" onPress={props.onCancel} />
        <button size="small" variant="contrast" text="Save policy" onPress={props.onSave} />
      </row>
    </col>
  )
}

export function applyDefaultSetting(policy: Policy, op: GitOp, setting: DefaultSetting): Policy {
  return setDefaultSetting(policy, op, setting)
}
