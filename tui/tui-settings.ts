import type { Context } from "@opencode/plugin/tui/context"
import { OPS, defaultSetting, type DefaultSetting, type Effect, type GitOp } from "../gui/lib/core"
import { ALWAYS_SCOPE_LABEL, EFFECT_LABEL, allOverrides, opCategory, policySummary, repositoryPathError, ruleLabel, ruleSummary, setDefaultSetting, type AlwaysScope, type PluginSettings, type Rule } from "../gui/lib/settings"
import { activeLabel, alwaysScopeDescription, basename, entryDescription, formatWhen, ownerSubtitle, ownerTitle } from "../gui/lib/approval-format"
import type { ApprovalEntryView, ApprovalOwnerSummary, ApprovalStats } from "../gui/lib/approvals"
import type { ApprovalsClient } from "./approvals-client"
import { formatBytes, type DebugInfo } from "./debug-client"
import { errorText } from "../gui/lib/errors"
import { PLUGIN_VERSION } from "./version"

/** The state the settings dialog reads and writes. */
export type SettingsDialogState = {
  readonly settings: () => PluginSettings
  save(next: PluginSettings): Promise<void>
  reset(): Promise<void>
  readonly debugInfo: () => DebugInfo | undefined
  clearDebug(): Promise<void>
  readonly approvals: ApprovalsClient
  readonly approvalsStats: () => ApprovalStats | undefined
  refreshApprovals(): Promise<void>
}

type MainChoice =
  | "enabled"
  | "default"
  | "branches"
  | "repos"
  | "alwaysScope"
  | "approvals"
  | "debug"
  | "debugInfo"
  | "debugClear"
  | "reset"
  | "done"
type RuleChoice = number | "add" | "done"
type DefaultOpChoice = GitOp | "done"
type RuleOpChoice = GitOp | "done"
type RuleMenuChoice = "names" | "operations" | "moveUp" | "moveDown" | "inheritAll" | "denyAll" | "remove" | "done"
type EffectChoice = "inherit" | Effect

const DEFAULT_LABEL: Record<DefaultSetting, string> = {
  allow: "allow",
  ask: "ask",
  never: "never (hard deny)",
  unset: "not set (deny unless a rule allows)",
}

function rulesLabel(key: "branches" | "repos"): string {
  return key === "branches" ? "branch" : "repository"
}

function inheritedLabel(settings: PluginSettings, key: "branches" | "repos", op: GitOp): string {
  const setting = defaultSetting(settings.default, op)
  if (setting === "never") return "never (hard deny)"
  if (key === "repos") {
    return settings.branches.length > 0 ? "branch rules or default" : DEFAULT_LABEL[setting]
  }
  return "earlier branch rules or default"
}

function ruleOpDescription(settings: PluginSettings, key: "branches" | "repos", rule: Rule, op: GitOp): string {
  const override = rule.overrides[op]
  return override === undefined ? `Inherit (${inheritedLabel(settings, key, op)})` : EFFECT_LABEL[override]
}

async function editDefault(ctx: Context, state: SettingsDialogState): Promise<void> {
  for (;;) {
    const current = state.settings()
    const op = await ctx.ui.dialog.select<DefaultOpChoice>({
      title: "Default policy",
      placeholder: "Filter operations",
      options: [
        ...OPS.map((op) => ({
          title: op,
          value: op,
          description: DEFAULT_LABEL[defaultSetting(current.default, op)],
          category: opCategory(op),
        })),
        { title: "Done", value: "done", category: "Actions" },
      ],
    })
    if (op === undefined || op === "done") return

    const setting = await ctx.ui.dialog.select<DefaultSetting>({
      title: `Default for ${op}`,
      options: [
        { title: "Not set", value: "unset", description: "Denied by default; a rule may allow it" },
        { title: "Allow", value: "allow", description: "Runs without prompting" },
        { title: "Ask", value: "ask", description: "Prompts for approval" },
        { title: "Never", value: "never", description: "Hard deny; no rule can allow it" },
      ],
      current: defaultSetting(current.default, op),
    })
    if (setting === undefined) continue

    await state.save({ ...current, default: setDefaultSetting(current.default, op, setting) })
  }
}

