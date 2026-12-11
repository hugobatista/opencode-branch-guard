import type { Context } from "@opencode/plugin/tui/context"
import { OPS, defaultSetting, type DefaultSetting, type Effect, type GitOp } from "./core"
import {
  EFFECT_LABEL,
  allOverrides,
  opCategory,
  policySummary,
  repositoryPathError,
  ruleLabel,
  ruleSummary,
  setDefaultSetting,
  type PluginSettings,
  type Rule,
} from "./settings"
import { formatBytes, type DebugInfo } from "./debug-client"
import { PLUGIN_VERSION } from "./version"

/** The state the settings dialog reads and writes. */
export type SettingsDialogState = {
  readonly settings: () => PluginSettings
  save(next: PluginSettings): Promise<void>
  reset(): Promise<void>
  readonly debugInfo: () => DebugInfo | undefined
  clearDebug(): Promise<void>
}

type MainChoice = "enabled" | "default" | "branches" | "repos" | "debug" | "debugInfo" | "debugClear" | "reset" | "done"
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
    message: "The stored policy is removed. Every git mutation is denied until you configure a new policy.",
    label: { confirm: "Reset", cancel: "Cancel" },
  })
  if (confirmed) await state.reset()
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
