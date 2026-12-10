import { For, Index, Show, createEffect, createMemo, createSignal, type Accessor } from "solid-js"
import { usePlugin } from "@opencode/plugin/gui"
import { createDebugClient, type DebugInfo } from "./debug-client"
import { DebugSection } from "./debug-section"
import { parseOps, OPS_HELP, type PluginSettings, type Rule } from "./settings"
import { PLUGIN_VERSION } from "./version"

export type BranchGuardSettingsPageProps = {
  readonly settings: Accessor<PluginSettings>
  readonly error: Accessor<string | undefined>
  readonly save: (next: PluginSettings) => Promise<boolean>
  readonly reset: () => Promise<boolean>
  readonly refresh: () => void
}

type DraftRule = {
  match: string
  allow: string
  ask: string
  deny: string
}

type Draft = {
  defaultAllow: string
  defaultAsk: string
  defaultDeny: string
  branches: DraftRule[]
  repos: DraftRule[]
}

type Validation = {
  readonly errors: string[]
  readonly invalid: ReadonlySet<string>
  readonly value?: PluginSettings
}

function draftOf(settings: PluginSettings): Draft {
  const rule = (value: Rule): DraftRule => ({
    match: value.match,
    allow: value.allow.join(", "),
    ask: value.ask.join(", "),
    deny: value.deny.join(", "),
  })
  return {
    defaultAllow: settings.default.allow.join(", "),
    defaultAsk: settings.default.ask.join(", "),
    defaultDeny: settings.default.deny.join(", "),
    branches: settings.branches.map(rule),
    repos: settings.repos.map(rule),
  }
}

function cloneDraft(value: Draft): Draft {
  return {
    ...value,
    branches: value.branches.map((rule) => ({ ...rule })),
    repos: value.repos.map((rule) => ({ ...rule })),
  }
}

function parseField(
  text: string,
  label: string,
  key: string,
  errors: string[],
  invalid: Set<string>,
): string[] {
  const parsed = parseOps(text)
  if (parsed.invalid.length > 0) {
    errors.push(`${label}: not a known git operation: ${parsed.invalid.join(", ")}.`)
    invalid.add(key)
  }
  return parsed.ops
}

function parseRules(
  rules: readonly DraftRule[],
  label: "Branch" | "Repository",
  key: "branches" | "repos",
  errors: string[],
  invalid: Set<string>,
): Rule[] {
  const seen = new Set<string>()
  const parsed: Rule[] = []

  rules.forEach((rule, index) => {
    const match = rule.match.trim()
    if (match === "") {
      errors.push(`${label} rule ${index + 1}: a name is required.`)
      invalid.add(`${key}-${index}-match`)
    } else if (seen.has(match)) {
      errors.push(`${label} rule ${index + 1}: duplicate name ${match}.`)
      invalid.add(`${key}-${index}-match`)
    } else {
      seen.add(match)
    }

    const allow = parseField(rule.allow, `${label} rule ${index + 1} allow`, `${key}-${index}-allow`, errors, invalid)
    const ask = parseField(rule.ask, `${label} rule ${index + 1} ask`, `${key}-${index}-ask`, errors, invalid)
    const deny = parseField(rule.deny, `${label} rule ${index + 1} deny`, `${key}-${index}-deny`, errors, invalid)
    if (match !== "") parsed.push({ match, allow, ask, deny })
  })

  return parsed
}

function validate(draft: Draft): Validation {
  const errors: string[] = []
  const invalid = new Set<string>()

  const allow = parseField(draft.defaultAllow, "Default allow", "default-allow", errors, invalid)
  const ask = parseField(draft.defaultAsk, "Default ask", "default-ask", errors, invalid)
  const deny = parseField(draft.defaultDeny, "Default deny", "default-deny", errors, invalid)
  const branches = parseRules(draft.branches, "Branch", "branches", errors, invalid)
  const repos = parseRules(draft.repos, "Repository", "repos", errors, invalid)

  if (errors.length > 0) return { errors, invalid }
  return { errors, invalid, value: { enabled: true, default: { allow, ask, deny }, branches, repos, debug: false } }
}

const blankRule = (): DraftRule => ({ match: "", allow: "", ask: "", deny: "" })