async function addRule(ctx: Context, state: SettingsDialogState, key: "branches" | "repos"): Promise<void> {
  const current = state.settings()
  const matches: string[] = []

  if (key === "branches") {
    for (;;) {
      const value = await ctx.ui.dialog.prompt({
        title: matches.length === 0 ? "Branch name" : "Another branch name",
        description:
          matches.length === 0
            ? "The exact branch this rule applies to. Add more branches next, or leave empty to finish."
            : "Add another exact branch name, or leave empty to finish.",
      })
      if (value === undefined) {
        if (matches.length === 0) return
        break
      }
      const name = value.trim()
      if (name === "") {
        if (matches.length === 0) {
          await ctx.ui.dialog.alert({ title: "A branch name is required", message: "No rule was added." })
          return
        }
        break
      }
      if (matches.includes(name)) {
        await ctx.ui.dialog.alert({ title: "Duplicate branch", message: `${name} is already in this rule.` })
        continue
      }
      matches.push(name)
    }
  } else {
    const value = await ctx.ui.dialog.prompt({
      title: "Repository path",
      description: "The absolute session directory this rule applies to.",
    })
    if (value === undefined) return
    const name = value.trim()
    if (name === "") {
      await ctx.ui.dialog.alert({ title: "A path is required", message: "No rule was added." })
      return
    }
    const error = repositoryPathError(name)
    if (error !== undefined) {
      await ctx.ui.dialog.alert({ title: "Invalid repository path", message: `${error} No rule was added.` })
      return
    }
    if (current.repos.some((rule) => rule.matches[0] === name)) {
      await ctx.ui.dialog.alert({ title: "Duplicate rule", message: `A rule for ${name} already exists. No rule was added.` })
      return
    }
    matches.push(name)
  }

  const rule: Rule = { matches, overrides: {} }
  await state.save({ ...current, [key]: [...current[key], rule] })
  await editRule(ctx, state, key, current[key].length)
}

async function editRule(
  ctx: Context,
  state: SettingsDialogState,
  key: "branches" | "repos",
  index: number,
): Promise<void> {
  for (;;) {
    const current = state.settings()
    const rule = current[key][index]
    if (rule === undefined) return

    const choice = await ctx.ui.dialog.select<RuleMenuChoice>({
      title: key === "branches" ? `Branch rule: ${ruleLabel(rule, key)}` : `Repository rule: ${ruleLabel(rule, key)}`,
      options: [
        {
          title: key === "branches" ? "Branches" : "Path",
          value: "names",
          description: ruleLabel(rule, key),
        },
        { title: "Operations", value: "operations", description: ruleSummary(rule) },
        ...(key === "branches"
          ? [
              {
                title: "Move up",
                value: "moveUp" as const,
                description: index === 0 ? "Already first" : "Earlier in the override order",
                disabled: index === 0,
              },
              {
                title: "Move down",
                value: "moveDown" as const,
                description: index === current[key].length - 1 ? "Already last" : "Later in the override order",
                disabled: index === current[key].length - 1,
              },
            ]
          : []),
        { title: "Clear overrides", value: "inheritAll", description: "Inherit every operation again" },
        { title: "Deny all operations", value: "denyAll", description: "Set every operation to Deny" },
        { title: "Remove rule", value: "remove" },
        { title: "Done", value: "done" },
      ],
    })
    if (choice === undefined || choice === "done") return

    if (choice === "remove") {
      await removeRule(ctx, state, key, index, rule)
      return
    }
    if (choice === "names") {
      if (key === "branches") await editBranchNames(ctx, state, key, index)
      else await editRepositoryPath(ctx, state, key, index)
      continue
    }
    if (choice === "operations") {
      await editRuleOps(ctx, state, key, index)
      continue
    }
    if (choice === "moveUp" || choice === "moveDown") {
      const target = index + (choice === "moveUp" ? -1 : 1)
      if (target < 0 || target >= current[key].length) continue
      const next = [...current[key]]
      const [item] = next.splice(index, 1)
      if (item === undefined) continue
      next.splice(target, 0, item)
      await state.save({ ...current, [key]: next })
      index = target
      continue
    }
    if (choice === "inheritAll" || choice === "denyAll") {
      if (choice === "denyAll") {
        const confirmed = await ctx.ui.dialog.confirm({
          title: "Deny every operation in this rule?",
          message: "The rule will deny every known git mutation except those a later rule or repository override sets.",
          label: { confirm: "Deny all", cancel: "Cancel" },
        })
        if (!confirmed) continue
      }
      const overrides = choice === "denyAll" ? allOverrides("deny") : {}
      const next = current[key].map((item, itemIndex): Rule =>
        itemIndex === index ? { ...item, overrides } : item,
      )
      await state.save({ ...current, [key]: next })
    }
  }
}

