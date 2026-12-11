import { For, createMemo } from "solid-js"
import { usePlugin } from "@opencode/plugin/gui"
import type { GitOp } from "./core"
import { OP_GROUPS } from "./settings"

/** The grouped, searchable operation list shared by both Desktop editors. */
export function OperationPicker<T extends string>(props: {
  readonly search: string
  readonly onSearch: (value: string) => void
  readonly options: (op: GitOp) => readonly { value: T; label: string }[]
  readonly value: (op: GitOp) => T
  readonly onChange: (op: GitOp, value: T) => void
}) {
  const ui = usePlugin().ui
  const groups = createMemo(() => {
    const query = props.search.trim().toLowerCase()
    return OP_GROUPS.map((group) => ({
      ...group,
      ops: group.ops.filter((op) => query === "" || op.includes(query)),
    })).filter((group) => group.ops.length > 0)
  })

  return (
    <div style={{ display: "grid", gap: "8px" }}>
      <ui.TextInput
        label="Filter operations"
        type="search"
        value={props.search}
        placeholder="Filter operations"
        onInput={(value) => props.onSearch(value)}
      />
      <div style={{ display: "grid", gap: "2px" }}>
        <For each={groups()}>
          {(group) => (
            <>
              <div style={{ "font-weight": 600, "margin-top": "6px" }}>{group.title}</div>
              <For each={group.ops}>
                {(op) => (
                  <div
                    style={{
                      display: "grid",
                      "grid-template-columns": "minmax(120px, 1fr) 260px",
                      gap: "8px",
                      "align-items": "center",
                    }}
                  >
                    <span>{op}</span>
                    <ui.Select
                      label={`${op} effect`}
                      options={props.options(op)}
                      value={props.value(op)}
                      onChange={(next) => props.onChange(op, next)}
                    />
                  </div>
                )}
              </For>
            </>
          )}
        </For>
      </div>
    </div>
  )
}