export function BranchGuardSettingsPage(props: BranchGuardSettingsPageProps) {
  const plugin = usePlugin()
  const ui = plugin.ui
  const debug = createDebugClient(() => plugin.client)
  const [draft, setDraft] = createSignal<Draft>(draftOf(props.settings()))
  const [dirty, setDirty] = createSignal(false)
  const [debugInfo, setDebugInfo] = createSignal<DebugInfo>()
  const check = createMemo(() => validate(draft()))

  void debug.info().then(setDebugInfo)

  // Follow the server while the page has no unsaved edits. A TUI save then
  // replaces the draft; an edit in this window is never clobbered.
  createEffect(() => {
    const next = props.settings()
    if (dirty()) return
    setDraft(draftOf(next))
  })

  function update(mutate: (next: Draft) => void) {
    const next = cloneDraft(draft())
    mutate(next)
    setDraft(next)
    setDirty(true)
  }

  function patchPolicy(key: "allow" | "ask" | "deny", value: string) {
    update((next) => {
      next[key === "allow" ? "defaultAllow" : key === "ask" ? "defaultAsk" : "defaultDeny"] = value
    })
  }

  function patchRule(key: "branches" | "repos", index: number, field: keyof DraftRule, value: string) {
    update((next) => {
      const rule = next[key][index]
      if (rule !== undefined) rule[field] = value
    })
  }

  function removeRule(key: "branches" | "repos", index: number) {
    update((next) => {
      next[key] = next[key].filter((_, itemIndex) => itemIndex !== index)
    })
  }

  function addRule(key: "branches" | "repos") {
    update((next) => {
      next[key] = [...next[key], blankRule()]
    })
  }

  function discard() {
    setDraft(draftOf(props.settings()))
    setDirty(false)
  }

  async function save() {
    const result = check()
    if (result.value === undefined) return
    const saved = await props.save({
      ...result.value,
      enabled: props.settings().enabled,
      debug: props.settings().debug,
    })
    if (saved) setDirty(false)
  }

  async function reset() {
    const confirmed = await plugin.dialogs.confirm({
      title: "Reset Branch Guard settings?",
      description: "The stored policy is removed. Every git mutation is denied until you configure a new policy.",
      confirm: "Reset",
      danger: true,
    })
    if (!confirmed) return
    const saved = await props.reset()
    if (saved) setDirty(false)
  }

  return (
    <ui.SettingsLayout
      title="Branch Guard"
      description="Settings are stored on the server and shared by the TUI and Desktop. Changes apply live. The default policy applies everywhere; a branch or repository rule replaces its allow and ask lists and unions its deny list."
      actions={props.settings().enabled ? (
        <div style={{ display: "flex", gap: "6px", "align-items": "center" }}>
          <ui.Button size="small" variant="ghost" disabled={!dirty()} onClick={discard}>
            Discard
          </ui.Button>
          <ui.Button size="small" disabled={!dirty() || check().value === undefined} onClick={() => void save()}>
            Save changes
          </ui.Button>
        </div>
      ) : undefined}
    >
      <ConnectionSection error={props.error} refresh={props.refresh} />
      <ui.SettingsSection title="General">
        <ui.SettingsRow
          id="branch-guard-enabled"
          title="Enabled"
          description="Enforce the policy. Off lets the host's own permissions decide."
        >
          <ui.Switch
            label="Enabled"
            hideLabel
            checked={props.settings().enabled}
            onChange={(enabled) => void props.save({ ...props.settings(), enabled })}
          />
        </ui.SettingsRow>
      </ui.SettingsSection>
      <Show when={props.settings().enabled}>
        <>
      <ProblemsSection errors={check().errors} />
      <ui.SettingsSection title="Default policy">
        <PolicyRows
          allow={draft().defaultAllow}
          ask={draft().defaultAsk}
          deny={draft().defaultDeny}
          invalidAllow={check().invalid.has("default-allow")}
          invalidAsk={check().invalid.has("default-ask")}
          invalidDeny={check().invalid.has("default-deny")}
          idPrefix="default"
          onChange={patchPolicy}
        />
      </ui.SettingsSection>
      <RulesSection
        ruleKey="branches"
        title="Branch rules"
        description="A rule replaces the default allow and ask lists for its branch and unions its deny list with the default deny. An empty list means no operation is allowed by that list."
        nameLabel="Branch name"
        rules={draft().branches}
        invalid={check().invalid}
        onChange={patchRule}
        onRemove={removeRule}
        onAdd={addRule}
      />
      <RulesSection
        ruleKey="repos"
        title="Repository rules"
        description="A rule replaces the default allow and ask lists for its repository directory and unions its deny list with the default deny. It wins over a branch rule."
        nameLabel="Repository path"
        rules={draft().repos}
        invalid={check().invalid}
        onChange={patchRule}
        onRemove={removeRule}
        onAdd={addRule}
      />
      <DebugSection
        debug={() => props.settings().debug}
        onToggle={(enabled) => {
          void props.save({ ...props.settings(), debug: enabled })
        }}
        info={debugInfo}
        onClear={async () => {
          await debug.clear()
          setDebugInfo(await debug.info())
        }}
      />
      <ResetSection reset={reset} />
        </>
      </Show>
      <AboutSection />
    </ui.SettingsLayout>
  )
}