async function editBranchNames(
  ctx: Context,
  state: SettingsDialogState,
  key: "branches" | "repos",
  index: number,
): Promise<void> {
  for (;;) {
    const current = state.settings()
    const rule = current[key][index]
    if (rule === undefined) return

    const choice = await ctx.ui.dialog.select<"add" | number | "done">({
      title: `Branches for ${ruleLabel(rule, key)}`,
      options: [
        ...rule.matches.map((name, branchIndex) => ({
          title: name,
          value: branchIndex,
          description: "Remove this branch",
          category: "Branches",
        })),
        { title: "Add branch", value: "add" as const, category: "Actions" },
        { title: "Done", value: "done" as const, category: "Actions" },
      ],
    })
    if (choice === undefined || choice === "done") return

    if (choice === "add") {
      const value = await ctx.ui.dialog.prompt({
        title: "Branch name",
        description: "The exact branch name to add. It may also be in another rule; later rules override earlier ones.",
      })
      if (value === undefined) continue
      const name = value.trim()
      if (name === "") {
        await ctx.ui.dialog.alert({ title: "A branch name is required", message: "The rule was not changed." })
        continue
      }
      if (rule.matches.includes(name)) {
        await ctx.ui.dialog.alert({ title: "Duplicate branch", message: `${name} is already in this rule.` })
        continue
      }
      const next = current[key].map((item, itemIndex): Rule =>
        itemIndex === index ? { ...item, matches: [...item.matches, name] } : item,
      )
      await state.save({ ...current, [key]: next })
      continue
    }

    if (rule.matches.length <= 1) {
      await ctx.ui.dialog.alert({
        title: "At least one branch is required",
        message: "Add another branch before removing this one.",
      })
      continue
    }
    const name = rule.matches[choice]
    if (name === undefined) continue
    const confirmed = await ctx.ui.dialog.confirm({
      title: `Remove ${name}?`,
      message: "The rule stops applying to this branch.",
      label: { confirm: "Remove", cancel: "Cancel" },
    })
    if (!confirmed) continue
    const next = current[key].map((item, itemIndex): Rule =>
      itemIndex === index
        ? { ...item, matches: item.matches.filter((_, branchIndex) => branchIndex !== choice) }
        : item,
    )
    await state.save({ ...current, [key]: next })
  }
}

async function editRepositoryPath(
  ctx: Context,
  state: SettingsDialogState,
  key: "branches" | "repos",
  index: number,
): Promise<void> {
  const current = state.settings()
  const rule = current[key][index]
  if (rule === undefined) return
  const value = await ctx.ui.dialog.prompt({
    title: "Repository path",
    value: rule.matches[0],
  })
  if (value === undefined) return
  const name = value.trim()
  if (name === "") {
    await ctx.ui.dialog.alert({ title: "A path is required", message: "The rule was not changed." })
    return
  }
  const error = repositoryPathError(name)
  if (error !== undefined) {
    await ctx.ui.dialog.alert({ title: "Invalid repository path", message: `${error} The rule was not changed.` })
    return
  }
  if (current.repos.some((item, itemIndex) => itemIndex !== index && item.matches[0] === name)) {
    await ctx.ui.dialog.alert({
      title: "Duplicate rule",
      message: `A rule for ${name} already exists. The rule was not changed.`,
    })
    return
  }
  const next = current[key].map((item, itemIndex): Rule =>
    itemIndex === index ? { ...item, matches: [name] } : item,
  )
  await state.save({ ...current, [key]: next })
}

