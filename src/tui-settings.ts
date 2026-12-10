import type { Context } from "@opencode/plugin/tui/context"
import { OPS_HELP, formatOps, parseOps, type PluginSettings, type Policy, type Rule } from "./settings"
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
type PolicyChoice = "allow" | "ask" | "deny" | "done"
type RuleChoice = number | "add" | "done"

function policySummary(policy: Policy): string {
  const parts: string[] = []
  if (policy.allow.length > 0) parts.push(`allow ${formatOps(policy.allow)}`)
  if (policy.ask.length > 0) parts.push(`ask ${formatOps(policy.ask)}`)
  if (policy.deny.length > 0) parts.push(`deny ${formatOps(policy.deny)}`)
  return parts.length === 0 ? "nothing allowed" : parts.join(" · ")
}

function rulesLabel(key: "branches" | "repos"): string {
  return key === "branches" ? "branch" : "repository"
}

async function promptOps(
  ctx: Context,
  title: string,
  current: readonly string[],
): Promise<string[] | undefined> {
  const value = await ctx.ui.dialog.prompt({
    title,
    description: OPS_HELP,
    value: formatOps(current),
  })
  if (value === undefined) return undefined

  const parsed = parseOps(value)
  if (parsed.invalid.length > 0) {
    await ctx.ui.dialog.alert({
      title: "Unknown git operation",
      message: `Not a known git operation: ${parsed.invalid.join(", ")}. No change was saved.`,
    })
    return undefined
  }
  return parsed.ops
}

async function promptPolicy(ctx: Context, policy: Policy): Promise<Policy | undefined> {
  const allow = await promptOps(ctx, "Allowed operations", policy.allow)
  if (allow === undefined) return undefined
  const ask = await promptOps(ctx, "Ask operations", policy.ask)
  if (ask === undefined) return undefined
  const deny = await promptOps(ctx, "Denied operations", policy.deny)
  if (deny === undefined) return undefined
  return { allow, ask, deny }
}

async function editDefault(ctx: Context, state: SettingsDialogState): Promise<void> {
  for (;;) {
    const current = state.settings()
    const choice = await ctx.ui.dialog.select<PolicyChoice>({
      title: "Default policy",
      options: [
        { title: "Allowed operations", value: "allow", description: formatOps(current.default.allow) || "(none)" },
        { title: "Ask operations", value: "ask", description: formatOps(current.default.ask) || "(none)" },
        { title: "Denied operations", value: "deny", description: formatOps(current.default.deny) || "(none)" },
        { title: "Done", value: "done" },
      ],
    })
    if (choice === undefined || choice === "done") return
    if (choice === "allow" || choice === "ask" || choice === "deny") {
      const ops = await promptOps(ctx, `${choice === "allow" ? "Allowed" : choice === "ask" ? "Ask" : "Denied"} operations`, current.default[choice])
      if (ops === undefined) continue
      await state.save({ ...current, default: { ...current.default, [choice]: ops } })
    }
  }
}

async function addRule(ctx: Context, state: SettingsDialogState, key: "branches" | "repos"): Promise<void> {
  const current = state.settings()
  const match = await ctx.ui.dialog.prompt({
    title: key === "branches" ? "Branch name" : "Repository path",
    description:
      key === "branches"
        ? "The branch this rule applies to. It replaces the default allow and ask lists."
        : "The absolute repository directory this rule applies to. It replaces the default allow and ask lists.",
  })
  if (match === undefined) return

  const name = match.trim()
  if (name === "") {
    await ctx.ui.dialog.alert({ title: "A name is required", message: "No rule was added." })
    return
  }
  if (current[key].some((rule) => rule.match === name)) {
    await ctx.ui.dialog.alert({ title: "Duplicate rule", message: `A rule for ${name} already exists. No rule was added.` })
    return
  }

  const policy = await promptPolicy(ctx, { allow: [], ask: [], deny: [] })
  if (policy === undefined) return

  await state.save({ ...current, [key]: [...current[key], { match: name, ...policy }] })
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

    const choice = await ctx.ui.dialog.select<"name" | PolicyChoice | "remove">({
      title: key === "branches" ? `Branch rule: ${rule.match}` : `Repository rule: ${rule.match}`,
      options: [
        { title: "Name", value: "name", description: rule.match },
        { title: "Allowed operations", value: "allow", description: formatOps(rule.allow) || "(none)" },
        { title: "Ask operations", value: "ask", description: formatOps(rule.ask) || "(none)" },
        { title: "Denied operations", value: "deny", description: formatOps(rule.deny) || "(none)" },
        { title: "Remove rule", value: "remove" },
        { title: "Done", value: "done" },
      ],
    })
    if (choice === undefined || choice === "done") return

    if (choice === "remove") {
      await removeRule(ctx, state, key, index, rule)
      return
    }
    if (choice === "name") {
      await renameRule(ctx, state, key, index, rule)
      continue
    }
    if (choice === "allow" || choice === "ask" || choice === "deny") {
      await patchRuleOps(ctx, state, key, index, rule, choice)
    }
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
    title: `Remove the rule for ${rule.match}?`,
    message: "The rule is removed from the shared settings.",
    label: { confirm: "Remove", cancel: "Cancel" },
  })
  if (!confirmed) return
  const current = state.settings()
  await state.save({ ...current, [key]: current[key].filter((_, itemIndex) => itemIndex !== index) })
}

async function renameRule(
  ctx: Context,
  state: SettingsDialogState,
  key: "branches" | "repos",
  index: number,
  rule: Rule,
): Promise<void> {
  const value = await ctx.ui.dialog.prompt({
    title: key === "branches" ? "Branch name" : "Repository path",
    value: rule.match,
  })
  if (value === undefined) return

  const name = value.trim()
  if (name === "") {
    await ctx.ui.dialog.alert({ title: "A name is required", message: "The rule was not changed." })
    return
  }

  const current = state.settings()
  if (current[key].some((item, itemIndex) => itemIndex !== index && item.match === name)) {
    await ctx.ui.dialog.alert({
      title: "Duplicate rule",
      message: `A rule for ${name} already exists. The rule was not changed.`,
    })
    return
  }

  const next = current[key].map((item, itemIndex): Rule => (itemIndex === index ? { ...item, match: name } : item))
  await state.save({ ...current, [key]: next })
}

async function patchRuleOps(
  ctx: Context,
  state: SettingsDialogState,
  key: "branches" | "repos",
  index: number,
  rule: Rule,
  field: "allow" | "ask" | "deny",
): Promise<void> {
  const title = field === "allow" ? "Allowed operations" : field === "ask" ? "Ask operations" : "Denied operations"
  const ops = await promptOps(ctx, title, rule[field])
  if (ops === undefined) return

  const current = state.settings()
  const next = current[key].map((item, itemIndex): Rule =>
    itemIndex === index ? { ...item, [field]: ops } : item,
  )
  await state.save({ ...current, [key]: next })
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
          title: rule.match,
          value: index,
          description: policySummary(rule),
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
