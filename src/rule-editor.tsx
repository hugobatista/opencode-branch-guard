import { For, Show, createMemo, createSignal, type Accessor } from "solid-js"
import { usePlugin } from "@opencode/plugin/gui"
import { OPS, resolveEffect, type Effect, type GitOp } from "./core"
import { OperationPicker } from "./operation-picker"
import {
  EFFECT_LABEL,
  allOverrides,
  branchRulesConfig,
  repositoryPathError,
  type Policy,
  type Rule,
} from "./settings"

function opOptions(
  inherited: { effect: Effect; hardDeny: boolean },
): ReadonlyArray<{ value: "inherit" | Effect; label: string }> {
  if (inherited.hardDeny) {
    return [
      { value: "inherit", label: "Never (default policy)" },
      { value: "deny", label: "Deny" },
    ]
  }
  return [
    { value: "inherit", label: `Default (${EFFECT_LABEL[inherited.effect]})` },
    { value: "allow", label: "Allow" },
    { value: "ask", label: "Ask" },
    { value: "deny", label: "Deny" },
  ]
}

export function RuleEditor(props: {
  readonly kind: "branches" | "repos"
  readonly initial: Rule
  readonly index?: number
  readonly defaultPolicy: Policy
  readonly branchRules: readonly Rule[]
  readonly takenPaths?: readonly string[]
  readonly currentDirectory?: string
  readonly onSave: (rule: Rule) => void
  readonly onRemove?: () => void
  readonly onClose: () => void
}) {
  const ui = usePlugin().ui
  const initialMatches = props.kind === "branches" ? props.initial.matches : props.initial.matches.slice(0, 1)
  const [matches, setMatches] = createSignal<string[]>([...initialMatches])
  const [newMatch, setNewMatch] = createSignal("")
  const [addError, setAddError] = createSignal<string>()
  const [overrides, setOverrides] = createSignal<Partial<Record<GitOp, Effect>>>({
    ...props.initial.overrides,
  })
  const [search, setSearch] = createSignal("")
  const [branch, setBranch] = createSignal(
    props.kind === "branches" ? initialMatches[0] ?? "main" : "main",
  )
  const [previewTouched, setPreviewTouched] = createSignal(false)

  // A branch rule inherits from the rules before it; a repository rule
  // inherits from every branch rule.
  const baseRules = createMemo(() => {
    if (props.kind === "repos") return props.branchRules
    const index = props.index ?? props.branchRules.length
    return props.branchRules.slice(0, index)
  })
  const config = createMemo(() => ({
    default: props.defaultPolicy,
    branches: branchRulesConfig(baseRules()),
  }))
  const branchName = () => branch().trim() || undefined
  const inherited = (op: GitOp) => resolveEffect(config(), branchName(), undefined, op)
  const showPreview = () => baseRules().length > 0

  const cleanMatches = () => matches().map((match) => match.trim()).filter((match) => match !== "")
  const branchesError = () => {
    const clean = cleanMatches()
    if (clean.length === 0) return "Add at least one branch."
    if (new Set(clean).size !== clean.length) return "Branch names must be unique inside this rule."
    return undefined
  }
  const pathError = () => {
    const path = cleanMatches()[0]
    if (path === undefined) return "A path is required."
    const error = repositoryPathError(path)
    if (error !== undefined) return error
    if (props.takenPaths?.includes(path) ?? false) {
      return "Another repository rule already uses this path."
    }
    return undefined
  }
  const selectionError = () => (props.kind === "branches" ? branchesError() : pathError())
  const branchFooter = () => addError() ?? branchesError()

  function addBranch() {
    const name = newMatch().trim()
    if (name === "") {
      setAddError("Enter a branch name.")
      return
    }
    if (matches().includes(name)) {
      setAddError(`${name} is already in this rule.`)
      return
    }
    const next = [...matches(), name]
    setMatches(next)
    setNewMatch("")
    setAddError(undefined)
    if (!previewTouched() && next.length === 1) setBranch(name)
  }

  function removeBranch(index: number) {
    const next = matches().filter((_, itemIndex) => itemIndex !== index)
    setMatches(next)
    if (!previewTouched()) setBranch(next[0] ?? "main")
  }

  function setEffect(op: GitOp, value: "inherit" | Effect) {
    setOverrides((current) => {
      const next = { ...current }
      if (value === "inherit") delete next[op]
      else next[op] = value
      return next
    })
  }

  function save() {
    if (selectionError() !== undefined) return
    const clean: Partial<Record<GitOp, Effect>> = {}
    for (const op of OPS) {
      if (inherited(op).hardDeny) continue
      const effect = overrides()[op]
      if (effect !== undefined) clean[op] = effect
    }
    const names = props.kind === "branches" ? cleanMatches() : cleanMatches().slice(0, 1)
    props.onSave({ matches: names, overrides: clean })
  }

  return (
    <ui.Dialog
      title={props.kind === "branches" ? "Edit branch rule" : "Edit repository rule"}
      description={
        props.kind === "branches"
          ? "Overrides apply to every branch listed. Unset operations inherit the earlier rules. A default Never cannot be overridden."
          : "Overrides apply to this exact session directory, after every matching branch rule. Unset operations inherit the branch chain. A default Never cannot be overridden."
      }
      size="x-large"
      footer={
        <div style={{ display: "flex", gap: "6px", "justify-content": "space-between", width: "100%" }}>
          <div>
            <Show when={props.onRemove !== undefined}>
              <ui.Button size="small" variant="danger" onClick={props.onRemove}>
                Remove rule
              </ui.Button>
            </Show>
          </div>
          <div style={{ display: "flex", gap: "6px" }}>
            <ui.Button size="small" variant="ghost" onClick={props.onClose}>
              Cancel
            </ui.Button>
            <ui.Button size="small" variant="contrast" disabled={selectionError() !== undefined} onClick={save}>
              Save rule
            </ui.Button>
          </div>
        </div>
      }
    >
      <div style={{ display: "grid", gap: "12px" }}>
        <Show
          when={props.kind === "branches"}
          fallback={
            <ui.SettingsSection
              title="Repository"
              footer={
                <Show when={pathError()}>
                  {(message: Accessor<string>) => (
                    <span style={{ color: "var(--v2-text-danger, #c33)", "font-size": "12px" }}>{message()}</span>
                  )}
                </Show>
              }
            >
              <ui.SettingsRow
                title="Path"
                description="The exact session directory this rule applies to. A worktree has its own path."
              >
                <div
                  style={{
                    display: "flex",
                    gap: "6px",
                    "align-items": "center",
                    width: "560px",
                    "max-width": "100%",
                  }}
                >
                  <div style={{ flex: "1", "min-width": "0" }}>
                    <ui.TextInput
                      label="Repository path"
                      value={matches()[0] ?? ""}
                      invalid={pathError() !== undefined}
                      placeholder="/absolute/repository/path"
                      onInput={(value) => setMatches([value])}
                    />
                  </div>
                  <Show when={props.currentDirectory !== undefined}>
                    <ui.Button
                      size="small"
                      variant="ghost"
                      onClick={() => setMatches([props.currentDirectory ?? ""])}
                    >
                      Use current
                    </ui.Button>
                  </Show>
                </div>
              </ui.SettingsRow>
            </ui.SettingsSection>
          }
        >
          <ui.SettingsSection
            title="Branches"
            footer={
              <Show when={branchFooter()}>
                {(message: Accessor<string>) => (
                  <span style={{ color: "var(--v2-text-danger, #c33)", "font-size": "12px" }}>{message()}</span>
                )}
              </Show>
            }
          >
            <For each={matches()}>
              {(match, index) => (
                <ui.SettingsRow title={match}>
                  <ui.Button size="small" variant="danger" onClick={() => removeBranch(index())}>
                    Remove
                  </ui.Button>
                </ui.SettingsRow>
              )}
            </For>
            <ui.SettingsRow title="Add branch" description="The exact branch name to add.">
              <div
                style={{
                  display: "flex",
                  gap: "6px",
                  "align-items": "center",
                  width: "460px",
                  "max-width": "100%",
                }}
              >
                <div style={{ flex: "1", "min-width": "0" }}>
                  <ui.TextInput
                    label="New branch name"
                    value={newMatch()}
                    placeholder="main"
                    onInput={(value) => {
                      setNewMatch(value)
                      setAddError(undefined)
                    }}
                    onSubmit={addBranch}
                  />
                </div>
                <ui.Button size="small" disabled={newMatch().trim() === ""} onClick={addBranch}>
                  Add
                </ui.Button>
              </div>
            </ui.SettingsRow>
          </ui.SettingsSection>
        </Show>

        <Show when={showPreview()}>
          <ui.SettingsSection title="Preview">
            <ui.SettingsRow
              title="Preview branch"
              description={`Only changes the inherited values shown below. It does not change the ${
                props.kind === "branches" ? "branches above" : "repository path"
              }.`}
            >
              <div style={{ width: "260px", "max-width": "100%" }}>
                <ui.TextInput
                  label="Preview branch"
                  value={branch()}
                  placeholder="main"
                  onInput={(value) => {
                    setPreviewTouched(true)
                    setBranch(value)
                  }}
                />
              </div>
            </ui.SettingsRow>
          </ui.SettingsSection>
        </Show>

        <div style={{ display: "grid", gap: "6px" }}>
          <div style={{ "font-weight": 600, "font-size": "13px" }}>Operations</div>
          <div style={{ display: "flex", gap: "6px" }}>
            <ui.Button size="small" variant="ghost" onClick={() => setOverrides({})}>
              Inherit all
            </ui.Button>
            <ui.Button size="small" variant="ghost" onClick={() => setOverrides(allOverrides("deny"))}>
              Deny all
            </ui.Button>
          </div>
          <OperationPicker
            search={search()}
            onSearch={(value) => setSearch(value)}
            options={(op) => opOptions(inherited(op))}
            value={(op) => {
              if (inherited(op).hardDeny) return overrides()[op] === "deny" ? "deny" : "inherit"
              return overrides()[op] ?? "inherit"
            }}
            onChange={(op, next) => setEffect(op, next)}
          />
        </div>
      </div>
    </ui.Dialog>
  )
}