async function editRuleOps(
  ctx: Context,
  state: SettingsDialogState,
  key: "branches" | "repos",
  index: number,
): Promise<void> {
  for (;;) {
    const current = state.settings()
    const rule = current[key][index]
    if (rule === undefined) return

    const op = await ctx.ui.dialog.select<RuleOpChoice>({
      title: `Operations for ${ruleLabel(rule, key)}`,
      placeholder: "Filter operations",
      options: [
        ...OPS.map((op) => ({
          title: op,
          value: op,
          description: ruleOpDescription(current, key, rule, op),
          category: opCategory(op),
        })),
        { title: "Done", value: "done", category: "Actions" },
      ],
    })
    if (op === undefined || op === "done") return

    const hardDeny = defaultSetting(current.default, op) === "never"
    const effect = await ctx.ui.dialog.select<EffectChoice>({
      title: `Effect for ${op}`,
      options: [
        {
          title: "Inherit",
          value: "inherit",
          description: `Use ${inheritedLabel(current, key, op)}`,
        },
        { title: "Allow", value: "allow", description: "Runs without prompting", disabled: hardDeny },
        { title: "Ask", value: "ask", description: "Prompts for approval", disabled: hardDeny },
        { title: "Deny", value: "deny", description: "Blocked in this rule" },
      ],
      current: rule.overrides[op] ?? "inherit",
    })
    if (effect === undefined) continue

    const overrides: Partial<Record<GitOp, Effect>> = { ...rule.overrides }
    if (effect === "inherit") delete overrides[op]
    else overrides[op] = effect

    const next = current[key].map((item, itemIndex): Rule =>
      itemIndex === index ? { ...item, overrides } : item,
    )
    await state.save({ ...current, [key]: next })
  }
}

async function removeRule(
  ctx: Context,
  state: SettingsDialogState,
  key: "branches" | "repos",
  index: number,
  rule: Rule,
): Promise<void> {
  const confirmed = await ctx.ui.dialog.confirm({
    title: `Remove the rule for ${ruleLabel(rule, key)}?`,
    message: "The rule is removed from the shared settings.",
    label: { confirm: "Remove", cancel: "Cancel" },
  })
  if (!confirmed) return
  const current = state.settings()
  await state.save({ ...current, [key]: current[key].filter((_, itemIndex) => itemIndex !== index) })
}

async function editRules(
  ctx: Context,
  state: SettingsDialogState,
  key: "branches" | "repos",
): Promise<void> {
  for (;;) {
    const current = state.settings()
    const rules = current[key]
    const choice = await ctx.ui.dialog.select<RuleChoice>({
      title: key === "branches" ? "Branch rules" : "Repository rules",
      placeholder: rules.length === 0 ? `No ${rulesLabel(key)} rules` : "Filter rules",
      options: [
        ...rules.map((rule, index) => ({
          title: ruleLabel(rule, key),
          value: index,
          description: ruleSummary(rule),
          category: "Rules",
        })),
        { title: `Add ${rulesLabel(key)} rule`, value: "add" as const, category: "Actions" },
        { title: "Done", value: "done" as const, category: "Actions" },
      ],
    })
    if (choice === undefined || choice === "done") return
    if (choice === "add") {
      await addRule(ctx, state, key)
      continue
    }
    await editRule(ctx, state, key, choice)
  }
}

async function reset(ctx: Context, state: SettingsDialogState): Promise<void> {
  const confirmed = await ctx.ui.dialog.confirm({
    title: "Reset Branch Guard settings?",
    message:
      "The stored policy is removed. Every git mutation is denied until you configure a new policy. Stored approvals are kept.",
    label: { confirm: "Reset", cancel: "Cancel" },
  })
  if (confirmed) await state.reset()
}

function approvalsSummary(stats: ApprovalStats | undefined, scope: AlwaysScope): string {
  if (stats === undefined) return "loading…"
  if (stats.entries === 0) return "none"
  const base = `${stats.entries} (${stats.projects} project${stats.projects === 1 ? "" : "s"}, ${stats.sessions} session${stats.sessions === 1 ? "" : "s"})`
  return scope === "none" ? `${base} · not in use` : base
}

function approvalMessage(cause: unknown): string {
  return errorText(cause)
}