function ConnectionSection(props: {
  readonly error: Accessor<string | undefined>
  readonly refresh: () => void
}) {
  const ui = usePlugin().ui
  return (
    <Show when={props.error()}>
      {(message) => (
        <ui.SettingsSection title="Connection">
          <ui.SettingsRow title="Server unavailable" description={message()}>
            <ui.Button size="small" onClick={props.refresh}>
              Retry
            </ui.Button>
          </ui.SettingsRow>
        </ui.SettingsSection>
      )}
    </Show>
  )
}

function ProblemsSection(props: { readonly errors: readonly string[] }) {
  const ui = usePlugin().ui
  return (
    <Show when={props.errors.length > 0}>
      <ui.SettingsSection title="Problems">
        <For each={props.errors}>{(message) => <ui.SettingsRow title={message} />}</For>
      </ui.SettingsSection>
    </Show>
  )
}

function PolicyRows(props: {
  readonly allow: string
  readonly ask: string
  readonly deny: string
  readonly invalidAllow: boolean
  readonly invalidAsk: boolean
  readonly invalidDeny: boolean
  readonly idPrefix: string
  readonly onChange: (key: "allow" | "ask" | "deny", value: string) => void
}) {
  return (
    <>
      <PolicyRow
        id={`${props.idPrefix}-allow`}
        title="Allowed operations"
        value={props.allow}
        invalid={props.invalidAllow}
        placeholder="commit, push"
        onChange={(value) => props.onChange("allow", value)}
      />
      <PolicyRow
        id={`${props.idPrefix}-ask`}
        title="Ask operations"
        value={props.ask}
        invalid={props.invalidAsk}
        placeholder="merge, rebase"
        onChange={(value) => props.onChange("ask", value)}
      />
      <PolicyRow
        id={`${props.idPrefix}-deny`}
        title="Denied operations"
        value={props.deny}
        invalid={props.invalidDeny}
        placeholder="push"
        onChange={(value) => props.onChange("deny", value)}
      />
    </>
  )
}

function PolicyRow(props: {
  readonly id: string
  readonly title: string
  readonly value: string
  readonly invalid: boolean
  readonly placeholder: string
  readonly onChange: (value: string) => void
}) {
  const ui = usePlugin().ui
  return (
    <ui.SettingsRow id={props.id} title={props.title} description={OPS_HELP}>
      <div style={{ width: "420px", "max-width": "100%" }}>
        <ui.TextInput
          label={props.title}
          value={props.value}
          invalid={props.invalid}
          placeholder={props.placeholder}
          onInput={props.onChange}
        />
      </div>
    </ui.SettingsRow>
  )
}

