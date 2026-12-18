import plugin from "@opencode/plugin"
import { createGuiApi } from "./api"
import { errorText } from "./lib/errors"
import { createSettingsSync } from "./settings-sync"
import {
  cloneSettings,
  SettingsPageActionsView,
  SettingsPageView,
  type DraftSettings,
} from "./settings-page"
import { PolicyEditorView, applyDefaultSetting } from "./policy-editor"
import { RuleEditorView, ruleErrors } from "./rule-editor"
import { ApprovalsDialogView, type ApprovalTab } from "./approvals-dialog"
import { approvalsContract, settingsContract } from "./lib/contracts"
import { OPS, resolveEffect, type Effect, type GitOp } from "./lib/core"
import {
  branchRulesConfig,
  sanitizeSettings,
  type Policy,
  type PluginSettings,
  type Rule,
} from "./lib/settings"
import type {
  ApprovalEntryView,
  ApprovalOwnerSummary,
  ApprovalSort,
  ApprovalStats,
  AlwaysScope,
} from "./lib/approvals"
import { ownerTitle } from "./lib/approval-format"
import type { DebugInfo } from "./lib/format"

const POLICY_DIALOG = "branch-guard.policy"
const RULE_DIALOG_BRANCH = "branch-guard.rule.branches"
const RULE_DIALOG_REPO = "branch-guard.rule.repos"
const APPROVALS_DIALOG = "branch-guard.approvals"
const OWNER_PAGE = 20
const ENTRY_PAGE = 50

function clonePolicy(policy: Policy): Policy {
  return {
    allow: [...policy.allow],
    ask: [...policy.ask],
    deny: [...policy.deny],
  }
}

function cloneRule(rule: Rule): Rule {
  return {
    matches: [...rule.matches],
    overrides: { ...rule.overrides },
  }
}