async function editAlwaysScope(ctx: Context, state: SettingsDialogState): Promise<void> {
  const current = state.settings()
  const scope = await ctx.ui.dialog.select<AlwaysScope>({
    title: "Always scope",
    options: [
      { title: "Ignore in Branch Guard", value: "none", description: alwaysScopeDescription("none") },
      { title: "Apply to this project", value: "project", description: alwaysScopeDescription("project") },
      { title: "Apply to this session", value: "session", description: alwaysScopeDescription("session") },
    ],
    current: current.alwaysScope,
  })
  if (scope === undefined) return
  await state.save({ ...current, alwaysScope: scope })
}

async function showEntry(
  ctx: Context,
  state: SettingsDialogState,
  entry: ApprovalEntryView,
): Promise<boolean> {
  const choice = await ctx.ui.dialog.select<"remove" | "back">({
    title: entry.op,
    options: [
      {
        title: "Remove this approval",
        value: "remove",
        description: "Branch Guard will ask again for this git operation.",
      },
      { title: "Back", value: "back" },
    ],
  })
  if (choice !== "remove") return false
  const confirmed = await ctx.ui.dialog.confirm({
    title: "Remove this approval?",
    message: `Branch Guard will ask again for git ${entry.op}. The host's own saved rule is not changed.`,
    label: { confirm: "Remove", cancel: "Cancel" },
  })
  if (!confirmed) return false
  const removed = await state.approvals.remove({
    scope: entry.scope,
    ownerID: entry.ownerID,
    entryID: entry.id,
  })
  if (removed) {
    await state.refreshApprovals()
    ctx.ui.toast.show({ message: "Approval removed", variant: "success" })
  }
  return removed
}

async function showEntries(
  ctx: Context,
  state: SettingsDialogState,
  owner: ApprovalOwnerSummary,
  initial: ApprovalEntryView[],
  initialNext: number | undefined,
): Promise<void> {
  let list = [...initial]
  let next = initialNext
  let offset = list.length
  for (;;) {
    const choice = await ctx.ui.dialog.select<number | "more" | "removeAll" | "done">({
      title: `${owner.scope === "project" ? "Project" : "Session"} approvals · ${ownerTitle(owner)}`,
      placeholder: "Filter approvals",
      options: [
        ...list.map((entry, index) => ({
          title: entry.op,
          value: index,
          description: `${entryDescription(entry)} · ${activeLabel(entry, state.settings().alwaysScope)}`,
          category: "Approvals",
        })),
        ...(next === undefined
          ? []
          : [{ title: "Show more", value: "more" as const, category: "Actions" }]),
        {
          title: owner.scope === "project" ? "Remove all in this project" : "Remove all in this session",
          value: "removeAll" as const,
          category: "Actions",
        },
        { title: "Back", value: "done" as const, category: "Actions" },
      ],
    })
    if (choice === undefined || choice === "done") return
    if (choice === "more" && next !== undefined) {
      const page = await state.approvals.entries({
        scope: owner.scope,
        ownerID: owner.ownerID,
        offset,
        limit: 100,
      })
      list = [...list, ...page.entries]
      next = page.next
      offset += page.entries.length
      continue
    }
    if (choice === "removeAll") {
      const confirmed = await ctx.ui.dialog.confirm({
        title: owner.scope === "project" ? "Remove all approvals in this project?" : "Remove all approvals in this session?",
        message:
          owner.scope === "project"
            ? "This removes the project's approvals and every session approval in the project. The host's own saved rules are not changed."
            : "This removes every approval owned by this session. The host's own saved rules are not changed.",
        label: { confirm: "Remove all", cancel: "Cancel" },
      })
      if (!confirmed) continue
      if (owner.scope === "project") await state.approvals.removeProject(owner.projectID)
      else await state.approvals.removeOwner({ scope: owner.scope, ownerID: owner.ownerID })
      await state.refreshApprovals()
      ctx.ui.toast.show({ message: "Approvals removed", variant: "success" })
      return
    }
    if (typeof choice === "number") {
      const entry = list[choice]
      if (entry === undefined) continue
      if (await showEntry(ctx, state, entry)) {
        const page = await state.approvals.entries({
          scope: owner.scope,
          ownerID: owner.ownerID,
          offset: 0,
          limit: 100,
        })
        list = page.entries
        next = page.next
        offset = list.length
      }
    }
  }
}

