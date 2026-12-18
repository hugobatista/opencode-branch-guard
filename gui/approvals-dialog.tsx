import type {
  ApprovalEntryView,
  ApprovalOwnerSummary,
  ApprovalSort,
  ApprovalStats,
  AlwaysScope,
} from "./lib/approvals"
import { activeLabel, basename, entryDescription, formatWhen, ownerSubtitle, ownerTitle, approvalCounts } from "./lib/approval-format"

export type ApprovalTab = "projects" | "sessions"

type SessionGroup = {
  readonly projectID: string
  readonly directory: string
  readonly owners: ApprovalOwnerSummary[]
}

export type ApprovalsViewProps = {
  readonly scope: AlwaysScope
  readonly tab: ApprovalTab
  readonly sort: ApprovalSort
  readonly search: string
  readonly owners: readonly ApprovalOwnerSummary[]
  readonly next: number | undefined
  readonly selected: ApprovalOwnerSummary | undefined
  readonly parentProject: ApprovalOwnerSummary | undefined
  readonly entries: readonly ApprovalEntryView[]
  readonly entryNext: number | undefined
  readonly projectSessions: readonly ApprovalOwnerSummary[]
  readonly projectSessionNext: number | undefined
  readonly hits: readonly ApprovalEntryView[]
  readonly hitNext: number | undefined
  readonly stats: ApprovalStats | undefined
  readonly names: Readonly<Record<string, string>>
  readonly error: string | undefined
  readonly busy: boolean
  readonly searchEditor: Editor
  readonly onSortChange: (sort: ApprovalSort) => void
  readonly onTabChange: (tab: ApprovalTab) => void
  readonly onLoadMoreOwners: () => void
  readonly onLoadMoreEntries: () => void
  readonly onLoadMoreProjectSessions: () => void
  readonly onLoadMoreHits: () => void
  readonly onRetry: () => void
  readonly onManageOwner: (owner: ApprovalOwnerSummary, parent?: ApprovalOwnerSummary) => void
  readonly onRemoveOwner: (owner: ApprovalOwnerSummary) => void
  readonly onRemoveProject: (owner: ApprovalOwnerSummary) => void
  readonly onRemoveEntry: (entry: ApprovalEntryView) => void
  readonly onOpenOwnerFromEntry: (entry: ApprovalEntryView) => void
  readonly onBack: () => void
  readonly onClose: () => void
  readonly onPurgeAll: () => void
}

function groupTitle(group: SessionGroup, names: Readonly<Record<string, string>>): string {
  return names[group.projectID]?.trim() || basename(group.directory) || "Unknown project"
}

function OwnerRow(props: {
  readonly id: string
  readonly owner: ApprovalOwnerSummary
  readonly names: Readonly<Record<string, string>>
  readonly scope: AlwaysScope
  readonly compact: boolean
  readonly onManage: () => void
  readonly onRemove: () => void
}) {
  const meta = `${props.owner.count} operation${props.owner.count === 1 ? "" : "s"} · ${
    props.owner.lastUsedAt === undefined ? "never used" : `last used ${formatWhen(props.owner.lastUsedAt)}`
  } · ${activeLabel(props.owner, props.scope)}`
  const description = props.compact
    ? meta
    : `${ownerSubtitle(props.owner, props.names)} · ${meta}`
  return (
    <settingsRow
      key={props.id}
      id={props.id}
      title={ownerTitle(props.owner, props.names)}
      description={description}
    >
      <row gap={6} align="center">
        <button size="small" variant="ghost" text="Manage" onPress={props.onManage} />
        <button size="small" variant="danger" text="Remove all" onPress={props.onRemove} />
      </row>
    </settingsRow>
  )
}

