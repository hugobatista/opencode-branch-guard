import { For, Show, createEffect, createSignal, onCleanup, onMount, type Accessor } from "solid-js"
import { usePlugin } from "@opencode/plugin/gui"
import { createApprovalsClient } from "./approvals-client"
import { ApprovalsDialog } from "./approvals-dialog"
import type { ApprovalStats } from "./approvals"
import { alwaysScopeDescription, approvalCounts, formatWhen } from "./approval-format"
import { createDebugClient, type DebugInfo } from "./debug-client"
import { DebugSection } from "./debug-section"
import { PolicyEditor } from "./policy-editor"
import { PreviewSection } from "./preview-section"
import { RuleEditor } from "./rule-editor"
import { policySummary, ruleLabel, ruleSummary, type AlwaysScope, type PluginSettings, type Policy, type Rule } from "./settings"
import { PLUGIN_VERSION } from "./version"

export type BranchGuardSettingsPageProps = {
  readonly settings: Accessor<PluginSettings>
  readonly error: Accessor<string | undefined>
  readonly save: (next: PluginSettings) => Promise<boolean>
  readonly reset: () => Promise<boolean>
  readonly refresh: () => void
}

type DraftSettings = {
  enabled: boolean
  default: Policy
  branches: Rule[]
  repos: Rule[]
  debug: boolean
  alwaysScope: AlwaysScope
}

function cloneSettings(settings: PluginSettings): DraftSettings {
  return {
    ...settings,
    default: {
      allow: [...settings.default.allow],
      ask: [...settings.default.ask],
      deny: [...settings.default.deny],
    },
    branches: settings.branches.map((rule) => ({ matches: [...rule.matches], overrides: { ...rule.overrides } })),
    repos: settings.repos.map((rule) => ({ matches: [...rule.matches], overrides: { ...rule.overrides } })),
  }
}