async function showOwner(
  ctx: Context,
  state: SettingsDialogState,
  owner: ApprovalOwnerSummary,
): Promise<void> {
  if (owner.scope === "session") {
    const page = await state.approvals.entries({
      scope: "session",
      ownerID: owner.ownerID,
      offset: 0,
      limit: 100,
    })
    await showEntries(ctx, state, owner, page.entries, page.next)
    return
  }

  for (;;) {
    const page = await state.approvals.entries({
      scope: "project",
      ownerID: owner.ownerID,
      offset: 0,
      limit: 100,
    })
    const sessions = await state.approvals.owners({
      scope: "session",
      projectID: owner.projectID,
      sort: "lastUsed",
      offset: 0,
      limit: 100,
    })
    const choice = await ctx.ui.dialog.select<"entries" | "sessions" | "removeAll" | "done">({
      title: `Project · ${ownerTitle(owner)}`,
      options: [
        {
          title: `Project operations (${page.owner?.count ?? page.entries.length})`,
          value: "entries",
          description: "Approvals that apply to every session in this project.",
          category: "Browse",
        },
        {
          title: `Sessions (${sessions.owners.length})`,
          value: "sessions",
          description: "Approvals owned by one session and its subagents.",
          category: "Browse",
        },
        {
          title: "Remove all in this project",
          value: "removeAll",
          description: "Project and session approvals",
          category: "Actions",
        },
        { title: "Back", value: "done", category: "Actions" },
      ],
    })
    if (choice === undefined || choice === "done") return
    if (choice === "entries") {
      await showEntries(ctx, state, owner, page.entries, page.next)
      continue
    }
    if (choice === "sessions") {
      if (sessions.owners.length === 0) {
        await ctx.ui.dialog.alert({
          title: "No session approvals",
          message: "This project has no session-scoped approvals.",
        })
        continue
      }
      const index = await ctx.ui.dialog.select<number | "back">({
        title: `Session approvals · ${ownerTitle(owner)}`,
        placeholder: "Filter sessions",
        options: [
          ...sessions.owners.map((session, itemIndex) => ({
            title: ownerTitle(session),
            value: itemIndex,
            description: `${ownerSubtitle(session)} · ${session.count} operation${session.count === 1 ? "" : "s"}`,
            category: "Sessions",
          })),
          { title: "Back", value: "back" as const, category: "Actions" },
        ],
      })
      if (typeof index === "number") {
        const session = sessions.owners[index]
        if (session !== undefined) await showOwner(ctx, state, session)
      }
      continue
    }
    if (choice === "removeAll") {
      const confirmed = await ctx.ui.dialog.confirm({
        title: "Remove all approvals in this project?",
        message:
          "This removes the project's approvals and every session approval in the project. The host's own saved rules are not changed.",
        label: { confirm: "Remove all", cancel: "Cancel" },
      })
      if (!confirmed) continue
      await state.approvals.removeProject(owner.projectID)
      await state.refreshApprovals()
      ctx.ui.toast.show({ message: "Approvals removed", variant: "success" })
      return
    }
  }
}

async function showOwners(
  ctx: Context,
  state: SettingsDialogState,
  scope: "project" | "session",
): Promise<void> {
  let owners: ApprovalOwnerSummary[] = []
  let offset = 0
  let next: number | undefined
  for (;;) {
    const page = await state.approvals.owners({
      scope,
      sort: "lastUsed",
      offset,
      limit: 100,
    })
    owners = offset === 0 ? page.owners : [...owners, ...page.owners]
    next = page.next
    if (owners.length === 0) {
      await ctx.ui.dialog.alert({
        title: scope === "project" ? "No project approvals" : "No session approvals",
        message:
          scope === "project"
            ? "Session-scoped approvals are listed under Sessions. Choose Allow always in a Branch Guard permission prompt to create one."
            : "Choose Allow always in a Branch Guard permission prompt to create one.",
      })
      return
    }
    const choice = await ctx.ui.dialog.select<number | "more" | "done">({
      title: scope === "project" ? "Projects with approvals" : "Sessions with approvals",
      placeholder: "Filter owners",
      options: [
        ...owners.map((owner, index) => ({
          title: ownerTitle(owner),
          value: index,
          description: `${ownerSubtitle(owner)} · ${owner.count} operation${owner.count === 1 ? "" : "s"} · ${owner.lastUsedAt === undefined ? "never used" : `last used ${formatWhen(owner.lastUsedAt)}`} · ${activeLabel(owner, state.settings().alwaysScope)}`,
          category: scope === "project" ? "Projects" : basename(owner.directory) || "Projects",
        })),
        ...(next === undefined
          ? []
          : [{ title: "Show more", value: "more" as const, category: "Actions" }]),
        { title: "Back", value: "done" as const, category: "Actions" },
      ],
    })
    if (choice === undefined || choice === "done") return
    if (choice === "more" && next !== undefined) {
      offset = next
      continue
    }
    if (typeof choice === "number") {
      const owner = owners[choice]
      if (owner !== undefined) await showOwner(ctx, state, owner)
      owners = []
      offset = 0
      next = undefined
    }
  }
}