export function ApprovalsDialogView(props: ApprovalsViewProps) {
  const groups: SessionGroup[] = []
  if (props.tab === "sessions") {
    const map = new Map<string, SessionGroup>()
    for (const owner of props.owners) {
      const group = map.get(owner.projectID) ?? {
        projectID: owner.projectID,
        directory: owner.directory,
        owners: [],
      }
      group.owners.push(owner)
      map.set(owner.projectID, group)
    }
    groups.push(...map.values())
  }
  const searching = props.search.trim() !== ""
  const selected = props.selected
  const parent = props.parentProject

  return (
    <col w="full" h="full" gap={10}>
      <dialogHeader
        title="Manage approvals"
        description="Branch Guard's own approval mirror. The host's saved rules are separate."
      />
      <col w="full" grow={1} minH={0} gap={10} scrollY px={16} pt={8} pb={8}>
      {selected === undefined ? (
        <col w="full" gap={8}>
          <row w="full" gap={8} align="center" wrap>
            <box grow={1} minW={240}>
              <field
                w="full"
                editor={props.searchEditor}
                label="Search approvals"
                placeholder="Search operations, projects or sessions"
              />
            </box>
            <box w={150}>
              <select
                w="full"
                label="Sort approvals"
                value={props.sort}
                onChange={(event) => {
                  if (event.value === "lastUsed" || event.value === "created" || event.value === "name") {
                    props.onSortChange(event.value)
                  }
                }}
                options={[
                  { value: "lastUsed", label: "Last used" },
                  { value: "created", label: "Newest" },
                  { value: "name", label: "Name" },
                ]}
              />
            </box>
          </row>
          {!searching ? (
            <row gap={6}>
              <button
                size="small"
                variant={props.tab === "projects" ? "contrast" : "ghost"}
                text="Projects"
                onPress={() => props.onTabChange("projects")}
              />
              <button
                size="small"
                variant={props.tab === "sessions" ? "contrast" : "ghost"}
                text="Sessions"
                onPress={() => props.onTabChange("sessions")}
              />
            </row>
          ) : null}
        </col>
      ) : null}

      {props.scope === "none" ? (
        <settingsList key="branch-guard-approvals-ignore" title="Allow always is ignored">
          <settingsRow
            id="branch-guard-approvals-ignore-warning"
            title="New approvals are not recorded"
            description="Existing approvals are kept but not used while the scope is Ignore in Branch Guard."
          />
        </settingsList>
      ) : null}

      {props.error !== undefined ? (
        <settingsList key="branch-guard-approvals-connection" title="Connection">
          <settingsRow
            id="branch-guard-approvals-error"
            title="Approvals unavailable"
            description={props.error}
          >
            <button size="small" text="Retry" onPress={props.onRetry} />
          </settingsRow>
        </settingsList>
      ) : null}

      {selected === undefined ? (
        searching ? (
          <settingsList key="branch-guard-approvals-search" title="Search results">
            {props.hits.length === 0 && !props.busy ? (
              <settingsRow
                id="branch-guard-approvals-no-matches"
                title="No matches"
                description="Try an operation, a project path or a session title."
              />
            ) : null}
            {props.hits.map((entry, index) => (
              <settingsRow
                key={`hit-${entry.id}-${index}`}
                id={`branch-guard-approvals-hit-${index}`}
                title={entry.op}
                description={`${ownerTitle(entry, props.names)} · ${ownerSubtitle(entry, props.names)} · ${entryDescription(entry)} · ${activeLabel(entry, props.scope)}`}
              >
                <row gap={6} align="center">
                  <button
                    size="small"
                    variant="ghost"
                    text="Manage owner"
                    onPress={() => props.onOpenOwnerFromEntry(entry)}
                  />
                  <button
                    size="small"
                    variant="danger"
                    text="Remove"
                    onPress={() => props.onRemoveEntry(entry)}
                  />
                </row>
              </settingsRow>
            ))}
            {props.hitNext !== undefined ? (
              <settingsRow id="branch-guard-approvals-more-hits" title="More results">
                <button
                  size="small"
                  variant="ghost"
                  text="Show more"
                  onPress={props.onLoadMoreHits}
                />
              </settingsRow>
            ) : null}
          </settingsList>
        ) : props.tab === "projects" ? (
          <settingsList key="branch-guard-approvals-projects" title="Projects with approvals">
            {props.owners.length === 0 && !props.busy ? (
              <settingsRow
                id="branch-guard-approvals-no-projects"
                title="No project approvals"
                description="Session-scoped approvals are listed under Sessions. Choose Allow always in a Branch Guard permission prompt to create one."
              />
            ) : null}
            {props.owners.map((owner, index) => (
              <OwnerRow
                key={`project-${owner.ownerID}-${index}`}
                id={`branch-guard-approvals-project-${index}`}
                owner={owner}
                names={props.names}
                scope={props.scope}
                compact={false}
                onManage={() => props.onManageOwner(owner)}
                onRemove={() => props.onRemoveOwner(owner)}
              />
            ))}
            {props.next !== undefined ? (
              <settingsRow id="branch-guard-approvals-more-projects" title="More approvals">
                <button
                  size="small"
                  variant="ghost"
                  text="Show more"
                  onPress={props.onLoadMoreOwners}
                />
              </settingsRow>
            ) : null}
          </settingsList>
        ) : props.owners.length > 0 ? (
          <col w="full" gap={10}>
            {groups.map((group) => (
              <col key={`approvals-group-${group.projectID}`} w="full" gap={4}>
                <text size={13} weight="semibold" color="text-strong">
                  {`${groupTitle(group, props.names)} (${group.owners.length} session${group.owners.length === 1 ? "" : "s"})`}
                </text>
                <settingsList key={`approvals-group-list-${group.projectID}`}>
                  {group.owners.map((owner, index) => (
                    <OwnerRow
                      key={`session-${group.projectID}-${owner.ownerID}-${index}`}
                      id={`branch-guard-approvals-session-${group.projectID}-${index}`}
                      owner={owner}
                      names={props.names}
                      scope={props.scope}
                      compact={true}
                      onManage={() => props.onManageOwner(owner)}
                      onRemove={() => props.onRemoveOwner(owner)}
                    />
                  ))}
                </settingsList>
              </col>
            ))}
            {props.next !== undefined ? (
              <settingsList key="branch-guard-approvals-more-sessions-list">
                <settingsRow id="branch-guard-approvals-more-sessions" title="More sessions">
                  <button
                    size="small"
                    variant="ghost"
                    text="Show more"
                    onPress={props.onLoadMoreOwners}
                  />
                </settingsRow>
              </settingsList>
            ) : null}
          </col>
        ) : !props.busy ? (
          <settingsList key="branch-guard-approvals-sessions-empty" title="Sessions with approvals">
            <settingsRow
              id="branch-guard-approvals-no-sessions"
              title="No approvals"
              description="Choose Allow always in a Branch Guard permission prompt to create one."
            />
          </settingsList>
        ) : null
      ) : (
        <col w="full" gap={10}>
          <row gap={8} align="center">
            <button
              size="small"
              variant="ghost"
              text={parent === undefined ? `← All ${props.tab}` : `← ${ownerTitle(parent, props.names)}`}
              onPress={props.onBack}
            />
            <text size={13} weight="semibold">
              {ownerTitle(selected, props.names)}
            </text>
          </row>
          <settingsList key="branch-guard-approvals-owner-entries" title="Approvals">
            <settingsRow
              id="branch-guard-approvals-owner-directory"
              title="Project path"
              description={selected.directory}
            />
            {selected.scope === "session" ? (
              <settingsRow
                id="branch-guard-approvals-owner-session"
                title="Session ID"
                description={selected.sessionID ?? "Unknown"}
              />
            ) : null}
            <settingsRow
              id="branch-guard-approvals-owner-scope"
              title={selected.scope === "project" ? "Project scope" : "Session scope"}
              description={
                selected.scope === "project"
                  ? "Applies in every session of this project."
                  : "Applies in the root session and its subagent sessions."
              }
            />
            {props.entries.length === 0 && !props.busy ? (
              <settingsRow
                id="branch-guard-approvals-owner-empty"
                title="No approvals"
                description="This owner is empty."
              />
            ) : null}
            {props.entries.map((entry, index) => (
              <settingsRow
                key={`entry-${entry.id}-${index}`}
                id={`branch-guard-approvals-entry-${index}`}
                title={entry.op}
                description={entryDescription(entry)}
              >
                <row gap={6} align="center">
                  <text size={12} color="text-weak">
                    {activeLabel(entry, props.scope)}
                  </text>
                  <button
                    size="small"
                    variant="danger"
                    text="Remove"
                    onPress={() => props.onRemoveEntry(entry)}
                  />
                </row>
              </settingsRow>
            ))}
            {props.entryNext !== undefined ? (
              <settingsRow id="branch-guard-approvals-more-entries" title="More approvals">
                <button
                  size="small"
                  variant="ghost"
                  text="Show more"
                  onPress={props.onLoadMoreEntries}
                />
              </settingsRow>
            ) : null}
            <settingsRow
              id="branch-guard-approvals-remove-all-owner"
              title={
                selected.scope === "project"
                  ? "Remove all in this project"
                  : "Remove all in this session"
              }
              description="The host's own saved rules are not changed."
            >
              <button
                size="small"
                variant="danger"
                text="Remove all"
                onPress={() =>
                  selected.scope === "project"
                    ? props.onRemoveProject(selected)
                    : props.onRemoveOwner(selected)
                }
              />
            </settingsRow>
          </settingsList>

          {selected.scope === "project" ? (
            <settingsList key="branch-guard-approvals-project-sessions" title="Session approvals">
              {props.projectSessions.length === 0 ? (
                <settingsRow
                  id="branch-guard-approvals-no-project-sessions"
                  title="No session approvals"
                  description="Approvals created in a session of this project appear here."
                />
              ) : (
                props.projectSessions.map((session, index) => (
                  <settingsRow
                    key={`ps-${session.ownerID}-${index}`}
                    id={`branch-guard-approvals-project-session-${index}`}
                    title={ownerTitle(session, props.names)}
                    description={`${session.count} operation${session.count === 1 ? "" : "s"} · ${
                      session.lastUsedAt === undefined
                        ? "never used"
                        : `last used ${formatWhen(session.lastUsedAt)}`
                    } · ${activeLabel(session, props.scope)}`}
                  >
                    <button
                      size="small"
                      variant="ghost"
                      text="Manage"
                      onPress={() => props.onManageOwner(session, selected)}
                    />
                  </settingsRow>
                ))
              )}
              {props.projectSessionNext !== undefined ? (
                <settingsRow id="branch-guard-approvals-more-project-sessions" title="More sessions">
                  <button
                    size="small"
                    variant="ghost"
                    text="Show more"
                    onPress={props.onLoadMoreProjectSessions}
                  />
                </settingsRow>
              ) : null}
            </settingsList>
          ) : null}
        </col>
      )}

      </col>

      <row w="full" gap={8} align="center" px={16} pb={8}>
        <button
          size="small"
          variant="danger"
          text={`Purge all ${props.stats?.entries ?? 0}…`}
          disabled={(props.stats?.entries ?? 0) === 0}
          onPress={props.onPurgeAll}
        />
        <button size="small" text="Close" onPress={props.onClose} />
      </row>
      <text size={12} color="text-weak" px={16} pb={16}>
        {approvalCounts(props.stats)}
        {props.stats?.lastUsedAt === undefined
          ? ""
          : ` · last used ${formatWhen(props.stats.lastUsedAt)}`}
      </text>
    </col>
  )
}
