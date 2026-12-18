import {
  OPS,
  type BranchRulePolicy,
  type Config,
  type DefaultSetting,
  type Effect,
  type GitOp,
  type RulePolicy,
} from "./core"
import type { AlwaysScope } from "./approvals"

export type { AlwaysScope }

/** The git operations a policy can allow, ask or deny. */
export type Policy = {
  readonly allow: string[]
  readonly ask: string[]
  readonly deny: string[]
}

/**
 * One branch or repository exception. Operations absent from `overrides`
 * inherit. Branch rules can list several exact branch names; repository rules
 * use exactly one absolute path.
 */
export type Rule = {
  readonly matches: string[]
  readonly overrides: Readonly<Partial<Record<GitOp, Effect>>>
}

/**
 * The shared policy. `default` applies everywhere. Branch rules apply in order
 * (later matching rules override earlier ones for the operations they set); a
 * repository rule applies after them for one exact directory. Operations
 * without an override inherit the next layer.
 *
 * Rules are arrays, not records, so their order survives a round-trip and the
 * Desktop and TUI editors can add, remove and reorder rows.
 */
export type PluginSettings = {
  readonly enabled: boolean
  readonly default: Policy
  readonly branches: Rule[]
  readonly repos: Rule[]
  /** Write `[branch-guard]` diagnostic lines to the server log file. */
  readonly debug: boolean
  /** What the host's "Allow always" reply means to Branch Guard. */
  readonly alwaysScope: AlwaysScope
}

const EMPTY_POLICY: Policy = { allow: [], ask: [], deny: [] }

/** Fail-closed: no operation is allowed until the user configures a policy. */
export const DEFAULT_SETTINGS: PluginSettings = {
  enabled: true,
  default: EMPTY_POLICY,
  branches: [],
  repos: [],
  debug: false,
  alwaysScope: "project",
}

/** The labels shared by the TUI and Desktop scope pickers. */
export const ALWAYS_SCOPE_LABEL: Record<AlwaysScope, string> = {
  none: "ignore (keep asking)",
  project: "this project",
  session: "this session (and its subagents)",
}

export const SETTINGS_KEY = "settings"

/** Marks that the legacy `opencode.json` options were imported once. */
export const MIGRATION_KEY = "settings.migrated"

export type MigrationMarker = {
  readonly version: 1
  readonly from: "options"
}

export const MIGRATION_MARKER: MigrationMarker = { version: 1, from: "options" }

const KNOWN_OPS: ReadonlySet<string> = new Set(OPS)

/** Render an operation list for a summary or a TUI prompt. */
export function formatOps(ops: readonly string[]): string {
  return ops.join(", ")
}

/** Display labels shared by the Desktop and TUI editors. */
export const EFFECT_LABEL: Record<Effect, string> = { allow: "Allow", ask: "Ask", deny: "Deny" }

/** True for POSIX, Windows drive and UNC paths. */
function absolutePath(value: string): boolean {
  return /^(?:\/|[A-Za-z]:[\\/]|\\\\)/.test(value)
}

/** Validation for a repository rule match. */
export function repositoryPathError(value: string): string | undefined {
  if (!absolutePath(value)) return "Use an absolute repository path."
  if (value.length > 1 && /[\\/]$/.test(value)) {
    return "Remove the trailing slash; repository matching is exact."
  }
  return undefined
}

/** Human-readable counts for the default policy. */
export function policySummary(policy: Policy): string {
  const parts: string[] = []
  if (policy.allow.length > 0) parts.push(`${policy.allow.length} allowed`)
  if (policy.ask.length > 0) parts.push(`${policy.ask.length} ask`)
  if (policy.deny.length > 0) parts.push(`${policy.deny.length} never`)
  return parts.length === 0 ? "fail-closed" : parts.join(" · ")
}

/** Groups shown by the Desktop and TUI operation pickers. */
export const OP_GROUPS: ReadonlyArray<{ readonly title: string; readonly ops: readonly GitOp[] }> = [
  { title: "Index", ops: ["add", "restore", "clean", "stash", "rm", "mv"] },
  { title: "History", ops: ["commit", "merge", "rebase", "reset", "revert", "cherry-pick"] },
  { title: "Branches", ops: ["branch", "checkout", "switch", "tag"] },
  { title: "Remote", ops: ["push"] },
]