async function showSearch(ctx: Context, state: SettingsDialogState): Promise<void> {
  const value = await ctx.ui.dialog.prompt({
    title: "Search all approvals",
    description: "Match an operation, a project path or a session title. The search covers every project.",
  })
  if (value === undefined) return
  const query = value.trim()
  if (query === "") return
  const page = await state.approvals.search({ query, offset: 0, limit: 100 })
  if (page.entries.length === 0) {
    await ctx.ui.dialog.alert({
      title: "No matches",
      message: `No approvals match ${query}.`,
    })
    return
  }
  const choice = await ctx.ui.dialog.select<number | "done">({
    title: `Search · ${query}`,
    placeholder: "Filter results",
    options: [
      ...page.entries.map((entry, index) => ({
        title: entry.op,
        value: index,
        description: `${ownerTitle(entry)} · ${ownerSubtitle(entry)} · ${entryDescription(entry)} · ${activeLabel(entry, state.settings().alwaysScope)}`,
        category: "Matches",
      })),
      { title: "Back", value: "done" as const, category: "Actions" },
    ],
  })
  if (typeof choice !== "number") return
  const entry = page.entries[choice]
  if (entry !== undefined) await showEntry(ctx, state, entry)
}

async function purgeApprovals(ctx: Context, state: SettingsDialogState): Promise<void> {
  const stats = await state.approvals.stats()
  const confirmed = await ctx.ui.dialog.confirm({
    title: `Purge all ${stats.entries} approvals?`,
    message: `Across ${stats.projects} projects and ${stats.sessions} sessions. Branch Guard will ask again for these operations. The host's own saved rules are not changed. This cannot be undone.`,
    label: { confirm: "Purge all", cancel: "Cancel" },
  })
  if (!confirmed) return
  const removed = await state.approvals.purge()
  await state.refreshApprovals()
  ctx.ui.toast.show({ message: `Purged ${removed} approval owner${removed === 1 ? "" : "s"}`, variant: "success" })
}

async function showApprovals(ctx: Context, state: SettingsDialogState): Promise<void> {
  for (;;) {
    try {
      const stats = await state.approvals.stats()
      const choice = await ctx.ui.dialog.select<"projects" | "sessions" | "search" | "purge" | "done">({
        title: "Stored approvals",
        options: [
          {
            title: "Projects",
            value: "projects",
            description: `${stats.projectOwners} with approvals`,
            category: "Browse",
          },
          {
            title: "Sessions",
            value: "sessions",
            description: `${stats.sessions} with approvals`,
            category: "Browse",
          },
          { title: "Search all approvals", value: "search", category: "Actions" },
          {
            title: "Purge all approvals",
            value: "purge",
            description: `${stats.entries} approvals across ${stats.projects} projects`,
            category: "Actions",
          },
          { title: "Back", value: "done", category: "Actions" },
        ],
      })
      if (choice === undefined || choice === "done") return
      if (choice === "projects") await showOwners(ctx, state, "project")
      else if (choice === "sessions") await showOwners(ctx, state, "session")
      else if (choice === "search") await showSearch(ctx, state)
      else if (choice === "purge") await purgeApprovals(ctx, state)
      await state.refreshApprovals()
    } catch (error) {
      await ctx.ui.dialog.alert({ title: "Approvals unavailable", message: approvalMessage(error) })
      return
    }
  }
}

