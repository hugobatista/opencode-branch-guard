import { resolveEffect, type Effect, type GitOp } from "./lib/core"
import {
  EFFECT_LABEL,
  allOverrides,
  branchRulesConfig,
  repositoryPathError,
  type Policy,
  type Rule,
} from "./lib/settings"
import { OperationPicker } from "./operation-picker"

function opOptions(inherited: { effect: Effect; hardDeny: boolean }) {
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

export function ruleErrors(props: {
  readonly kind: "branches" | "repos"
  readonly matches: readonly string[]
  readonly takenPaths: readonly string[] | undefined
}): { readonly branches: string | undefined; readonly path: string | undefined } {
  const clean = props.matches.map((match) => match.trim()).filter((match) => match !== "")
  let branches: string | undefined
  if (clean.length === 0) branches = "Add at least one branch."
  else if (new Set(clean).size !== clean.length) branches = "Branch names must be unique inside this rule."
  let path: string | undefined
  if (props.kind === "repos") {
    const value = clean[0]
    if (value === undefined) path = "A path is required."
    else {
      const error = repositoryPathError(value)
      if (error !== undefined) path = error
      else if (props.takenPaths?.includes(value) ?? false) path = "Another repository rule already uses this path."
    }
  }
  return { branches, path }
}

export function RuleEditorView(props: {
  readonly kind: "branches" | "repos"
  readonly matches: readonly string[]
  readonly overrides: Readonly<Partial<Record<GitOp, Effect>>>
  readonly newMatch: string
  readonly addError: string | undefined
  readonly search: string
  readonly previewBranch: string
  readonly pathError: string | undefined
  readonly selectionError: string | undefined
  readonly showPreview: boolean
  readonly currentDirectory: string | undefined
  readonly baseRules: readonly Rule[]
  readonly defaultPolicy: Policy
  readonly pathEditor: Editor
  readonly newMatchEditor: Editor
  readonly previewEditor: Editor
  readonly searchEditor: Editor
  readonly onUseCurrent: () => void
  readonly onAddBranch: () => void
  readonly onRemoveBranch: (index: number) => void
  readonly onSetOverrides: (value: Partial<Record<GitOp, Effect>>) => void
  readonly onEffect: (op: GitOp, value: "inherit" | Effect) => void
  readonly onSave: () => void
  readonly onRemove: (() => void) | undefined
  readonly onCancel: () => void
}) {
  const branchName = props.previewBranch.trim() || undefined
  const config = {
    default: props.defaultPolicy,
    branches: branchRulesConfig(props.baseRules),
  }
  const inherited = (op: GitOp) => resolveEffect(config, branchName, undefined, op)
  const cleanMatches = props.matches.map((match) => match.trim()).filter((match) => match !== "")
  const branchesError = () => {
    if (cleanMatches.length === 0) return "Add at least one branch."
    if (new Set(cleanMatches).size !== cleanMatches.length) {
      return "Branch names must be unique inside this rule."
    }
    return undefined
  }
  const footerError =
    props.addError ??
    (props.kind === "branches" ? branchesError() : props.pathError)

  return (
    <col w="full" h="full" gap={12}>
      <dialogHeader
        title={props.kind === "branches" ? "Edit branch rule" : "Edit repository rule"}
        description={
          props.kind === "branches"
            ? "Overrides apply to every branch listed. Unset operations inherit the earlier rules. A default Never cannot be overridden."
            : "Overrides apply to this exact session directory, after every matching branch rule. Unset operations inherit the branch chain. A default Never cannot be overridden."
        }
      />
      <col w="full" grow={1} minH={0} gap={12} scrollY px={16} pt={8} pb={8}>
      {props.kind === "repos" ? (
        <settingsList key="branch-guard-rule-repository" title="Repository">
          <settingsRow
            id="branch-guard-rule-path"
            title="Path"
            description="The exact session directory this rule applies to. A worktree has its own path."
          >
            <row gap={6} align="center">
              <box grow={1} minW={260}>
                <field
                  w="full"
                  editor={props.pathEditor}
                  label="Repository path"
                  invalid={props.pathError !== undefined}
                  placeholder="/absolute/repository/path"
                />
              </box>
              {props.currentDirectory !== undefined ? (
                <button
                  size="small"
                  variant="ghost"
                  text="Use current"
                  onPress={props.onUseCurrent}
                />
              ) : null}
            </row>
          </settingsRow>
        </settingsList>
      ) : (
        <settingsList key="branch-guard-rule-branches" title="Branches">
          {props.matches.map((match, index) => (
            <settingsRow
              key={`${match}-${index}`}
              id={`branch-guard-rule-branch-${index}`}
              title={match}
            >
              <button
                size="small"
                variant="danger"
                text="Remove"
                onPress={() => props.onRemoveBranch(index)}
              />
            </settingsRow>
          ))}
          <settingsRow
            id="branch-guard-rule-add-branch"
            title="Add branch"
            description="The exact branch name to add."
          >
            <row gap={6} align="center">
              <box grow={1} minW={240}>
                <field
                  w="full"
                  editor={props.newMatchEditor}
                  label="New branch name"
                  placeholder="main"
                />
              </box>
              <button
                size="small"
                text="Add"
                disabled={props.newMatch.trim() === ""}
                onPress={props.onAddBranch}
              />
            </row>
          </settingsRow>
        </settingsList>
      )}

      {footerError !== undefined ? (
        <text size={12} color="status-danger">
          {footerError}
        </text>
      ) : null}

      {props.showPreview ? (
        <settingsList key="branch-guard-rule-preview-list" title="Preview">
          <settingsRow
            id="branch-guard-rule-preview"
            title="Preview branch"
            description={`Only changes the inherited values shown below. It does not change the ${
              props.kind === "branches" ? "branches above" : "repository path"
            }.`}
          >
            <box w={260}>
              <field
                w="full"
                editor={props.previewEditor}
                label="Preview branch"
                placeholder="main"
              />
            </box>
          </settingsRow>
        </settingsList>
      ) : null}

      <col w="full" gap={6}>
        <text size={13} weight="semibold">
          Operations
        </text>
        <row gap={6}>
          <button
            size="small"
            variant="ghost"
            text="Inherit all"
            onPress={() => props.onSetOverrides({})}
          />
          <button
            size="small"
            variant="ghost"
            text="Deny all"
            onPress={() => props.onSetOverrides(allOverrides("deny"))}
          />
        </row>
        <OperationPicker
          search={props.search}
          searchEditor={props.searchEditor}
          options={(op) => opOptions(inherited(op))}
          value={(op) => {
            if (inherited(op).hardDeny) {
              return props.overrides[op] === "deny" ? "deny" : "inherit"
            }
            return props.overrides[op] ?? "inherit"
          }}
          onChange={(op, next) => props.onEffect(op, next as "inherit" | Effect)}
        />
      </col>
      </col>

      <row w="full" gap={6} justify="between" align="center" px={16} pb={16}>
        <row gap={6}>
          {props.onRemove !== undefined ? (
            <button
              size="small"
              variant="danger"
              text="Remove rule"
              onPress={props.onRemove}
            />
          ) : null}
        </row>
        <row gap={6}>
          <button size="small" variant="ghost" text="Cancel" onPress={props.onCancel} />
          <button
            size="small"
            variant="contrast"
            text="Save rule"
            disabled={props.selectionError !== undefined}
            onPress={props.onSave}
          />
        </row>
      </row>
    </col>
  )
}