export function BranchGuardSettingsPage(props: BranchGuardSettingsPageProps) {
  const plugin = usePlugin()
  const ui = plugin.ui
  const debug = createDebugClient(() => plugin.client)
  const approvals = createApprovalsClient(() => plugin.client)
  const [draft, setDraft] = createSignal<DraftSettings>(cloneSettings(props.settings()))
  const [dirty, setDirty] = createSignal(false)
  const [debugInfo, setDebugInfo] = createSignal<DebugInfo>()
  const [approvalStats, setApprovalStats] = createSignal<ApprovalStats>()
  const [approvalError, setApprovalError] = createSignal<string>()

  const currentDirectory = () => plugin.sessions.current()?.directory

  void debug.info().then(setDebugInfo)

  async function refreshApprovals() {
    try {
      setApprovalStats(await approvals.stats())
      setApprovalError(undefined)
    } catch (cause) {
      setApprovalError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  onMount(() => {
    void refreshApprovals()
  })
  onCleanup(approvals.subscribe(() => void refreshApprovals()))

  // Follow the server while the page has no unsaved edits. A save elsewhere
  // then replaces the draft; an edit in this window is never clobbered.
  createEffect(() => {
    const next = props.settings()
    if (dirty()) return
    setDraft(cloneSettings(next))
  })

  function update(mutate: (next: DraftSettings) => void) {
    const next = cloneSettings(draft())
    mutate(next)
    setDraft(next)
    setDirty(true)
  }

  function removeRule(key: "branches" | "repos", index: number) {
    update((next) => {
      next[key] = next[key].filter((_, itemIndex) => itemIndex !== index)
    })
  }

  function moveRule(index: number, delta: number) {
    update((next) => {
      const target = index + delta
      if (target < 0 || target >= next.branches.length) return
      const [item] = next.branches.splice(index, 1)
      if (item !== undefined) next.branches.splice(target, 0, item)
    })
  }

  function openDefaultEditor() {
    plugin.dialogs.open(
      (dialog) => (
        <PolicyEditor
          initial={draft().default}
          onSave={(policy) => {
            update((next) => {
              next.default = policy
            })
            dialog.close()
          }}
          onClose={dialog.close}
        />
      ),
    )
  }

  function openRuleEditor(key: "branches" | "repos", index?: number) {
    const initial: Rule = index === undefined
      ? { matches: [], overrides: {} }
      : draft()[key][index]!
    const takenPaths = key === "repos"
      ? draft().repos
          .filter((_, itemIndex) => itemIndex !== index)
          .map((rule) => rule.matches[0])
          .filter((path): path is string => path !== undefined)
      : undefined

    plugin.dialogs.open(
      (dialog) => (
        <RuleEditor
          kind={key}
          initial={initial}
          index={index}
          defaultPolicy={draft().default}
          branchRules={draft().branches}
          takenPaths={takenPaths}
          currentDirectory={currentDirectory()}
          onSave={(rule) => {
            update((next) => {
              const list = [...next[key]]
              if (index === undefined) list.push(rule)
              else list[index] = rule
              next[key] = list
            })
            dialog.close()
          }}
          onRemove={index === undefined ? undefined : () => {
            removeRule(key, index)
            dialog.close()
          }}
          onClose={dialog.close}
        />
      ),
    )
  }

  function discard() {
    setDraft(cloneSettings(props.settings()))
    setDirty(false)
  }

  async function save() {
    const saved = await props.save({
      ...draft(),
      enabled: props.settings().enabled,
      debug: props.settings().debug,
      alwaysScope: props.settings().alwaysScope,
    })
    if (saved) setDirty(false)
  }

  function openApprovals() {
    plugin.dialogs.open((dialog) => (
      <ApprovalsDialog
        scope={props.settings().alwaysScope}
        close={dialog.close}
        onChanged={() => void refreshApprovals()}
      />
    ))
  }

  async function purgeApprovals() {
    const total = approvalStats()?.entries ?? 0
    const confirmed = await plugin.dialogs.confirm({
      title: `Purge all ${total} approvals?`,
      description:
        "This removes Branch Guard's approval mirror across every project and session. The host's own saved rules are not changed. This cannot be undone.",
      confirm: "Purge all",
      danger: true,
    })
    if (!confirmed) return
    try {
      await approvals.purge()
      await refreshApprovals()
      plugin.toast.show({ title: "Branch Guard", description: "All approvals purged.", variant: "success" })
    } catch (cause) {
      setApprovalError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  async function reset() {
    const confirmed = await plugin.dialogs.confirm({
      title: "Reset Branch Guard settings?",
      description:
        "The stored policy is removed. Every git mutation is denied until you configure a new policy. Stored approvals are kept.",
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
      description="Default → branch → repository. An operation without an override inherits the next layer; a Never in the default policy cannot be overridden. Settings are shared by every TUI and Desktop window."
      actions={props.settings().enabled ? (
        <div style={{ display: "flex", gap: "6px", "align-items": "center" }}>
          <ui.Button size="small" variant="ghost" disabled={!dirty()} onClick={discard}>
            Discard
          </ui.Button>
          <ui.Button size="small" disabled={!dirty()} onClick={() => void save()}>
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
        <ui.SettingsSection title="Default policy">
          <ui.SettingsRow
            id="branch-guard-default"
            title="Default policy"
            description={`${policySummary(draft().default)}. Not set denies the operation unless a rule allows it; Never is a hard deny.`}
          >
            <ui.Button size="small" onClick={openDefaultEditor}>
              Edit
            </ui.Button>
          </ui.SettingsRow>
        </ui.SettingsSection>

        <RuleSection
          kind="branches"
          title="Branch rules"
          description="Later rules override earlier ones for the operations they set. Use Up/Down to change the order. A branch may appear in several rules."
          addLabel="Add branch rule"
          emptyLabel="No branch rules"
          rules={draft().branches}
          onEdit={(index) => openRuleEditor("branches", index)}
          onRemove={(index) => removeRule("branches", index)}
          onMove={moveRule}
          onAdd={() => openRuleEditor("branches")}
        />
        <RuleSection
          kind="repos"
          title="Repository rules"
          description="Each rule matches one exact session directory. Repository rules apply after every matching branch rule."
          addLabel="Add repository rule"
          emptyLabel="No repository rules"
          rules={draft().repos}
          onEdit={(index) => openRuleEditor("repos", index)}
          onRemove={(index) => removeRule("repos", index)}
          onAdd={() => openRuleEditor("repos")}
        />

        <ui.SettingsSection title="Approvals">
          <ui.SettingsRow
            id="branch-guard-always-scope"
            title="Always scope"
            description={alwaysScopeDescription(props.settings().alwaysScope)}
          >
            <ui.Select
              label="Always scope"
              value={props.settings().alwaysScope}
              onChange={(value: AlwaysScope) => {
                void props.save({ ...props.settings(), alwaysScope: value })
              }}
              options={[
                { value: "none", label: "Ignore in Branch Guard" },
                { value: "project", label: "Apply to this project" },
                { value: "session", label: "Apply to this session" },
              ]}
            />
          </ui.SettingsRow>
          <ui.SettingsRow
            id="branch-guard-approvals"
            title="Stored approvals"
            description={
              <div>
                <div>
                  {approvalCounts(approvalStats())}
                  {props.settings().alwaysScope === "none" ? " · not in use" : ""}
                </div>
                <Show when={approvalStats()?.lastUsedAt !== undefined}>
                  <div>{`Last used ${formatWhen(approvalStats()!.lastUsedAt)}`}</div>
                </Show>
                <Show when={approvalError()}>{(value) => <div>{value()}</div>}</Show>
              </div>
            }
          >
            <div style={{ display: "flex", gap: "6px", "align-items": "center" }}>
              <ui.Button size="small" variant="ghost" onClick={openApprovals}>
                Manage…
              </ui.Button>
              <ui.Button
                size="small"
                variant="danger"
                disabled={(approvalStats()?.entries ?? 0) === 0}
                onClick={() => void purgeApprovals()}
              >
                Purge all…
              </ui.Button>
            </div>
          </ui.SettingsRow>
        </ui.SettingsSection>

        <PreviewSection settings={draft} currentDirectory={currentDirectory} />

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
      </Show>
      <AboutSection />
    </ui.SettingsLayout>
  )
}

function RuleSection(props: {
  readonly kind: "branches" | "repos"
  readonly title: string
  readonly description: string
  readonly addLabel: string
  readonly emptyLabel: string
  readonly rules: readonly Rule[]
  readonly onEdit: (index: number) => void
  readonly onRemove: (index: number) => void
  readonly onMove?: (index: number, delta: number) => void
  readonly onAdd: () => void
}) {
  const ui = usePlugin().ui
  const canMove = () => props.kind === "branches" && props.onMove !== undefined
  return (
    <ui.SettingsSection title={props.title}>
      <ui.SettingsRow title="Rules" description={props.description} />
      <Show when={props.rules.length === 0}>
        <ui.SettingsRow title={props.emptyLabel} description="Add a rule to override the default policy for this scope." />
      </Show>
      <For each={props.rules}>
        {(rule, index) => (
          <ui.SettingsRow title={ruleLabel(rule, props.kind)} description={ruleSummary(rule)}>
            <div style={{ display: "flex", gap: "6px", "align-items": "center" }}>
              <Show when={canMove()}>
                <ui.Button
                  size="small"
                  variant="ghost"
                  disabled={index() === 0}
                  onClick={() => props.onMove?.(index(), -1)}
                >
                  Up
                </ui.Button>
                <ui.Button
                  size="small"
                  variant="ghost"
                  disabled={index() === props.rules.length - 1}
                  onClick={() => props.onMove?.(index(), 1)}
                >
                  Down
                </ui.Button>
              </Show>
              <ui.Button size="small" variant="ghost" onClick={() => props.onEdit(index())}>
                Edit
              </ui.Button>
              <ui.Button size="small" variant="danger" onClick={() => props.onRemove(index())}>
                Remove
              </ui.Button>
            </div>
          </ui.SettingsRow>
        )}
      </For>
      <ui.SettingsRow title={props.addLabel}>
        <ui.Button size="small" icon="plus" onClick={props.onAdd}>
          Add rule
        </ui.Button>
      </ui.SettingsRow>
    </ui.SettingsSection>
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