/**
 * The TUI's settings editor. The TUI SDK has no settings-page registry, so the
 * editor is a command (`/branch-guard` or the command palette) that opens the
 * host's native select/prompt/confirm dialogs. Every change is stored through
 * the shared RPC, so the desktop page follows it immediately.
 */
export async function openBranchGuardSettings(
  ctx: Context,
  state: SettingsDialogState,
): Promise<void> {
  await state.refreshApprovals()
  for (;;) {
    const current = state.settings()
    if (!current.enabled) {
      const choice = await ctx.ui.dialog.select<"enabled" | "done">({
        title: "Branch Guard settings",
        options: [
          {
            title: "Enabled",
            value: "enabled",
            description: "off",
            category: "General",
          },
          {
            title: "Version",
            value: "done",
            description: `v${PLUGIN_VERSION}`,
            category: "About",
            disabled: true,
          },
          { title: "Done", value: "done", category: "Actions" },
        ],
      })
      if (choice === "enabled") {
        await state.save({ ...current, enabled: true })
        continue
      }
      return
    }
    const choice = await ctx.ui.dialog.select<MainChoice>({
      title: "Branch Guard settings",
      placeholder: "Filter settings",
      options: [
        {
          title: "Enabled",
          value: "enabled",
          description: current.enabled ? "on" : "off",
          category: "General",
        },
        {
          title: "Default policy",
          value: "default",
          description: policySummary(current.default),
          category: "Policy",
        },
        {
          title: "Branch rules",
          value: "branches",
          description: `${current.branches.length} rule${current.branches.length === 1 ? "" : "s"}`,
          category: "Policy",
        },
        {
          title: "Repository rules",
          value: "repos",
          description: `${current.repos.length} rule${current.repos.length === 1 ? "" : "s"}`,
          category: "Policy",
        },
        {
          title: "Always scope",
          value: "alwaysScope",
          description: ALWAYS_SCOPE_LABEL[current.alwaysScope],
          category: "Approvals",
        },
        {
          title: "Stored approvals",
          value: "approvals",
          description: approvalsSummary(state.approvalsStats(), current.alwaysScope),
          category: "Approvals",
        },
        {
          title: "Debug logging",
          value: "debug",
          description: current.debug ? "on" : "off",
          category: "Debug",
        },
        {
          title: "Log file",
          value: "debugInfo",
          description: state.debugInfo() === undefined
            ? "loading…"
            : `${state.debugInfo()!.path} · ${formatBytes(state.debugInfo()!.bytes)}`,
          category: "Debug",
          disabled: true,
        },
        {
          title: "Clear debug log",
          value: "debugClear",
          description: "Remove the current debug log file",
          category: "Debug",
        },
        {
          title: "Reset settings",
          value: "reset",
          description: "Restore the built-in settings; every mutation is denied",
          category: "Reset",
        },
        {
          title: "Version",
          value: "done",
          description: `v${PLUGIN_VERSION}`,
          category: "About",
          disabled: true,
        },
        { title: "Done", value: "done", category: "Actions" },
      ],
    })
    if (choice === undefined || choice === "done") return
    if (choice === "enabled") {
      await state.save({ ...current, enabled: !current.enabled })
      continue
    }
    if (choice === "default") {
      await editDefault(ctx, state)
      continue
    }
    if (choice === "branches") {
      await editRules(ctx, state, "branches")
      continue
    }
    if (choice === "repos") {
      await editRules(ctx, state, "repos")
      continue
    }
    if (choice === "alwaysScope") {
      await editAlwaysScope(ctx, state)
      continue
    }
    if (choice === "approvals") {
      await showApprovals(ctx, state)
      await state.refreshApprovals()
      continue
    }
    if (choice === "debug") {
      await state.save({ ...current, debug: !current.debug })
      continue
    }
    if (choice === "debugInfo") {
      const info = state.debugInfo()
      await ctx.ui.dialog.alert({
        title: "Debug log",
        message: info === undefined ? "The log is not available yet." : `${info.path} · ${formatBytes(info.bytes)}`,
      })
      continue
    }
    if (choice === "debugClear") {
      await state.clearDebug()
      ctx.ui.toast.show({ message: "Debug log cleared", variant: "success" })
      continue
    }
    if (choice === "reset") await reset(ctx, state)
  }
}
