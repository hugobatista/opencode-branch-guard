import { For, Show, createEffect, createMemo, createSignal, onCleanup, onMount } from "solid-js"
import { usePlugin } from "@opencode/plugin/gui"
import type {
  ApprovalEntryView,
  ApprovalOwnerSummary,
  ApprovalSort,
  ApprovalStats,
  AlwaysScope,
} from "./approvals"
import { createApprovalsClient } from "./approvals-client"
import {
  activeLabel,
  approvalCounts,
  basename,
  entryDescription,
  formatWhen,
  ownerSubtitle,
  ownerTitle,
} from "./approval-format"

type Tab = "projects" | "sessions"

type SessionGroup = {
  readonly projectID: string
  readonly directory: string
  readonly owners: ApprovalOwnerSummary[]
}

const OWNER_PAGE = 20
const ENTRY_PAGE = 50

function message(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

export function ApprovalsDialog(props: {
  readonly scope: AlwaysScope
  readonly close: () => void
  readonly onChanged: () => void
}) {
  const plugin = usePlugin()
  const ui = plugin.ui
  const approvals = createApprovalsClient(() => plugin.client)

  const [tab, setTab] = createSignal<Tab>("projects")
  const [sort, setSort] = createSignal<ApprovalSort>("lastUsed")
  const [search, setSearch] = createSignal("")
  const [owners, setOwners] = createSignal<ApprovalOwnerSummary[]>([])
  const [next, setNext] = createSignal<number>()
  const [selected, setSelected] = createSignal<ApprovalOwnerSummary>()
  const [parentProject, setParentProject] = createSignal<ApprovalOwnerSummary>()
  const [entries, setEntries] = createSignal<ApprovalEntryView[]>([])
  const [entryNext, setEntryNext] = createSignal<number>()
  const [projectSessions, setProjectSessions] = createSignal<ApprovalOwnerSummary[]>([])
  const [projectSessionNext, setProjectSessionNext] = createSignal<number>()
  const [hits, setHits] = createSignal<ApprovalEntryView[]>([])
  const [hitNext, setHitNext] = createSignal<number>()
  const [stats, setStats] = createSignal<ApprovalStats>()
  const [names, setNames] = createSignal<Record<string, string>>({})
  const [error, setError] = createSignal<string>()
  const [busy, setBusy] = createSignal(false)

  const sessionGroups = createMemo((): SessionGroup[] => {
    if (tab() !== "sessions") return []
    const groups = new Map<string, SessionGroup>()
    for (const owner of owners()) {
      const group = groups.get(owner.projectID) ?? {
        projectID: owner.projectID,
        directory: owner.directory,
        owners: [],
      }
      group.owners.push(owner)
      groups.set(owner.projectID, group)
    }
    return [...groups.values()]
  })

  function groupTitle(group: SessionGroup): string {
    return names()[group.projectID]?.trim() || basename(group.directory) || "Unknown project"
  }

  function ownerRow(owner: ApprovalOwnerSummary, compact = false) {
    const meta = `${owner.count} operation${owner.count === 1 ? "" : "s"} · ${owner.lastUsedAt === undefined ? "never used" : `last used ${formatWhen(owner.lastUsedAt)}`} · ${activeLabel(owner, props.scope)}`
    return (
      <ui.SettingsRow
        title={ownerTitle(owner, names())}
        description={
          compact ? (
            meta
          ) : (
            <div>
              <div>{ownerSubtitle(owner, names())}</div>
              <div>{meta}</div>
            </div>
          )
        }
      >
        <div style={{ display: "flex", gap: "6px", "align-items": "center" }}>
          <ui.Button size="small" variant="ghost" onClick={() => openOwner(owner)}>
            Manage
          </ui.Button>
          <ui.Button size="small" variant="danger" onClick={() => void removeOwner(owner)}>
            Remove all
          </ui.Button>
        </div>
      </ui.SettingsRow>
    )
  }

  let ownersRequest = 0
  let entriesRequest = 0
  let hitsRequest = 0
  let projectSessionsRequest = 0
  let debounce: ReturnType<typeof setTimeout> | undefined
  let firstSearch = true

  async function loadNames() {
    try {
      const projects = await plugin.client.project.list()
      const map: Record<string, string> = {}
      for (const project of projects) {
        const name = project.name?.trim()
        if (name !== undefined && name !== "") map[project.id] = name
      }
      setNames(map)
    } catch {
      // The directory remains a usable label.
    }
  }

  async function loadStats() {
    try {
      setStats(await approvals.stats())
    } catch (cause) {
      setError(message(cause))
    }
  }

  async function loadOwners(reset: boolean) {
    const token = ++ownersRequest
    setBusy(true)
    setError(undefined)
    try {
      const page = await approvals.owners({
        scope: tab() === "projects" ? "project" : "session",
        search: search().trim() === "" ? undefined : search().trim(),
        sort: sort(),
        offset: reset ? 0 : owners().length,
        limit: OWNER_PAGE,
      })
      if (token !== ownersRequest) return
      setOwners(reset ? page.owners : [...owners(), ...page.owners])
      setNext(page.next)
    } catch (cause) {
      if (token === ownersRequest) setError(message(cause))
    } finally {
      if (token === ownersRequest) setBusy(false)
    }
  }

  async function loadEntries(owner: ApprovalOwnerSummary, reset: boolean) {
    const token = ++entriesRequest
    setBusy(true)
    setError(undefined)
    try {
      const page = await approvals.entries({
        scope: owner.scope,
        ownerID: owner.ownerID,
        offset: reset ? 0 : entries().length,
        limit: ENTRY_PAGE,
      })
      if (token !== entriesRequest) return
      if (page.owner === undefined) {
        setSelected(undefined)
        setEntries([])
        setEntryNext(undefined)
        await loadOwners(true)
        return
      }
      setSelected(page.owner)
      setEntries(reset ? page.entries : [...entries(), ...page.entries])
      setEntryNext(page.next)
    } catch (cause) {
      if (token === entriesRequest) setError(message(cause))
    } finally {
      if (token === entriesRequest) setBusy(false)
    }
  }

  async function loadProjectSessions(projectID: string, reset: boolean) {
    const token = ++projectSessionsRequest
    try {
      const page = await approvals.owners({
        scope: "session",
        projectID,
        sort: "lastUsed",
        offset: reset ? 0 : projectSessions().length,
        limit: OWNER_PAGE,
      })
      if (token !== projectSessionsRequest) return
      setProjectSessions(reset ? page.owners : [...projectSessions(), ...page.owners])
      setProjectSessionNext(page.next)
    } catch (cause) {
      if (token === projectSessionsRequest) setError(message(cause))
    }
  }

  async function loadHits(reset: boolean) {
    const query = search().trim()
    if (query === "") {
      setHits([])
      setHitNext(undefined)
      return
    }
    const token = ++hitsRequest
    setBusy(true)
    setError(undefined)
    try {
      const page = await approvals.search({
        query,
        offset: reset ? 0 : hits().length,
        limit: OWNER_PAGE,
      })
      if (token !== hitsRequest) return
      setHits(reset ? page.entries : [...hits(), ...page.entries])
      setHitNext(page.next)
    } catch (cause) {
      if (token === hitsRequest) setError(message(cause))
    } finally {
      if (token === hitsRequest) setBusy(false)
    }
  }

  async function refresh() {
    props.onChanged()
    await loadStats()
    if (selected() !== undefined) {
      await loadEntries(selected()!, true)
      if (selected()!.scope === "project") await loadProjectSessions(selected()!.projectID, true)
    } else if (search().trim() !== "") {
      await loadHits(true)
    } else {
      await loadOwners(true)
    }
  }

  function openOwner(owner: ApprovalOwnerSummary, parent?: ApprovalOwnerSummary) {
    setParentProject(parent)
    setSelected(owner)
    setEntries([])
    setEntryNext(undefined)
    setProjectSessions([])
    setProjectSessionNext(undefined)
    void loadEntries(owner, true)
    if (owner.scope === "project") void loadProjectSessions(owner.projectID, true)
  }

  function back() {
    const parent = parentProject()
    if (parent !== undefined) {
      setParentProject(undefined)
      openOwner(parent)
      return
    }
    setSelected(undefined)
    setEntries([])
    setEntryNext(undefined)
    setProjectSessions([])
    setProjectSessionNext(undefined)
  }

  function openOwnerFromEntry(entry: ApprovalEntryView) {
    setParentProject(undefined)
    const owner: ApprovalOwnerSummary = {
      scope: entry.scope,
      ownerID: entry.ownerID,
      projectID: entry.projectID,
      directory: entry.directory,
      ...(entry.sessionID === undefined ? {} : { sessionID: entry.sessionID }),
      ...(entry.sessionTitle === undefined ? {} : { sessionTitle: entry.sessionTitle }),
      ...(entry.originSessionID === undefined ? {} : { originSessionID: entry.originSessionID }),
      count: 1,
      createdAt: entry.createdAt,
      ...(entry.lastUsedAt === undefined ? {} : { lastUsedAt: entry.lastUsedAt }),
      active: entry.active,
    }
    setSelected(owner)
    setEntries([])
    setEntryNext(undefined)
    setProjectSessions([])
    setProjectSessionNext(undefined)
    void loadEntries(owner, true)
  }

  async function removeEntry(entry: ApprovalEntryView) {
    const confirmed = await plugin.dialogs.confirm({
      title: "Remove this approval?",
      description: `Branch Guard will ask again for git ${entry.op}. The host's own saved rule is not changed.`,
      confirm: "Remove",
      danger: true,
    })
    if (!confirmed) return
    try {
      await approvals.remove({ scope: entry.scope, ownerID: entry.ownerID, entryID: entry.id })
      await refresh()
    } catch (cause) {
      setError(message(cause))
    }
  }

  async function removeOwner(owner: ApprovalOwnerSummary) {
    const project = owner.scope === "project"
    const confirmed = await plugin.dialogs.confirm({
      title: project
        ? `Remove all approvals in ${ownerTitle(owner, names())}?`
        : `Remove all approvals for ${ownerTitle(owner, names())}?`,
      description: project
        ? "This removes the project's approvals and every session approval in the project. The host's own saved rules are not changed."
        : "Branch Guard will ask again for these operations. The host's own saved rules are not changed.",
      confirm: "Remove all",
      danger: true,
    })
    if (!confirmed) return
    try {
      if (project) await approvals.removeProject(owner.projectID)
      else await approvals.removeOwner({ scope: owner.scope, ownerID: owner.ownerID })
      if (selected()?.ownerID === owner.ownerID) back()
      await loadStats()
      await loadOwners(true)
      props.onChanged()
    } catch (cause) {
      setError(message(cause))
    }
  }

  async function removeProject(owner: ApprovalOwnerSummary) {
    const confirmed = await plugin.dialogs.confirm({
      title: `Remove all approvals in ${ownerTitle(owner, names())}?`,
      description:
        "This removes the project's approvals and every session approval in the project. The host's own saved rules are not changed.",
      confirm: "Remove all",
      danger: true,
    })
    if (!confirmed) return
    try {
      await approvals.removeProject(owner.projectID)
      back()
      await loadStats()
      await loadOwners(true)
      props.onChanged()
    } catch (cause) {
      setError(message(cause))
    }
  }

  async function purgeAll() {
    const total = stats()?.entries ?? 0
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
      setSelected(undefined)
      setParentProject(undefined)
      setEntries([])
      setSearch("")
      setTab("projects")
      await loadStats()
      await loadOwners(true)
      props.onChanged()
      plugin.toast.show({ title: "Branch Guard", description: "All approvals purged.", variant: "success" })
    } catch (cause) {
      setError(message(cause))
    }
  }

  function setTabAndReload(value: Tab) {
    setTab(value)
    setSelected(undefined)
    setParentProject(undefined)
    setEntries([])
    void loadOwners(true)
  }

  function setSortAndReload(value: ApprovalSort) {
    setSort(value)
    void loadOwners(true)
  }

  onMount(() => {
    void loadNames()
    void loadStats()
    const stop = approvals.subscribe(() => {
      void loadStats()
      if (selected() !== undefined) {
        void loadEntries(selected()!, true)
        if (selected()!.scope === "project") void loadProjectSessions(selected()!.projectID, true)
      } else if (search().trim() !== "") {
        void loadHits(true)
      } else {
        void loadOwners(true)
      }
    })
    onCleanup(stop)
  })

  // Search is live but debounced. Clearing it returns to the owner list.
  createEffect(() => {
    const query = search().trim()
    if (selected() !== undefined) {
      if (debounce !== undefined) clearTimeout(debounce)
      return
    }
    if (debounce !== undefined) clearTimeout(debounce)
    const delay = firstSearch ? 0 : 200
    firstSearch = false
    debounce = setTimeout(() => {
      if (query === "") void loadOwners(true)
      else void loadHits(true)
    }, delay)
  })

  onCleanup(() => {
    if (debounce !== undefined) clearTimeout(debounce)
  })

  const searching = () => search().trim() !== ""

  return (
    <ui.Dialog
      title="Manage approvals"
      description="Branch Guard's own approval mirror. The host's saved rules are separate."
      size="x-large"
      footer={
        <div style={{ display: "flex", gap: "8px", "align-items": "center" }}>
          <ui.Button size="small" variant="danger" disabled={(stats()?.entries ?? 0) === 0} onClick={() => void purgeAll()}>
            {`Purge all ${stats()?.entries ?? 0}…`}
          </ui.Button>
          <ui.Button size="small" onClick={props.close}>
            Close
          </ui.Button>
        </div>
      }
    >
      <Show when={selected() === undefined}>
        <div style={{ display: "flex", gap: "8px", "align-items": "center", "flex-wrap": "wrap" }}>
          <div style={{ flex: "1 1 260px", "min-width": "220px" }}>
            <ui.TextInput
              label="Search approvals"
              value={search()}
              onInput={setSearch}
              placeholder="Search operations, projects or sessions"
            />
          </div>
          <div style={{ width: "150px" }}>
            <ui.Select
              label="Sort approvals"
              value={sort()}
              onChange={setSortAndReload}
              options={[
                { value: "lastUsed", label: "Last used" },
                { value: "created", label: "Newest" },
                { value: "name", label: "Name" },
              ]}
            />
          </div>
        </div>

        <Show when={!searching()}>
          <div style={{ display: "flex", gap: "6px", "margin-top": "10px" }}>
            <ui.Button
              size="small"
              variant={tab() === "projects" ? "contrast" : "ghost"}
              onClick={() => setTabAndReload("projects")}
            >
              Projects
            </ui.Button>
            <ui.Button
              size="small"
              variant={tab() === "sessions" ? "contrast" : "ghost"}
              onClick={() => setTabAndReload("sessions")}
            >
              Sessions
            </ui.Button>
          </div>
        </Show>
      </Show>

      <Show when={props.scope === "none"}>
        <ui.SettingsSection title="Allow always is ignored">
          <ui.SettingsRow
            title="New approvals are not recorded"
            description="Existing approvals are kept but not used while the scope is Ignore in Branch Guard."
          />
        </ui.SettingsSection>
      </Show>

      <Show when={error()}>
        {(value) => (
          <ui.SettingsSection title="Connection">
            <ui.SettingsRow title="Approvals unavailable" description={value()}>
              <ui.Button size="small" onClick={() => void refresh()}>
                Retry
              </ui.Button>
            </ui.SettingsRow>
          </ui.SettingsSection>
        )}
      </Show>

      <Show
        when={selected()}
        fallback={
          <Show
            when={searching()}
            fallback={
              <Show
                when={tab() === "projects"}
                fallback={
                  <Show
                    when={owners().length > 0}
                    fallback={
                      <Show when={!busy()}>
                        <ui.SettingsSection title="Sessions with approvals">
                          <ui.SettingsRow
                            title="No approvals"
                            description="Choose Allow always in a Branch Guard permission prompt to create one."
                          />
                        </ui.SettingsSection>
                      </Show>
                    }
                  >
                    <>
                      <For each={sessionGroups()}>
                        {(group) => (
                          <ui.SettingsSection title={`${groupTitle(group)} (${group.owners.length} session${group.owners.length === 1 ? "" : "s"})`}>
                            <For each={group.owners}>{(owner) => ownerRow(owner, true)}</For>
                          </ui.SettingsSection>
                        )}
                      </For>
                      <Show when={next() !== undefined}>
                        <ui.SettingsSection>
                          <ui.SettingsRow title="More sessions">
                            <ui.Button size="small" variant="ghost" onClick={() => void loadOwners(false)}>
                              Show more
                            </ui.Button>
                          </ui.SettingsRow>
                        </ui.SettingsSection>
                      </Show>
                    </>
                  </Show>
                }
              >
                <ui.SettingsSection title="Projects with approvals">
                  <Show when={owners().length === 0 && !busy()}>
                    <ui.SettingsRow
                      title="No project approvals"
                      description="Session-scoped approvals are listed under Sessions. Choose Allow always in a Branch Guard permission prompt to create one."
                    />
                  </Show>
                  <For each={owners()}>{(owner) => ownerRow(owner)}</For>
                  <Show when={next() !== undefined}>
                    <ui.SettingsRow title="More approvals">
                      <ui.Button size="small" variant="ghost" onClick={() => void loadOwners(false)}>
                        Show more
                      </ui.Button>
                    </ui.SettingsRow>
                  </Show>
                </ui.SettingsSection>
              </Show>
            }
          >
            <ui.SettingsSection title="Search results">
              <Show when={hits().length === 0 && !busy()}>
                <ui.SettingsRow title="No matches" description="Try an operation, a project path or a session title." />
              </Show>
              <For each={hits()}>
                {(entry) => (
                  <ui.SettingsRow
                    title={entry.op}
                    description={
                      <div>
                        <div>{`${ownerTitle(entry, names())} · ${ownerSubtitle(entry, names())}`}</div>
                        <div>
                          {`${entryDescription(entry)} · ${activeLabel(entry, props.scope)}`}
                        </div>
                      </div>
                    }
                  >
                    <div style={{ display: "flex", gap: "6px", "align-items": "center" }}>
                      <ui.Button size="small" variant="ghost" onClick={() => openOwnerFromEntry(entry)}>
                        Manage owner
                      </ui.Button>
                      <ui.Button size="small" variant="danger" onClick={() => void removeEntry(entry)}>
                        Remove
                      </ui.Button>
                    </div>
                  </ui.SettingsRow>
                )}
              </For>
              <Show when={hitNext() !== undefined}>
                <ui.SettingsRow title="More results">
                  <ui.Button size="small" variant="ghost" onClick={() => void loadHits(false)}>
                    Show more
                  </ui.Button>
                </ui.SettingsRow>
              </Show>
            </ui.SettingsSection>
          </Show>
        }
      >
        {(owner) => (
          <>
            <div style={{ display: "flex", gap: "8px", "align-items": "center", "margin-top": "10px" }}>
              <ui.Button size="small" variant="ghost" onClick={back}>
                {parentProject() === undefined
                  ? `← All ${tab()}`
                  : `← ${ownerTitle(parentProject()!, names())}`}
              </ui.Button>
              <span style={{ "font-weight": 600 }}>{ownerTitle(owner(), names())}</span>
            </div>
            <ui.SettingsSection title="Approvals">
              <ui.SettingsRow title="Project path" description={owner().directory} />
              <Show when={owner().scope === "session"}>
                <ui.SettingsRow title="Session ID" description={owner().sessionID ?? "Unknown"} />
              </Show>
              <ui.SettingsRow
                title={owner().scope === "project" ? "Project scope" : "Session scope"}
                description={
                  owner().scope === "project"
                    ? "Applies in every session of this project."
                    : "Applies in the root session and its subagent sessions."
                }
              />
              <Show when={entries().length === 0 && !busy()}>
                <ui.SettingsRow title="No approvals" description="This owner is empty." />
              </Show>
              <For each={entries()}>
                {(entry) => (
                  <ui.SettingsRow title={entry.op} description={entryDescription(entry)}>
                    <div style={{ display: "flex", gap: "6px", "align-items": "center" }}>
                      <span style={{ color: "var(--text-weak)", "font-size": "12px" }}>
                        {activeLabel(entry, props.scope)}
                      </span>
                      <ui.Button size="small" variant="danger" onClick={() => void removeEntry(entry)}>
                        Remove
                      </ui.Button>
                    </div>
                  </ui.SettingsRow>
                )}
              </For>
              <Show when={entryNext() !== undefined}>
                <ui.SettingsRow title="More approvals">
                  <ui.Button size="small" variant="ghost" onClick={() => void loadEntries(owner(), false)}>
                    Show more
                  </ui.Button>
                </ui.SettingsRow>
              </Show>
              <ui.SettingsRow
                title={owner().scope === "project" ? "Remove all in this project" : "Remove all in this session"}
                description="The host's own saved rules are not changed."
              >
                <ui.Button
                  size="small"
                  variant="danger"
                  onClick={() => void (owner().scope === "project" ? removeProject(owner()) : removeOwner(owner()))}
                >
                  Remove all
                </ui.Button>
              </ui.SettingsRow>
            </ui.SettingsSection>

            <Show when={owner().scope === "project"}>
              <ui.SettingsSection title="Session approvals">
                <Show when={projectSessions().length === 0}>
                  <ui.SettingsRow
                    title="No session approvals"
                    description="Approvals created in a session of this project appear here."
                  />
                </Show>
                <For each={projectSessions()}>
                  {(session) => (
                    <ui.SettingsRow
                      title={ownerTitle(session, names())}
                      description={`${session.count} operation${session.count === 1 ? "" : "s"} · ${session.lastUsedAt === undefined ? "never used" : `last used ${formatWhen(session.lastUsedAt)}`} · ${activeLabel(session, props.scope)}`}
                    >
                      <ui.Button size="small" variant="ghost" onClick={() => openOwner(session, owner())}>
                        Manage
                      </ui.Button>
                    </ui.SettingsRow>
                  )}
                </For>
                <Show when={projectSessionNext() !== undefined}>
                  <ui.SettingsRow title="More sessions">
                    <ui.Button
                      size="small"
                      variant="ghost"
                      onClick={() => void loadProjectSessions(owner().projectID, false)}
                    >
                      Show more
                    </ui.Button>
                  </ui.SettingsRow>
                </Show>
              </ui.SettingsSection>
            </Show>
          </>
        )}
      </Show>

      <div style={{ "margin-top": "10px", color: "var(--text-weak)", "font-size": "12px" }}>
        {approvalCounts(stats())}
        {stats()?.lastUsedAt === undefined ? "" : ` · last used ${formatWhen(stats()!.lastUsedAt)}`}
      </div>
    </ui.Dialog>
  )
}
