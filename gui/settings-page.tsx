import type { ApprovalStats, AlwaysScope } from "./lib/approvals"
import {
  alwaysScopeDescription,
  approvalCounts,
  formatWhen,
} from "./lib/approval-format"
import type { DebugInfo } from "./lib/format"
import {
  policySummary,
  ruleLabel,
  ruleSummary,
  type Policy,
  type PluginSettings,
  type Rule,
} from "./lib/settings"
import { DebugSectionView } from "./debug-section"
import { PreviewSectionView } from "./preview-section"

export type DraftSettings = {
  enabled: boolean
  default: Policy
  branches: Rule[]
  repos: Rule[]
  debug: boolean
  alwaysScope: AlwaysScope
}

export function cloneSettings(settings: PluginSettings): DraftSettings {
  return {
    ...settings,
    default: {
      allow: [...settings.default.allow],
      ask: [...settings.default.ask],
      deny: [...settings.default.deny],
    },
    branches: settings.branches.map((rule) => ({
      matches: [...rule.matches],
      overrides: { ...rule.overrides },
    })),
    repos: settings.repos.map((rule) => ({
      matches: [...rule.matches],
      overrides: { ...rule.overrides },
    })),
  }
}

function RuleSectionView(props: {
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
  const canMove = props.kind === "branches" && props.onMove !== undefined
  return (
    <settingsList key={`branch-guard-${props.kind}-list`} title={props.title}>
      <settingsRow
        id={`branch-guard-${props.kind}-description`}
        title="Rules"
        description={props.description}
      />
      {props.rules.length === 0 ? (
        <settingsRow
          id={`branch-guard-${props.kind}-empty`}
          title={props.emptyLabel}
          description="Add a rule to override the default policy for this scope."
        />
      ) : null}
      {props.rules.map((rule, index) => (
        <settingsRow
          key={`${props.kind}-${index}`}
          id={`branch-guard-${props.kind}-rule-${index}`}
          title={ruleLabel(rule, props.kind)}
          description={ruleSummary(rule)}
        >
          <row gap={6} align="center">
            {canMove ? (
              <>
                <button
                  size="small"
                  variant="ghost"
                  text="Up"
                  disabled={index === 0}
                  onPress={() => props.onMove?.(index, -1)}
                />
                <button
                  size="small"
                  variant="ghost"
                  text="Down"
                  disabled={index === props.rules.length - 1}
                  onPress={() => props.onMove?.(index, 1)}
                />
              </>
            ) : null}
            <button
              size="small"
              variant="ghost"
              text="Edit"
              onPress={() => props.onEdit(index)}
            />
            <button
              size="small"
              variant="danger"
              text="Remove"
              onPress={() => props.onRemove(index)}
            />
          </row>
        </settingsRow>
      ))}
      <settingsRow id={`branch-guard-${props.kind}-add`} title={props.addLabel}>
        <button
          size="small"
          icon="plus"
          text="Add rule"
          onPress={props.onAdd}
        />
      </settingsRow>
    </settingsList>
  )
}

export function SettingsPageActionsView(props: {
  readonly dirty: boolean
  readonly onDiscard: () => void
  readonly onSave: () => void
}) {
  return (
    <row gap={6} align="center">
      <button
        size="small"
        variant="ghost"
        text="Discard"
        disabled={!props.dirty}
        onPress={props.onDiscard}
      />
      <button
        size="small"
        variant="contrast"
        text="Save changes"
        disabled={!props.dirty}
        onPress={props.onSave}
      />
    </row>
  )
}

export function SettingsPageView(props: {
  readonly settings: PluginSettings
  readonly draft: DraftSettings
  readonly error: string | undefined
  readonly version: string
  readonly versionError: boolean
  readonly debugInfo: DebugInfo | undefined
  readonly approvalStats: ApprovalStats | undefined
  readonly approvalError: string | undefined
  readonly currentDirectory: string | undefined
  readonly previewBranch: string
  readonly previewDirectory: string
  readonly previewCommand: string
  readonly previewBranchEditor: Editor
  readonly previewDirectoryEditor: Editor
  readonly previewCommandEditor: Editor
  readonly onRetry: () => void
  readonly onToggleEnabled: (enabled: boolean) => void
  readonly onAlwaysScope: (scope: AlwaysScope) => void
  readonly onDebugToggle: (enabled: boolean) => void
  readonly onOpenDefault: () => void
  readonly onOpenRule: (kind: "branches" | "repos", index?: number) => void
  readonly onRemoveRule: (kind: "branches" | "repos", index: number) => void
  readonly onMoveRule: (index: number, delta: number) => void
  readonly onOpenApprovals: () => void
  readonly onPurgeApprovals: () => void
  readonly onCopyDebug: () => void
  readonly onRevealDebug: () => void
  readonly onClearDebug: () => void
  readonly onReset: () => void
  readonly onPreviewUseCurrent: () => void
}) {
  const approvalDescription = `${approvalCounts(props.approvalStats)}${
    props.settings.alwaysScope === "none" ? " · not in use" : ""
  }${
    props.approvalStats?.lastUsedAt !== undefined
      ? ` · Last used ${formatWhen(props.approvalStats.lastUsedAt)}`
      : ""
  }${props.approvalError !== undefined ? ` · ${props.approvalError}` : ""}`

  return (
    <col w="full" gap={12}>
      {props.error !== undefined ? (
        <settingsList key="branch-guard-connection-list" title="Connection">
          <settingsRow
            id="branch-guard-connection"
            title="Server unavailable"
            description={props.error}
          >
            <button size="small" variant="ghost" text="Retry" onPress={props.onRetry} />
          </settingsRow>
        </settingsList>
      ) : null}

      <settingsList key="branch-guard-general-list" title="General">
        <settingsRow
          id="branch-guard-enabled"
          title="Enabled"
          description="Enforce the policy. Off lets the host's own permissions decide."
        >
          <switch
            label="Enabled"
            checked={props.settings.enabled}
            onChange={(event) => {
              if (typeof event.checked === "boolean") props.onToggleEnabled(event.checked)
            }}
          />
        </settingsRow>
      </settingsList>

      {props.settings.enabled ? (
        <>
          <settingsList key="branch-guard-default-list" title="Default policy">
            <settingsRow
              id="branch-guard-default"
              title="Default policy"
              description={`${policySummary(props.draft.default)}. Not set denies the operation unless a rule allows it; Never is a hard deny.`}
            >
              <button size="small" text="Edit" onPress={props.onOpenDefault} />
            </settingsRow>
          </settingsList>

          <RuleSectionView
            kind="branches"
            title="Branch rules"
            description="Later rules override earlier ones for the operations they set. Use Up/Down to change the order. A branch may appear in several rules."
            addLabel="Add branch rule"
            emptyLabel="No branch rules"
            rules={props.draft.branches}
            onEdit={(index) => props.onOpenRule("branches", index)}
            onRemove={(index) => props.onRemoveRule("branches", index)}
            onMove={props.onMoveRule}
            onAdd={() => props.onOpenRule("branches")}
          />

          <RuleSectionView
            kind="repos"
            title="Repository rules"
            description="Each rule matches one exact session directory. Repository rules apply after every matching branch rule."
            addLabel="Add repository rule"
            emptyLabel="No repository rules"
            rules={props.draft.repos}
            onEdit={(index) => props.onOpenRule("repos", index)}
            onRemove={(index) => props.onRemoveRule("repos", index)}
            onAdd={() => props.onOpenRule("repos")}
          />

          <settingsList key="branch-guard-approvals-list" title="Approvals">
            <settingsRow
              id="branch-guard-always-scope"
              title="Always scope"
              description={alwaysScopeDescription(props.settings.alwaysScope)}
            >
              <select
                label="Always scope"
                value={props.settings.alwaysScope}
                onChange={(event) => {
                  if (event.value === "none" || event.value === "project" || event.value === "session") {
                    props.onAlwaysScope(event.value)
                  }
                }}
                options={[
                  { value: "none", label: "Ignore in Branch Guard" },
                  { value: "project", label: "Apply to this project" },
                  { value: "session", label: "Apply to this session" },
                ]}
              />
            </settingsRow>
            <settingsRow
              id="branch-guard-approvals"
              title="Stored approvals"
              description={approvalDescription}
            >
              <row gap={6} align="center">
                <button
                  size="small"
                  variant="ghost"
                  text="Manage…"
                  onPress={props.onOpenApprovals}
                />
                <button
                  size="small"
                  variant="danger"
                  text="Purge all…"
                  disabled={(props.approvalStats?.entries ?? 0) === 0}
                  onPress={props.onPurgeApprovals}
                />
              </row>
            </settingsRow>
          </settingsList>

          <PreviewSectionView
            settings={props.draft}
            currentDirectory={props.currentDirectory}
            branch={props.previewBranch}
            directory={props.previewDirectory}
            command={props.previewCommand}
            branchEditor={props.previewBranchEditor}
            directoryEditor={props.previewDirectoryEditor}
            commandEditor={props.previewCommandEditor}
            onUseCurrent={props.onPreviewUseCurrent}
          />

          <DebugSectionView
            debug={props.settings.debug}
            info={props.debugInfo}
            onToggle={props.onDebugToggle}
            onCopy={props.onCopyDebug}
            onReveal={props.onRevealDebug}
            onClear={props.onClearDebug}
          />

          <settingsList key="branch-guard-reset-list" title="Reset">
            <settingsRow
              id="branch-guard-reset"
              title="Reset settings"
              description="Restore the built-in settings. Every git mutation is denied until you configure a policy."
            >
              <button size="small" text="Reset" onPress={props.onReset} />
            </settingsRow>
          </settingsList>
        </>
      ) : null}

      <settingsList key="branch-guard-about-list" title="About">
        <settingsRow
          id="branch-guard-version"
          title="Version"
          description="Installed Branch Guard plugin version."
        >
          <text size={13}>
            {props.version !== ""
              ? `v${props.version}`
              : props.versionError || props.error !== undefined
                ? "Unavailable"
                : "Loading…"}
          </text>
        </settingsRow>
      </settingsList>
    </col>
  )
}