/** The picker group of a git operation. */
export function opCategory(op: GitOp): string {
  return OP_GROUPS.find((group) => group.ops.includes(op))?.title ?? "Other"
}

/** All operations set to one effect. Used by the "deny all" actions. */
export function allOverrides(effect: Effect): Partial<Record<GitOp, Effect>> {
  return Object.fromEntries(OPS.map((op) => [op, effect])) as Partial<Record<GitOp, Effect>>
}

/** The rule's display label: branch names or one repository path. */
export function ruleLabel(rule: Rule, kind: "branches" | "repos"): string {
  return kind === "repos" ? rule.matches[0] ?? "" : rule.matches.join(", ")
}

/** Number of explicit exceptions in a rule. */
export function ruleOverrideCount(rule: Rule): number {
  return Object.keys(rule.overrides).length
}

/** Move one operation to another default setting, removing it from the others. */
export function setDefaultSetting(policy: Policy, op: GitOp, setting: DefaultSetting): Policy {
  const without = (ops: string[]) => ops.filter((item) => item !== op)
  return {
    allow: setting === "allow" ? [...without(policy.allow), op] : without(policy.allow),
    ask: setting === "ask" ? [...without(policy.ask), op] : without(policy.ask),
    deny: setting === "never" ? [...without(policy.deny), op] : without(policy.deny),
  }
}

const SUMMARY_OPS = 3

/** Human-readable exceptions for a rule, grouped by effect. */
export function ruleSummary(rule: Rule): string {
  const count = ruleOverrideCount(rule)
  if (count === 0) return "inherits everything"

  const effects = ["allow", "ask", "deny"] as const
  if (count === OPS.length) {
    const counts = effects
      .map((effect) => ({ effect, count: OPS.filter((op) => rule.overrides[op] === effect).length }))
      .filter(({ count }) => count > 0)
      .map(({ effect, count }) => `${count} ${effect}`)
    return `all operations (${counts.join(", ")})`
  }

  const describe = (effect: Effect): string | undefined => {
    const ops = OPS.filter((op) => rule.overrides[op] === effect)
    if (ops.length === 0) return undefined
    const shown =
      ops.length > SUMMARY_OPS
        ? `${formatOps(ops.slice(0, SUMMARY_OPS))} +${ops.length - SUMMARY_OPS}`
        : formatOps(ops)
    return `${effect} ${shown}`
  }
  return effects
    .map(describe)
    .filter((part): part is string => part !== undefined)
    .join(" · ")
}

function readRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {}
}

function sanitizeOps(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const ops: string[] = []
  for (const item of value) {
    if (typeof item !== "string") continue
    const op = item.trim().toLowerCase()
    if (op === "" || !KNOWN_OPS.has(op) || seen.has(op)) continue
    seen.add(op)
    ops.push(op)
  }
  return ops
}

