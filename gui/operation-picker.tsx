import type { GitOp } from "./lib/core"
import { OP_GROUPS } from "./lib/settings"

export type OperationOption = {
  readonly value: string
  readonly label: string
}

export function OperationPicker(props: {
  readonly search: string
  readonly searchEditor: Editor
  readonly options: (op: GitOp) => readonly OperationOption[]
  readonly value: (op: GitOp) => string
  readonly onChange: (op: GitOp, value: string) => void
}) {
  const query = props.search.trim().toLowerCase()
  const groups = OP_GROUPS.map((group) => ({
    ...group,
    ops: group.ops.filter((op) => query === "" || op.includes(query)),
  })).filter((group) => group.ops.length > 0)

  return (
    <col w="full" gap={8}>
      <field
        w="full"
        editor={props.searchEditor}
        label="Filter operations"
        placeholder="Filter operations"
      />
      <col w="full" gap={2}>
        {groups.map((group) => (
          <col key={group.title} w="full" gap={2}>
            <text size={13} weight="semibold" mt={6}>
              {group.title}
            </text>
            {group.ops.map((op) => (
              <row key={op} w="full" gap={8} align="center">
                <text w={160} size={13}>
                  {op}
                </text>
                <box grow={1}>
                  <select
                    w="full"
                    label={`${op} effect`}
                    value={props.value(op)}
                    options={props.options(op).map((option) => ({
                      value: option.value,
                      label: option.label,
                    }))}
                    onChange={(event) => {
                      if (typeof event.value === "string") {
                        props.onChange(op, event.value)
                      }
                    }}
                  />
                </box>
              </row>
            ))}
          </col>
        ))}
        {groups.length === 0 ? (
          <text size={13} color="text-weak">
            No operations match.
          </text>
        ) : null}
      </col>
    </col>
  )
}
