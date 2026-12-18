import {
  OPS,
  decideAll,
  gitOps,
  resolveEffect,
  resolvePolicy,
  type PolicySource,
} from "./lib/core"
import {
  EFFECT_LABEL,
  OP_GROUPS,
  toConfig,
  type PluginSettings,
} from "./lib/settings"

const SOURCE_LABEL: Record<PolicySource, string> = {
  default: "default",
  branch: "branch rule",
  repository: "repository rule",
}

export function PreviewSectionView(props: {
  readonly settings: PluginSettings
  readonly currentDirectory: string | undefined
  readonly branch: string
  readonly directory: string
  readonly command: string
  readonly branchEditor: Editor
  readonly directoryEditor: Editor
  readonly commandEditor: Editor
  readonly onUseCurrent: () => void
}) {
  const config = toConfig(props.settings)
  const branch = props.branch.trim() || undefined
  const directory = props.directory.trim() || undefined
  const rows = OPS.map((op) => ({ op, ...resolveEffect(config, branch, directory, op) }))
  const resources = props.command
    .split(/\s*(?:&&|;|\n)\s*/)
    .filter((item) => item !== "")
  const ops = gitOps(resources)
  const decision =
    ops.length === 0
      ? undefined
      : { ops, ...decideAll(ops, resolvePolicy(config, branch, directory)) }

  return (
    <settingsList key="branch-guard-preview-list" title="Preview">
      <settingsRow
        id="branch-guard-preview-branch"
        title="Branch"
        description="Branch used to resolve branch rules. Leave empty to preview only the default and repository rules."
      >
        <box w={320}>
          <field
            w="full"
            editor={props.branchEditor}
            label="Preview branch"
            placeholder="main"
          />
        </box>
      </settingsRow>
      <settingsRow
        id="branch-guard-preview-directory"
        title="Directory"
        description="Exact session directory used for repository rules. A worktree has its own path."
      >
        <row gap={6} align="center">
          <box grow={1} minW={260}>
            <field
              w="full"
              editor={props.directoryEditor}
              label="Preview directory"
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
      <settingsRow
        id="branch-guard-preview-command"
        title="Command"
        description="One or more shell commands separated by && or ;. Only known git mutations are evaluated."
      >
        <box w={420}>
          <field
            w="full"
            editor={props.commandEditor}
            label="Preview command"
            placeholder="git commit -m x"
          />
        </box>
      </settingsRow>
      <settingsRow
        id="branch-guard-preview-result"
        title="Result"
        description={
          decision === undefined
            ? "No known git mutation; the command passes."
            : `git ${decision.ops.join(", ")} → ${EFFECT_LABEL[decision.effect]}`
        }
      >
        <text size={13}>
          {decision === undefined ? "pass" : EFFECT_LABEL[decision.effect]}
        </text>
      </settingsRow>
      <settingsRow
        id="branch-guard-preview-effective"
        title="Effective policy"
        description="What each operation resolves to in this scope."
      >
        <col w="full" gap={2}>
          {OP_GROUPS.map((group) => (
            <col key={group.title} w="full" gap={2}>
              <text size={13} weight="semibold" mt={6}>
                {group.title}
              </text>
              {group.ops.map((op) => {
                const row = rows.find((item) => item.op === op)
                if (row === undefined) return null
                const source =
                  row.hardDeny
                    ? "default (never)"
                    : row.matched === undefined
                      ? SOURCE_LABEL[row.source]
                      : `${SOURCE_LABEL[row.source]} (${row.matched})`
                return (
                  <row key={op} w="full" gap={8} align="center">
                    <text size={12} w={150}>
                      {op}
                    </text>
                    <text size={12} w={80}>
                      {EFFECT_LABEL[row.effect]}
                    </text>
                    <text size={12} grow={1} color="text-weak">
                      {source}
                    </text>
                  </row>
                )
              })}
            </col>
          ))}
        </col>
      </settingsRow>
    </settingsList>
  )
}