function sanitizePolicy(value: unknown): Policy {
  const record = readRecord(value)
  return {
    allow: sanitizeOps(record.allow),
    ask: sanitizeOps(record.ask),
    deny: sanitizeOps(record.deny),
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function sanitizeOverrides(value: Record<string, unknown>): Partial<Record<GitOp, Effect>> {
  const overrides: Partial<Record<GitOp, Effect>> = {}
  for (const [key, effect] of Object.entries(value)) {
    const op = key.trim().toLowerCase()
    if (!KNOWN_OPS.has(op)) continue
    if (effect === "allow" || effect === "ask" || effect === "deny") {
      overrides[op as GitOp] = effect
    }
  }
  return overrides
}

function legacyEffect(op: string, policy: Policy): Effect {
  if (policy.deny.includes(op)) return "deny"
  if (policy.ask.includes(op)) return "ask"
  if (policy.allow.includes(op)) return "allow"
  return "deny"
}

function sanitizeMatches(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const matches: string[] = []
  for (const item of value) {
    if (typeof item !== "string") continue
    const match = item.trim()
    if (match === "" || seen.has(match)) continue
    seen.add(match)
    matches.push(match)
  }
  return matches
}

function sanitizeRule(value: unknown): Rule | undefined {
  const record = readRecord(value)
  const matches = sanitizeMatches(record.matches)
  const legacyMatch = typeof record.match === "string" ? record.match.trim() : ""
  if (matches.length === 0 && legacyMatch !== "") matches.push(legacyMatch)
  if (matches.length === 0) return undefined

  // New shape: only the explicit exceptions are stored.
  if (isRecord(record.overrides)) {
    return { matches, overrides: sanitizeOverrides(record.overrides) }
  }

  // Legacy shape: allow/ask/deny replaced the inherited policy, and an
  // operation missing from every list was denied. Expand it to full overrides
  // so the behaviour survives the migration unchanged.
  const legacy = sanitizePolicy(record)
  const overrides: Partial<Record<GitOp, Effect>> = {}
  for (const op of OPS) {
    overrides[op] = legacyEffect(op, legacy)
  }
  return { matches, overrides }
}

function sanitizeRules(value: unknown, kind: "branches" | "repos"): Rule[] {
  if (!Array.isArray(value)) return []
  const rules: Rule[] = []
  for (const item of value) {
    const rule = sanitizeRule(item)
    if (rule === undefined) continue
    if (kind === "repos") {
      // A repository rule is keyed by one exact path. Later rows replace
      // earlier ones, matching the old record behaviour.
      const path = rule.matches[0]
      if (path === undefined) continue
      const index = rules.findIndex((existing) => existing.matches[0] === path)
      if (index >= 0) rules.splice(index, 1)
      rules.push({ matches: [path], overrides: rule.overrides })
    } else {
      // Branch rules keep their order and may overlap.
      rules.push(rule)
    }
  }
  return rules
}

/** Normalize stored or received settings, falling back to the fail-closed default. */
export function sanitizeSettings(value: unknown): PluginSettings {
  const record = readRecord(value)
  const alwaysScope: AlwaysScope =
    record.alwaysScope === "none" || record.alwaysScope === "session" || record.alwaysScope === "project"
      ? record.alwaysScope
      : DEFAULT_SETTINGS.alwaysScope
  return {
    enabled: typeof record.enabled === "boolean" ? record.enabled : DEFAULT_SETTINGS.enabled,
    default: sanitizePolicy(record.default),
    branches: sanitizeRules(record.branches, "branches"),
    repos: sanitizeRules(record.repos, "repos"),
    debug: typeof record.debug === "boolean" ? record.debug : DEFAULT_SETTINGS.debug,
    alwaysScope,
  }
}

/** Read the `{ settings }` envelope used by the RPC methods and event. */
export function settingsFromEnvelope(value: unknown): PluginSettings {
  const record = readRecord(value)
  return sanitizeSettings(record.settings)
}

/**
 * Convert the pre-0.3.0 `opencode.json(c)` options into shared settings.
 *
 * `default` was already a policy object; `branches` and `repos` were records
 * keyed by branch name or directory. Returns undefined when the value carries
 * none of the legacy keys, so a plugin with unrelated options is left alone.
 */
export function fromLegacyOptions(value: unknown): PluginSettings | undefined {
  const record = readRecord(value)
  const hasLegacy = "default" in record || "branches" in record || "repos" in record
  if (!hasLegacy) return undefined

  const rules = (raw: unknown): unknown => {
    if (raw === undefined || Array.isArray(raw)) return raw
    return Object.entries(readRecord(raw)).map(([match, policy]) => ({
      matches: [match],
      ...sanitizePolicy(policy),
    }))
  }

  return sanitizeSettings({
    enabled: record.enabled,
    default: record.default,
    branches: rules(record.branches),
    repos: rules(record.repos),
    debug: record.debug,
  })
}

/** Ordered branch rules for the core resolver. */
export function branchRulesConfig(rules: readonly Rule[]): BranchRulePolicy[] {
  return rules.map((rule) => ({ matches: rule.matches, overrides: rule.overrides }))
}

/** Repository rules keyed by their exact path. */
export function repoRulesConfig(rules: readonly Rule[]): Record<string, RulePolicy> {
  const config: Record<string, RulePolicy> = {}
  for (const rule of rules) {
    const path = rule.matches[0]
    if (path !== undefined) config[path] = { overrides: rule.overrides }
  }
  return config
}

/** The shape `resolvePolicy` consumes. */
export function toConfig(settings: PluginSettings): Config {
  return {
    default: settings.default,
    branches: branchRulesConfig(settings.branches),
    repos: repoRulesConfig(settings.repos),
  }
}