module.exports = plugin.defineWindow((ctx) => {
  const Server = ctx.GetService("Server")
  const Sessions = ctx.GetService("Sessions")
  const Servers = ctx.GetService("Servers")
  const Layout = ctx.GetService("Layout")
  const Dialog = ctx.GetService("Dialog")
  const Toast = ctx.GetService("Toast")
  const System = ctx.GetService("System")

  const api = createGuiApi(ctx)
  const changed = ctx.CreateSignal()

  function initialServer(): string | undefined {
    return api.serverKey()
  }

  let activeServer: string | undefined = initialServer()
  let currentDirectory: string | undefined = Sessions.Routed()?.directory

  let settings: PluginSettings = sanitizeSettings(undefined)
  let draft: DraftSettings = cloneSettings(settings)
  let dirty = false
  let error: string | undefined
  let version = ""
  let versionError = false
  let debugInfo: DebugInfo | undefined
  let approvalStats: ApprovalStats | undefined
  let approvalError: string | undefined

  let previewBranch = "main"
  let previewDirectory = currentDirectory ?? ""
  let previewDirectoryTouched = false
  let previewCommand = "git commit"

  // --- Editors -------------------------------------------------------------
  const previewBranchEditor = ctx.CreateEditor(previewBranch)
  const previewDirectoryEditor = ctx.CreateEditor(previewDirectory)
  const previewCommandEditor = ctx.CreateEditor(previewCommand)
  const policySearchEditor = ctx.CreateEditor("")
  const rulePathEditor = ctx.CreateEditor("")
  const ruleNewMatchEditor = ctx.CreateEditor("")
  const rulePreviewEditor = ctx.CreateEditor(previewBranch)
  const ruleSearchEditor = ctx.CreateEditor("")
  const approvalsSearchEditor = ctx.CreateEditor("")

  // --- Settings sync -------------------------------------------------------
  const sync = createSettingsSync({
    api,
    server: () => activeServer,
    set: (next) => {
      settings = next
      if (!dirty) draft = cloneSettings(next)
      changed.Fire()
    },
    onLoadError: (message) => {
      if (error === message) return
      error = message
      changed.Fire()
    },
    onSaveError: (message) => {
      error = message
      Toast.Show({
        title: "Branch Guard settings",
        description: "Could not save the shared settings. Showing the server's values.",
        variant: "error",
      })
      changed.Fire()
    },
  })

  // --- Policy dialog state -------------------------------------------------
  let policyDialogOpen = false
  let policyDraft: Policy = clonePolicy(settings.default)
  let policySearch = ""

  function openPolicyDialog(): void {
    policyDraft = clonePolicy(draft.default)
    policySearch = ""
    if (policySearchEditor.Text() !== "") policySearchEditor.SetText("")
    policyDialogOpen = true
    Dialog.Open(POLICY_DIALOG)
    changed.Fire()
  }

  function closePolicyDialog(): void {
    policyDialogOpen = false
    Dialog.Close()
    changed.Fire()
  }

  function savePolicyDialog(): void {
    updateDraft((next) => {
      next.default = clonePolicy(policyDraft)
    })
    policyDialogOpen = false
    Dialog.Close()
    changed.Fire()
  }

  // --- Rule dialog state ---------------------------------------------------
  let ruleDialogOpen = false
  let ruleKind: "branches" | "repos" = "branches"
  let ruleIndex: number | undefined
  let ruleMatches: string[] = []
  let ruleOverrides: Partial<Record<GitOp, Effect>> = {}
  let ruleNewMatch = ""
  let ruleAddError: string | undefined
  let ruleSearch = ""
  let rulePreviewBranch = "main"
  let rulePreviewTouched = false

  function setRuleEditorText(editor: Editor, value: string): void {
    if (editor.Text() !== value) editor.SetText(value)
  }

  function openRuleDialog(kind: "branches" | "repos", index?: number): void {
    const initial: Rule = index === undefined
      ? { matches: [], overrides: {} }
      : cloneRule(draft[kind][index] ?? { matches: [], overrides: {} })
    const initialMatches = kind === "branches" ? [...initial.matches] : initial.matches.slice(0, 1)
    ruleKind = kind
    ruleIndex = index
    ruleMatches = initialMatches
    ruleOverrides = { ...initial.overrides }
    ruleNewMatch = ""
    ruleAddError = undefined
    ruleSearch = ""
    rulePreviewBranch = kind === "branches" ? initialMatches[0] ?? "main" : "main"
    rulePreviewTouched = false
    setRuleEditorText(rulePathEditor, kind === "repos" ? initialMatches[0] ?? "" : "")
    setRuleEditorText(ruleNewMatchEditor, "")
    setRuleEditorText(rulePreviewEditor, rulePreviewBranch)
    setRuleEditorText(ruleSearchEditor, "")
    ruleDialogOpen = true
    Dialog.Open(kind === "branches" ? RULE_DIALOG_BRANCH : RULE_DIALOG_REPO)
    changed.Fire()
  }

  function closeRuleDialog(): void {
    ruleDialogOpen = false
    Dialog.Close()
    changed.Fire()
  }

  function ruleBaseRules(): readonly Rule[] {
    if (ruleKind === "repos") return draft.branches
    return draft.branches.slice(0, ruleIndex ?? draft.branches.length)
  }

  function ruleInherited(op: GitOp): { effect: Effect; hardDeny: boolean } {
    const config = {
      default: draft.default,
      branches: branchRulesConfig(ruleBaseRules()),
    }
    const branchName = rulePreviewBranch.trim() || undefined
    return resolveEffect(config, branchName, undefined, op)
  }

  function ruleCurrentErrors(): { branches: string | undefined; path: string | undefined } {
    const taken = ruleKind === "repos"
      ? draft.repos
          .filter((_, itemIndex) => itemIndex !== ruleIndex)
          .map((rule) => rule.matches[0])
          .filter((path): path is string => path !== undefined)
      : undefined
    return ruleErrors({ kind: ruleKind, matches: ruleMatches, takenPaths: taken })
  }

  function addRuleBranch(): void {
    if (!ruleDialogOpen || ruleKind !== "branches") return
    const name = ruleNewMatch.trim()
    if (name === "") {
      ruleAddError = "Enter a branch name."
      changed.Fire()
      return
    }
    if (ruleMatches.includes(name)) {
      ruleAddError = `${name} is already in this rule.`
      changed.Fire()
      return
    }
    const next = [...ruleMatches, name]
    ruleMatches = next
    ruleNewMatch = ""
    ruleAddError = undefined
    setRuleEditorText(ruleNewMatchEditor, "")
    if (!rulePreviewTouched && next.length === 1) {
      rulePreviewBranch = name
      setRuleEditorText(rulePreviewEditor, name)
    }
    changed.Fire()
  }

  function removeRuleBranch(index: number): void {
    const next = ruleMatches.filter((_, itemIndex) => itemIndex !== index)
    ruleMatches = next
    if (!rulePreviewTouched) {
      rulePreviewBranch = next[0] ?? "main"
      setRuleEditorText(rulePreviewEditor, rulePreviewBranch)
    }
    changed.Fire()
  }

  function setRuleOverrides(value: Partial<Record<GitOp, Effect>>): void {
    ruleOverrides = { ...value }
    changed.Fire()
  }

  function setRuleEffect(op: GitOp, value: "inherit" | Effect): void {
    const next = { ...ruleOverrides }
    if (value === "inherit") delete next[op]
    else next[op] = value
    ruleOverrides = next
    changed.Fire()
  }

  function saveRuleDialog(): void {
    const errors = ruleCurrentErrors()
    const selectionError = ruleKind === "branches" ? errors.branches : errors.path
    if (selectionError !== undefined) return
    const clean: Partial<Record<GitOp, Effect>> = {}
    for (const op of OPS) {
      if (ruleInherited(op).hardDeny) continue
      const effect = ruleOverrides[op]
      if (effect !== undefined) clean[op] = effect
    }
    const cleanMatches = ruleMatches.map((match) => match.trim()).filter((match) => match !== "")
    const names = ruleKind === "branches" ? cleanMatches : cleanMatches.slice(0, 1)
    const rule: Rule = { matches: names, overrides: clean }
    const kind = ruleKind
    const index = ruleIndex
    updateDraft((next) => {
      const list = [...next[kind]]
      if (index === undefined) list.push(rule)
      else list[index] = rule
      next[kind] = list
    })
    ruleDialogOpen = false
    Dialog.Close()
    changed.Fire()
  }

  function removeRuleFromDialog(): void {
    if (ruleIndex === undefined) return
    removeRule(ruleKind, ruleIndex)
    ruleDialogOpen = false
    Dialog.Close()
    changed.Fire()
  }

  // --- Settings page actions ----------------------------------------------
  function updateDraft(mutate: (next: DraftSettings) => void): void {
    const next = cloneSettings(draft as PluginSettings)
    mutate(next)
    draft = next
    dirty = true
    changed.Fire()
  }

  function discardDraft(): void {
    draft = cloneSettings(settings)
    dirty = false
    changed.Fire()
  }

  async function saveDraft(): Promise<void> {
    const next: PluginSettings = {
      ...draft,
      enabled: settings.enabled,
      debug: settings.debug,
      alwaysScope: settings.alwaysScope,
    }
    const saved = await sync.saveNow(next)
    if (!saved) return
    dirty = false
    draft = cloneSettings(settings)
    changed.Fire()
  }

  function toggleEnabled(enabled: boolean): void {
    sync.enqueue({ ...settings, enabled })
  }

  function changeAlwaysScope(scope: AlwaysScope): void {
    sync.enqueue({ ...settings, alwaysScope: scope })
  }

  function toggleDebug(enabled: boolean): void {
    sync.enqueue({ ...settings, debug: enabled })
  }

  function removeRule(kind: "branches" | "repos", index: number): void {
    updateDraft((next) => {
      next[kind] = next[kind].filter((_, itemIndex) => itemIndex !== index)
    })
  }

  function moveRule(index: number, delta: number): void {
    updateDraft((next) => {
      const target = index + delta
      if (target < 0 || target >= next.branches.length) return
      const [item] = next.branches.splice(index, 1)
      if (item !== undefined) next.branches.splice(target, 0, item)
    })
  }

  async function resetSettings(): Promise<void> {
    const confirmed = await Dialog.ConfirmAsync({
      title: "Reset Branch Guard settings?",
      body: "The stored policy is removed. Every git mutation is denied until you configure a new policy. Stored approvals are kept.",
      confirmLabel: "Reset",
      destructive: true,
    })
    if (!confirmed) return
    const saved = await sync.reset()
    if (!saved) return
    dirty = false
    draft = cloneSettings(settings)
    await refreshDebugInfo()
    await refreshApprovalStats()
    changed.Fire()
  }

  async function purgeApprovals(): Promise<void> {
    const total = approvalStats?.entries ?? 0
    const confirmed = await Dialog.ConfirmAsync({
      title: `Purge all ${total} approvals?`,
      body: "This removes Branch Guard's approval mirror across every project and session. The host's own saved rules are not changed. This cannot be undone.",
      confirmLabel: "Purge all",
      destructive: true,
    })
    if (!confirmed) return
    try {
      await api.approvalPurge(activeServer)
      await refreshApprovalStats()
      Toast.Success("Branch Guard", "All approvals purged.")
    } catch (cause) {
      approvalError = errorText(cause)
    }
    changed.Fire()
  }

  // --- Debug ---------------------------------------------------------------
  async function refreshDebugInfo(): Promise<void> {
    const server = activeServer
    try {
      const next = await api.debugInfo(server)
      if (server === activeServer) debugInfo = next
    } catch {
      // Keep the last known value; the connection error reports outages.
    }
    changed.Fire()
  }

  function copyDebugPath(): void {
    const value = debugInfo?.path
    if (value === undefined) return
    try {
      System.CopyText(value)
      Toast.Info("Branch Guard", "Debug log path copied to the clipboard.")
    } catch {
      Toast.Error("Branch Guard", "Could not copy the debug log path.")
    }
  }

  function revealDebugPath(): void {
    const value = debugInfo?.path
    if (value === undefined) return
    try {
      System.Reveal(value)
    } catch {
      copyDebugPath()
    }
  }

  async function clearDebug(): Promise<void> {
    try {
      await api.clearDebug(activeServer)
      await refreshDebugInfo()
      Toast.Success("Branch Guard", "Debug log cleared.")
    } catch {
      Toast.Error("Branch Guard", "Could not clear the debug log.")
    }
    changed.Fire()
  }

  // --- Version and approval summary ---------------------------------------
  async function refreshVersion(): Promise<void> {
    const server = activeServer
    try {
      const next = await api.version(server)
      if (server === activeServer) {
        version = next
        versionError = next === ""
      }
    } catch {
      if (server === activeServer) {
        version = ""
        versionError = true
      }
    }
    changed.Fire()
  }

  let approvalStatsRequest = 0
  async function refreshApprovalStats(): Promise<void> {
    const token = ++approvalStatsRequest
    try {
      const next = await api.approvalStats(activeServer)
      if (token !== approvalStatsRequest) return
      approvalStats = next
      approvalError = undefined
    } catch (cause) {
      if (token !== approvalStatsRequest) return
      approvalError = errorText(cause)
      if (approvalsDialogOpen) approvalsDialogError = approvalError
    }
    changed.Fire()
  }

  // --- Approvals dialog state ---------------------------------------------
  let approvalsDialogOpen = false
  let approvalsTab: ApprovalTab = "projects"
  let approvalsSort: ApprovalSort = "lastUsed"
  let approvalsSearch = ""
  let approvalsOwners: ApprovalOwnerSummary[] = []
  let approvalsNext: number | undefined
  let approvalsSelected: ApprovalOwnerSummary | undefined
  let approvalsParentProject: ApprovalOwnerSummary | undefined
  let approvalsEntries: ApprovalEntryView[] = []
  let approvalsEntryNext: number | undefined
  let approvalsProjectSessions: ApprovalOwnerSummary[] = []
  let approvalsProjectSessionNext: number | undefined
  let approvalsHits: ApprovalEntryView[] = []
  let approvalsHitNext: number | undefined
  let approvalsNames: Record<string, string> = {}
  let approvalsDialogError: string | undefined
  let approvalsBusy = false
  let approvalsSearchTimer: TaskHandle | undefined
  let ownersRequest = 0
  let entriesRequest = 0
  let hitsRequest = 0
  let projectSessionsRequest = 0

  function clearApprovalsTimer(): void {
    if (approvalsSearchTimer !== undefined) {
      task.cancel(approvalsSearchTimer)
      approvalsSearchTimer = undefined
    }
  }

  async function loadApprovalNames(): Promise<void> {
    const server = activeServer
    const names = await api.projectNames(server)
    if (server === activeServer && approvalsDialogOpen) {
      approvalsNames = names
      changed.Fire()
    }
  }

  async function loadApprovalOwners(reset: boolean): Promise<void> {
    const token = ++ownersRequest
    approvalsBusy = true
    approvalsDialogError = undefined
    changed.Fire()
    try {
      const query = approvalsSearch.trim()
      const page = await api.approvalOwners({
        scope: approvalsTab === "projects" ? "project" : "session",
        ...(query === "" ? {} : { search: query }),
        sort: approvalsSort,
        offset: reset ? 0 : approvalsOwners.length,
        limit: OWNER_PAGE,
      }, activeServer)
      if (token !== ownersRequest) return
      approvalsOwners = reset ? page.owners : [...approvalsOwners, ...page.owners]
      approvalsNext = page.next
    } catch (cause) {
      if (token === ownersRequest) approvalsDialogError = errorText(cause)
    } finally {
      if (token === ownersRequest) {
        approvalsBusy = false
        changed.Fire()
      }
    }
  }

  async function loadApprovalEntries(owner: ApprovalOwnerSummary, reset: boolean): Promise<void> {
    const token = ++entriesRequest
    approvalsBusy = true
    approvalsDialogError = undefined
    changed.Fire()
    try {
      const page = await api.approvalEntries({
        scope: owner.scope,
        ownerID: owner.ownerID,
        offset: reset ? 0 : approvalsEntries.length,
        limit: ENTRY_PAGE,
      }, activeServer)
      if (token !== entriesRequest) return
      if (page.owner === undefined) {
        approvalsSelected = undefined
        approvalsParentProject = undefined
        approvalsEntries = []
        approvalsEntryNext = undefined
        if (approvalsSearch.trim() !== "") await loadApprovalHits(true)
        else await loadApprovalOwners(true)
        return
      }
      approvalsSelected = page.owner
      approvalsEntries = reset ? page.entries : [...approvalsEntries, ...page.entries]
      approvalsEntryNext = page.next
    } catch (cause) {
      if (token === entriesRequest) approvalsDialogError = errorText(cause)
    } finally {
      if (token === entriesRequest) {
        approvalsBusy = false
        changed.Fire()
      }
    }
  }

  async function loadApprovalProjectSessions(projectID: string, reset: boolean): Promise<void> {
    const token = ++projectSessionsRequest
    try {
      const page = await api.approvalOwners({
        scope: "session",
        projectID,
        sort: "lastUsed",
        offset: reset ? 0 : approvalsProjectSessions.length,
        limit: OWNER_PAGE,
      }, activeServer)
      if (token !== projectSessionsRequest) return
      approvalsProjectSessions = reset ? page.owners : [...approvalsProjectSessions, ...page.owners]
      approvalsProjectSessionNext = page.next
    } catch (cause) {
      if (token === projectSessionsRequest) approvalsDialogError = errorText(cause)
    }
    changed.Fire()
  }

  async function loadApprovalHits(reset: boolean): Promise<void> {
    const query = approvalsSearch.trim()
    if (query === "") {
      approvalsHits = []
      approvalsHitNext = undefined
      changed.Fire()
      return
    }
    const token = ++hitsRequest
    approvalsBusy = true
    approvalsDialogError = undefined
    changed.Fire()
    try {
      const page = await api.approvalSearch({
        query,
        offset: reset ? 0 : approvalsHits.length,
        limit: OWNER_PAGE,
      }, activeServer)
      if (token !== hitsRequest) return
      approvalsHits = reset ? page.entries : [...approvalsHits, ...page.entries]
      approvalsHitNext = page.next
    } catch (cause) {
      if (token === hitsRequest) approvalsDialogError = errorText(cause)
    } finally {
      if (token === hitsRequest) {
        approvalsBusy = false
        changed.Fire()
      }
    }
  }

  async function refreshApprovalsDialog(): Promise<void> {
    await refreshApprovalStats()
    if (approvalsSelected !== undefined) {
      await loadApprovalEntries(approvalsSelected, true)
      if (approvalsSelected.scope === "project") {
        await loadApprovalProjectSessions(approvalsSelected.projectID, true)
      }
    } else if (approvalsSearch.trim() !== "") {
      await loadApprovalHits(true)
    } else {
      await loadApprovalOwners(true)
    }
  }

  function openApprovalsOwner(owner: ApprovalOwnerSummary, parent?: ApprovalOwnerSummary): void {
    approvalsParentProject = parent
    approvalsSelected = owner
    approvalsEntries = []
    approvalsEntryNext = undefined
    approvalsProjectSessions = []
    approvalsProjectSessionNext = undefined
    changed.Fire()
    void loadApprovalEntries(owner, true)
    if (owner.scope === "project") void loadApprovalProjectSessions(owner.projectID, true)
  }

  function approvalsBack(): void {
    const parent = approvalsParentProject
    if (parent !== undefined) {
      approvalsParentProject = undefined
      openApprovalsOwner(parent)
      return
    }
    approvalsSelected = undefined
    approvalsEntries = []
    approvalsEntryNext = undefined
    approvalsProjectSessions = []
    approvalsProjectSessionNext = undefined
    changed.Fire()
    if (approvalsSearch.trim() !== "") void loadApprovalHits(true)
    else void loadApprovalOwners(true)
  }

  function openOwnerFromEntry(entry: ApprovalEntryView): void {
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
    approvalsParentProject = undefined
    approvalsSelected = owner
    approvalsEntries = []
    approvalsEntryNext = undefined
    approvalsProjectSessions = []
    approvalsProjectSessionNext = undefined
    changed.Fire()
    void loadApprovalEntries(owner, true)
  }

  function setApprovalsTab(tab: ApprovalTab): void {
    approvalsTab = tab
    approvalsSelected = undefined
    approvalsParentProject = undefined
    approvalsEntries = []
    changed.Fire()
    void loadApprovalOwners(true)
  }

  function setApprovalsSort(sort: ApprovalSort): void {
    approvalsSort = sort
    changed.Fire()
    void loadApprovalOwners(true)
  }

  async function removeApprovalEntry(entry: ApprovalEntryView): Promise<void> {
    const confirmed = await Dialog.ConfirmAsync({
      title: "Remove this approval?",
      body: `Branch Guard will ask again for git ${entry.op}. The host's own saved rule is not changed.`,
      confirmLabel: "Remove",
      destructive: true,
    })
    if (!confirmed) return
    try {
      await api.approvalRemove({
        scope: entry.scope,
        ownerID: entry.ownerID,
        entryID: entry.id,
      }, activeServer)
      await refreshApprovalsDialog()
    } catch (cause) {
      approvalsDialogError = errorText(cause)
      changed.Fire()
    }
  }

  async function removeApprovalOwner(owner: ApprovalOwnerSummary): Promise<void> {
    const project = owner.scope === "project"
    const confirmed = await Dialog.ConfirmAsync({
      title: project
        ? `Remove all approvals in ${ownerTitle(owner, approvalsNames)}?`
        : `Remove all approvals for ${ownerTitle(owner, approvalsNames)}?`,
      body: project
        ? "This removes the project's approvals and every session approval in the project. The host's own saved rules are not changed."
        : "Branch Guard will ask again for these operations. The host's own saved rules are not changed.",
      confirmLabel: "Remove all",
      destructive: true,
    })
    if (!confirmed) return
    try {
      if (project) await api.approvalRemoveProject(owner.projectID, activeServer)
      else await api.approvalRemoveOwner({ scope: owner.scope, ownerID: owner.ownerID }, activeServer)
      if (approvalsSelected?.ownerID === owner.ownerID) approvalsBack()
      await refreshApprovalStats()
      await loadApprovalOwners(true)
    } catch (cause) {
      approvalsDialogError = errorText(cause)
      changed.Fire()
    }
  }

  async function removeApprovalProject(owner: ApprovalOwnerSummary): Promise<void> {
    const confirmed = await Dialog.ConfirmAsync({
      title: `Remove all approvals in ${ownerTitle(owner, approvalsNames)}?`,
      body: "This removes the project's approvals and every session approval in the project. The host's own saved rules are not changed.",
      confirmLabel: "Remove all",
      destructive: true,
    })
    if (!confirmed) return
    try {
      await api.approvalRemoveProject(owner.projectID, activeServer)
      approvalsBack()
      await refreshApprovalStats()
      await loadApprovalOwners(true)
    } catch (cause) {
      approvalsDialogError = errorText(cause)
      changed.Fire()
    }
  }

  async function purgeApprovalsFromDialog(): Promise<void> {
    const total = approvalStats?.entries ?? 0
    const confirmed = await Dialog.ConfirmAsync({
      title: `Purge all ${total} approvals?`,
      body: "This removes Branch Guard's approval mirror across every project and session. The host's own saved rules are not changed. This cannot be undone.",
      confirmLabel: "Purge all",
      destructive: true,
    })
    if (!confirmed) return
    try {
      await api.approvalPurge(activeServer)
      approvalsSelected = undefined
      approvalsParentProject = undefined
      approvalsEntries = []
      approvalsSearch = ""
      if (approvalsSearchEditor.Text() !== "") approvalsSearchEditor.SetText("")
      approvalsTab = "projects"
      await refreshApprovalStats()
      await loadApprovalOwners(true)
      Toast.Success("Branch Guard", "All approvals purged.")
    } catch (cause) {
      approvalsDialogError = errorText(cause)
      changed.Fire()
    }
  }

  function openApprovalsDialog(): void {
    approvalsDialogOpen = true
    approvalsTab = "projects"
    approvalsSort = "lastUsed"
    approvalsSearch = ""
    approvalsOwners = []
    approvalsNext = undefined
    approvalsSelected = undefined
    approvalsParentProject = undefined
    approvalsEntries = []
    approvalsEntryNext = undefined
    approvalsProjectSessions = []
    approvalsProjectSessionNext = undefined
    approvalsHits = []
    approvalsHitNext = undefined
    approvalsNames = {}
    approvalsDialogError = undefined
    approvalsBusy = false
    clearApprovalsTimer()
    if (approvalsSearchEditor.Text() !== "") approvalsSearchEditor.SetText("")
    ownersRequest += 1
    entriesRequest += 1
    hitsRequest += 1
    projectSessionsRequest += 1
    Dialog.Open(APPROVALS_DIALOG)
    changed.Fire()
    void loadApprovalNames()
    void refreshApprovalStats()
    void loadApprovalOwners(true)
  }

  function closeApprovalsDialog(): void {
    approvalsDialogOpen = false
    clearApprovalsTimer()
    Dialog.Close()
    changed.Fire()
  }

  function handleApprovalsEvent(): void {
    if (!approvalsDialogOpen || !Dialog.IsOpen(APPROVALS_DIALOG)) {
      void refreshApprovalStats()
      return
    }
    void (async () => {
      await refreshApprovalStats()
      if (approvalsSelected !== undefined) {
        await loadApprovalEntries(approvalsSelected, true)
        if (approvalsSelected.scope === "project") {
          await loadApprovalProjectSessions(approvalsSelected.projectID, true)
        }
      } else if (approvalsSearch.trim() !== "") {
        await loadApprovalHits(true)
      } else {
        await loadApprovalOwners(true)
      }
    })()
  }

  function scheduleApprovalsSearch(): void {
    clearApprovalsTimer()
    if (approvalsSelected !== undefined) return
    approvalsSearchTimer = task.delay(0.2, () => {
      approvalsSearchTimer = undefined
      if (approvalsSelected !== undefined) return
      if (approvalsSearch.trim() === "") void loadApprovalOwners(true)
      else void loadApprovalHits(true)
    })
  }

  // --- Editor subscriptions -----------------------------------------------
  previewBranchEditor.Changed.Connect((text) => {
    if (text === previewBranch) return
    previewBranch = text
    changed.Fire()
  })
  previewDirectoryEditor.Changed.Connect((text) => {
    if (text === previewDirectory) return
    previewDirectoryTouched = true
    previewDirectory = text
    changed.Fire()
  })
  previewCommandEditor.Changed.Connect((text) => {
    if (text === previewCommand) return
    previewCommand = text
    changed.Fire()
  })
  policySearchEditor.Changed.Connect((text) => {
    if (!policyDialogOpen || text === policySearch) return
    policySearch = text
    changed.Fire()
  })
  rulePathEditor.Changed.Connect((text) => {
    if (!ruleDialogOpen || ruleKind !== "repos") return
    if (text === (ruleMatches[0] ?? "")) return
    ruleMatches = [text]
    changed.Fire()
  })
  ruleNewMatchEditor.Changed.Connect((text) => {
    if (!ruleDialogOpen || ruleKind !== "branches" || text === ruleNewMatch) return
    ruleNewMatch = text
    ruleAddError = undefined
    changed.Fire()
  })
  ruleNewMatchEditor.Submitted.Connect((text) => {
    if (!ruleDialogOpen || ruleKind !== "branches") return
    if (text !== ruleNewMatch) ruleNewMatch = text
    addRuleBranch()
  })
  rulePreviewEditor.Changed.Connect((text) => {
    if (!ruleDialogOpen || text === rulePreviewBranch) return
    rulePreviewTouched = true
    rulePreviewBranch = text
    changed.Fire()
  })
  ruleSearchEditor.Changed.Connect((text) => {
    if (!ruleDialogOpen || text === ruleSearch) return
    ruleSearch = text
    changed.Fire()
  })
  approvalsSearchEditor.Changed.Connect((text) => {
    if (!approvalsDialogOpen || text === approvalsSearch) return
    approvalsSearch = text
    changed.Fire()
    scheduleApprovalsSearch()
  })

  // Editors persist across a hot reload; align their text with our fresh state
  // so a stale value never renders differently from what the handlers read.
  setRuleEditorText(previewBranchEditor, previewBranch)
  setRuleEditorText(previewDirectoryEditor, previewDirectory)
  setRuleEditorText(previewCommandEditor, previewCommand)
  setRuleEditorText(policySearchEditor, policySearch)
  setRuleEditorText(rulePathEditor, "")
  setRuleEditorText(ruleNewMatchEditor, ruleNewMatch)
  setRuleEditorText(rulePreviewEditor, rulePreviewBranch)
  setRuleEditorText(ruleSearchEditor, ruleSearch)
  setRuleEditorText(approvalsSearchEditor, approvalsSearch)

  // --- Version/memo helpers ------------------------------------------------
  function settingsPageVersion(): string {
    return [
      changed.Version(),
      JSON.stringify(settings),
      JSON.stringify(draft),
      dirty,
      error ?? "",
      version,
      versionError,
      debugInfo?.path ?? "",
      debugInfo?.bytes ?? 0,
      approvalStats?.entries ?? 0,
      approvalStats?.projects ?? 0,
      approvalStats?.sessions ?? 0,
      approvalStats?.lastUsedAt ?? "",
      approvalError ?? "",
      currentDirectory ?? "",
      previewBranch,
      previewDirectory,
      previewCommand,
      previewBranchEditor.Version(),
      previewDirectoryEditor.Version(),
      previewCommandEditor.Version(),
    ].join("|")
  }

  function actionsVersion(): string {
    return [changed.Version(), settings.enabled, dirty].join("|")
  }

  function policyVersion(): string {
    return [
      changed.Version(),
      JSON.stringify(policyDraft),
      policySearch,
      policySearchEditor.Version(),
    ].join("|")
  }

  function ruleVersion(): string {
    return [
      changed.Version(),
      ruleKind,
      ruleIndex ?? "",
      JSON.stringify(ruleMatches),
      JSON.stringify(ruleOverrides),
      ruleNewMatch,
      ruleAddError ?? "",
      ruleSearch,
      rulePreviewBranch,
      rulePreviewTouched,
      currentDirectory ?? "",
      rulePathEditor.Version(),
      ruleNewMatchEditor.Version(),
      rulePreviewEditor.Version(),
      ruleSearchEditor.Version(),
    ].join("|")
  }

  function approvalsVersion(): string {
    return [
      changed.Version(),
      approvalsTab,
      approvalsSort,
      approvalsSearch,
      approvalsOwners.length,
      approvalsNext ?? "",
      approvalsSelected?.ownerID ?? "",
      approvalsParentProject?.ownerID ?? "",
      approvalsEntries.length,
      approvalsEntryNext ?? "",
      approvalsProjectSessions.length,
      approvalsProjectSessionNext ?? "",
      approvalsHits.length,
      approvalsHitNext ?? "",
      approvalStats?.entries ?? 0,
      approvalStats?.lastUsedAt ?? "",
      JSON.stringify(approvalsNames),
      approvalsDialogError ?? "",
      approvalsBusy,
      settings.alwaysScope,
      approvalsSearchEditor.Version(),
    ].join("|")
  }

  // --- Server and event binding -------------------------------------------
  let settingsEvents: Connection | undefined
  let approvalsEvents: Connection | undefined

  function acceptsServerEvent(event: { serverId?: string }): boolean {
    return activeServer === undefined || event.serverId === undefined || event.serverId === activeServer
  }

  function connectServerEvents(): void {
    settingsEvents?.Disconnect()
    approvalsEvents?.Disconnect()
    const eventOptions = activeServer === undefined ? undefined : { server: activeServer }
    settingsEvents = eventOptions === undefined
      ? Server.OnEvent(`rpc.${settingsContract.id}.updated`).Connect((event) => {
          if (acceptsServerEvent(event)) sync.handleEvent(event.data)
        })
      : Server.OnEvent(`rpc.${settingsContract.id}.updated`, eventOptions).Connect((event) => {
          if (acceptsServerEvent(event)) sync.handleEvent(event.data)
        })
    approvalsEvents = eventOptions === undefined
      ? Server.OnEvent(`rpc.${approvalsContract.id}.updated`).Connect((event) => {
          if (acceptsServerEvent(event)) handleApprovalsEvent()
        })
      : Server.OnEvent(`rpc.${approvalsContract.id}.updated`, eventOptions).Connect((event) => {
          if (acceptsServerEvent(event)) handleApprovalsEvent()
        })
  }

  function bindServer(): void {
    const nextServer = initialServer()
    const nextDirectory = Sessions.Routed()?.directory
    const serverChanged = nextServer !== activeServer
    const directoryChanged = nextDirectory !== currentDirectory
    activeServer = nextServer
    currentDirectory = nextDirectory
    if (directoryChanged && !previewDirectoryTouched) {
      previewDirectory = nextDirectory ?? ""
      setRuleEditorText(previewDirectoryEditor, previewDirectory)
    }
    if (serverChanged) {
      dirty = false
      draft = cloneSettings(settings)
      version = ""
      versionError = false
      debugInfo = undefined
      approvalStats = undefined
      approvalError = undefined
      if (policyDialogOpen || ruleDialogOpen || approvalsDialogOpen) {
        policyDialogOpen = false
        ruleDialogOpen = false
        approvalsDialogOpen = false
        clearApprovalsTimer()
        Dialog.Close()
      }
      sync.setServer(nextServer)
      connectServerEvents()
      void refreshVersion()
      void refreshDebugInfo()
      void refreshApprovalStats()
    }
    if (serverChanged || directoryChanged) changed.Fire()
  }

  // --- Initial load and subscriptions -------------------------------------
  connectServerEvents()
  void refreshVersion()
  void refreshDebugInfo()
  void refreshApprovalStats()
  void sync.refresh()

  Server.Connected.Connect((connected) => {
    if (!connected) return
    void sync.refresh()
    void refreshVersion()
    void refreshDebugInfo()
    handleApprovalsEvent()
  })
  Sessions.RoutedChanged.Connect(() => bindServer())
  Sessions.Changed.Connect(() => {
    const next = Sessions.Routed()?.directory
    if (next !== currentDirectory) {
      currentDirectory = next
      if (!previewDirectoryTouched) {
        previewDirectory = next ?? ""
        setRuleEditorText(previewDirectoryEditor, previewDirectory)
      }
      changed.Fire()
    }
  })
  Servers.Changed.Connect(() => bindServer())
  ctx.Disposing.Connect(() => {
    sync.stop()
    clearApprovalsTimer()
    settingsEvents?.Disconnect()
    approvalsEvents?.Disconnect()
  })

  // --- Contributions -------------------------------------------------------
  ctx.AddSettingsPage({
    id: "branch-guard",
    title: "Branch Guard",
    description:
      "Default → branch → repository. An operation without an override inherits the next layer; a Never in the default policy cannot be overridden. Settings are shared by every TUI and Desktop window.",
    entries: [
      { id: "branch-guard-enabled", title: "Enabled", description: "Enforce the policy." },
      { id: "branch-guard-default", title: "Default policy", description: "Baseline allow, ask and deny." },
      { id: "branch-guard-always-scope", title: "Always scope", description: "What Allow always means." },
      { id: "branch-guard-approvals", title: "Stored approvals", description: "Manage or purge saved approvals." },
      { id: "branch-guard-debug", title: "Debug logging", description: "Write diagnostic lines to the server log." },
      { id: "branch-guard-debug-path", title: "Log file", description: "The debug log path and size." },
      { id: "branch-guard-debug-clear", title: "Clear debug log", description: "Remove the current debug log file." },
      { id: "branch-guard-reset", title: "Reset settings", description: "Restore the built-in defaults." },
      { id: "branch-guard-version", title: "Version", description: "The installed plugin version." },
    ],
    renderActions: (view) =>
      view.Memo("branch-guard-actions", actionsVersion(), () =>
        settings.enabled ? (
          <SettingsPageActionsView
            dirty={dirty}
            onDiscard={discardDraft}
            onSave={() => void saveDraft()}
          />
        ) : null,
      ),
    render: (view) =>
      view.Memo("branch-guard-settings", settingsPageVersion(), () => (
        <SettingsPageView
          settings={settings}
          draft={draft}
          error={error}
          version={version}
          versionError={versionError}
          debugInfo={debugInfo}
          approvalStats={approvalStats}
          approvalError={approvalError}
          currentDirectory={currentDirectory}
          previewBranch={previewBranch}
          previewDirectory={previewDirectory}
          previewCommand={previewCommand}
          previewBranchEditor={previewBranchEditor}
          previewDirectoryEditor={previewDirectoryEditor}
          previewCommandEditor={previewCommandEditor}
          onRetry={() => {
            void sync.refresh(true)
            void refreshVersion()
            void refreshDebugInfo()
            void refreshApprovalStats()
          }}
          onToggleEnabled={toggleEnabled}
          onAlwaysScope={changeAlwaysScope}
          onDebugToggle={toggleDebug}
          onOpenDefault={openPolicyDialog}
          onOpenRule={openRuleDialog}
          onRemoveRule={removeRule}
          onMoveRule={moveRule}
          onOpenApprovals={openApprovalsDialog}
          onPurgeApprovals={() => void purgeApprovals()}
          onCopyDebug={copyDebugPath}
          onRevealDebug={revealDebugPath}
          onClearDebug={() => void clearDebug()}
          onReset={() => void resetSettings()}
          onPreviewUseCurrent={() => {
            const value = currentDirectory ?? ""
            previewDirectoryTouched = true
            previewDirectory = value
            setRuleEditorText(previewDirectoryEditor, value)
            changed.Fire()
          }}
        />
      )),
  })

  ctx.AddCommand({
    id: "settings",
    title: "Branch Guard settings",
    description: "Default, branch and repository policies",
    group: "Branch Guard",
    run: () => Layout.OpenSettings("branch-guard"),
  })

  ctx.AddDialog({
    id: POLICY_DIALOG,
    title: "Default policy",
    size: "x-large",
    onDismiss: () => {
      policyDialogOpen = false
      changed.Fire()
    },
    render: (view) =>
      view.Memo("branch-guard-policy-dialog", policyVersion(), () => (
        <PolicyEditorView
          policy={policyDraft}
          search={policySearch}
          searchEditor={policySearchEditor}
          onChange={(op, setting) => {
            policyDraft = applyDefaultSetting(policyDraft, op, setting)
            changed.Fire()
          }}
          onSave={savePolicyDialog}
          onCancel={closePolicyDialog}
        />
      )),
  })

  function addRuleDialog(id: string, title: string): void {
    ctx.AddDialog({
      id,
      title,
      size: "x-large",
      onDismiss: () => {
        ruleDialogOpen = false
        changed.Fire()
      },
      render: (view) =>
        view.Memo("branch-guard-rule-dialog", ruleVersion(), () => {
          const baseRules = ruleBaseRules()
          const errors = ruleCurrentErrors()
          const selectionError = ruleKind === "branches" ? errors.branches : errors.path
          return (
            <RuleEditorView
              kind={ruleKind}
              matches={ruleMatches}
              overrides={ruleOverrides}
              newMatch={ruleNewMatch}
              addError={ruleAddError}
              search={ruleSearch}
              previewBranch={rulePreviewBranch}
              pathError={errors.path}
              selectionError={selectionError}
              showPreview={baseRules.length > 0}
              currentDirectory={currentDirectory}
              baseRules={baseRules}
              defaultPolicy={draft.default}
              pathEditor={rulePathEditor}
              newMatchEditor={ruleNewMatchEditor}
              previewEditor={rulePreviewEditor}
              searchEditor={ruleSearchEditor}
              onUseCurrent={() => {
                const value = currentDirectory ?? ""
                ruleMatches = [value]
                setRuleEditorText(rulePathEditor, value)
                changed.Fire()
              }}
              onAddBranch={addRuleBranch}
              onRemoveBranch={removeRuleBranch}
              onSetOverrides={setRuleOverrides}
              onEffect={setRuleEffect}
              onSave={saveRuleDialog}
              onRemove={ruleIndex === undefined ? undefined : removeRuleFromDialog}
              onCancel={closeRuleDialog}
            />
          )
        }),
    })
  }
  addRuleDialog(RULE_DIALOG_BRANCH, "Edit branch rule")
  addRuleDialog(RULE_DIALOG_REPO, "Edit repository rule")

  ctx.AddDialog({
    id: APPROVALS_DIALOG,
    title: "Manage approvals",
    size: "x-large",
    onDismiss: () => {
      approvalsDialogOpen = false
      clearApprovalsTimer()
      changed.Fire()
    },
    render: (view) =>
      view.Memo("branch-guard-approvals-dialog", approvalsVersion(), () => (
        <ApprovalsDialogView
          scope={settings.alwaysScope}
          tab={approvalsTab}
          sort={approvalsSort}
          search={approvalsSearch}
          owners={approvalsOwners}
          next={approvalsNext}
          selected={approvalsSelected}
          parentProject={approvalsParentProject}
          entries={approvalsEntries}
          entryNext={approvalsEntryNext}
          projectSessions={approvalsProjectSessions}
          projectSessionNext={approvalsProjectSessionNext}
          hits={approvalsHits}
          hitNext={approvalsHitNext}
          stats={approvalStats}
          names={approvalsNames}
          error={approvalsDialogError}
          busy={approvalsBusy}
          searchEditor={approvalsSearchEditor}
          onSortChange={setApprovalsSort}
          onTabChange={setApprovalsTab}
          onLoadMoreOwners={() => void loadApprovalOwners(false)}
          onLoadMoreEntries={() => {
            if (approvalsSelected !== undefined) void loadApprovalEntries(approvalsSelected, false)
          }}
          onLoadMoreProjectSessions={() => {
            if (approvalsSelected !== undefined && approvalsSelected.scope === "project") {
              void loadApprovalProjectSessions(approvalsSelected.projectID, false)
            }
          }}
          onLoadMoreHits={() => void loadApprovalHits(false)}
          onRetry={() => void refreshApprovalsDialog()}
          onManageOwner={openApprovalsOwner}
          onRemoveOwner={(owner) => void removeApprovalOwner(owner)}
          onRemoveProject={(owner) => void removeApprovalProject(owner)}
          onRemoveEntry={(entry) => void removeApprovalEntry(entry)}
          onOpenOwnerFromEntry={openOwnerFromEntry}
          onBack={approvalsBack}
          onClose={closeApprovalsDialog}
          onPurgeAll={() => void purgeApprovalsFromDialog()}
        />
      )),
  })
})