function RulesSection(props: {
  readonly ruleKey: "branches" | "repos"
  readonly title: string
  readonly description: string
  readonly nameLabel: string
  readonly rules: readonly DraftRule[]
  readonly invalid: ReadonlySet<string>
  readonly onChange: (
    key: "branches" | "repos",
    index: number,
    field: keyof DraftRule,
    value: string,
  ) => void
  readonly onRemove: (key: "branches" | "repos", index: number) => void
  readonly onAdd: (key: "branches" | "repos") => void
}) {
  const ui = usePlugin().ui
  const [open, setOpen] = createSignal(false)
  const countLabel = () => {
    const count = props.rules.length
    if (count === 0) return "Configure"
    return `Edit ${count} rule${count === 1 ? "" : "s"}`
  }

  return (
    <ui.SettingsSection title={props.title}>
      <ui.SettingsRow id={`${props.ruleKey}-summary`} title="Rules" description={props.description}>
        <ui.Button size="small" variant="ghost" onClick={() => setOpen((value) => !value)}>
          {open() ? "Hide rules" : countLabel()}
        </ui.Button>
      </ui.SettingsRow>
      <Show when={open()}>
        <Index each={props.rules}>
          {(rule, index) => (
            <RuleRow
              ruleKey={props.ruleKey}
              index={index}
              rule={rule()}
              nameLabel={props.nameLabel}
              invalid={props.invalid}
              onChange={props.onChange}
              onRemove={props.onRemove}
            />
          )}
        </Index>
        <ui.SettingsRow
          id={`${props.ruleKey}-add`}
          title={`Add ${props.ruleKey === "branches" ? "branch" : "repository"} rule`}
        >
          <ui.Button size="small" icon="plus" onClick={() => props.onAdd(props.ruleKey)}>
            Add rule
          </ui.Button>
        </ui.SettingsRow>
      </Show>
    </ui.SettingsSection>
  )
}

function RuleRow(props: {
  readonly ruleKey: "branches" | "repos"
  readonly index: number
  readonly rule: DraftRule
  readonly nameLabel: string
  readonly invalid: ReadonlySet<string>
  readonly onChange: (
    key: "branches" | "repos",
    index: number,
    field: keyof DraftRule,
    value: string,
  ) => void
  readonly onRemove: (key: "branches" | "repos", index: number) => void
}) {
  const ui = usePlugin().ui
  const field = (name: keyof DraftRule) => `${props.ruleKey}-${props.index}-${name}`
  const invalid = (name: keyof DraftRule) => props.invalid.has(field(name))

  return (
    <ui.SettingsRow
      id={`${props.ruleKey}-${props.index}`}
      title={`${props.nameLabel} ${props.index + 1}`}
      description="Name, allow, ask and deny for this rule."
    >
      <div style={{ display: "grid", gap: "6px", width: "560px", "max-width": "100%" }}>
        <ui.TextInput
          label={`${props.nameLabel} ${props.index + 1}`}
          value={props.rule.match}
          invalid={invalid("match")}
          placeholder={props.ruleKey === "branches" ? "main" : "/absolute/repository/path"}
          onInput={(value) => props.onChange(props.ruleKey, props.index, "match", value)}
        />
        <div style={{ display: "grid", "grid-template-columns": "repeat(3, minmax(0, 1fr))", gap: "6px" }}>
          <ui.TextInput
            label="Allowed operations"
            value={props.rule.allow}
            invalid={invalid("allow")}
            placeholder="commit, push"
            onInput={(value) => props.onChange(props.ruleKey, props.index, "allow", value)}
          />
          <ui.TextInput
            label="Ask operations"
            value={props.rule.ask}
            invalid={invalid("ask")}
            placeholder="merge"
            onInput={(value) => props.onChange(props.ruleKey, props.index, "ask", value)}
          />
          <ui.TextInput
            label="Denied operations"
            value={props.rule.deny}
            invalid={invalid("deny")}
            placeholder="push"
            onInput={(value) => props.onChange(props.ruleKey, props.index, "deny", value)}
          />
        </div>
        <div>
          <ui.Button size="small" variant="danger" onClick={() => props.onRemove(props.ruleKey, props.index)}>
            Remove
          </ui.Button>
        </div>
      </div>
    </ui.SettingsRow>
  )
}

function AboutSection() {
  const ui = usePlugin().ui
  return (
    <ui.SettingsSection title="About">
      <ui.SettingsRow id="branch-guard-version" title="Version" description="Installed Branch Guard plugin version.">
        <span>{`v${PLUGIN_VERSION}`}</span>
      </ui.SettingsRow>
    </ui.SettingsSection>
  )
}

function ResetSection(props: { readonly reset: () => void }) {
  const ui = usePlugin().ui
  return (
    <ui.SettingsSection title="Reset">
      <ui.SettingsRow
        id="branch-guard-reset"
        title="Reset settings"
        description="Restore the built-in settings. Every git mutation is denied until you configure a policy."
      >
        <ui.Button size="small" onClick={() => void props.reset()}>
          Reset
        </ui.Button>
      </ui.SettingsRow>
    </ui.SettingsSection>
  )
}
