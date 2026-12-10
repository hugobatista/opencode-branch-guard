import { OPS, type Config, type GitOp } from "./core"

/** The git operations a policy can allow, ask or deny. */
export type Policy = {
  readonly allow: string[]
  readonly ask: string[]
  readonly deny: string[]
}

/** One branch or repository exception. */
export type Rule = {
  readonly match: string
  readonly allow: string[]
  readonly ask: string[]
  readonly deny: string[]
}

/**
 * The shared policy. `default` applies everywhere; a branch or repository rule
 * replaces its allow/ask lists and unions its deny list, as `resolvePolicy` does.
 *
 * Rules are arrays, not records, so their order survives a round-trip and the
 * Desktop and TUI editors can add and remove rows without rebuilding a map.
 */
export type PluginSettings = {
  readonly enabled: boolean
  readonly default: Policy
  readonly branches: Rule[]
  readonly repos: Rule[]
  /** Write `[branch-guard]` diagnostic lines to the server log file. */
  readonly debug: boolean
}

const EMPTY_POLICY: Policy = { allow: [], ask: [], deny: [] }

/** Fail-closed: no operation is allowed until the user configures a policy. */
export const DEFAULT_SETTINGS: PluginSettings = {
  enabled: true,
  default: EMPTY_POLICY,
  branches: [],
  repos: [],
  debug: false,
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

/** Help text shared by the Desktop page and the TUI prompts. */
export const OPS_HELP = `Comma-separated git operations: ${OPS.join(", ")}.`

export type ParsedOps = {
  readonly ops: GitOp[]
  readonly invalid: string[]
}

/** Parse a comma-separated operation list, reporting tokens that are not git ops. */
export function parseOps(value: string): ParsedOps {
  const ops: GitOp[] = []
  const invalid: string[] = []
  const seen = new Set<string>()

  for (const token of value.split(",")) {
    const op = token.trim().toLowerCase()
    if (op === "" || seen.has(op)) continue
    if (!KNOWN_OPS.has(op)) {
      invalid.push(token.trim())
      continue
    }
    seen.add(op)
    ops.push(op as GitOp)
  }

  return { ops, invalid }
}

/** Render an operation list for a text field or a TUI prompt. */
export function formatOps(ops: readonly string[]): string {
  return ops.join(", ")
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

function sanitizeRule(value: unknown): Rule | undefined {
  const record = readRecord(value)
  const match = typeof record.match === "string" ? record.match.trim() : ""
  if (match === "") return undefined
  return { match, ...sanitizePolicy(record) }
}

function sanitizeRules(value: unknown): Rule[] {
  if (!Array.isArray(value)) return []
  const byMatch = new Map<string, Rule>()
  for (const item of value) {
    const rule = sanitizeRule(item)
    if (rule === undefined) continue
    // Later rows replace earlier ones, matching how the object form resolved
    // duplicate keys before the settings were arrays.
    byMatch.delete(rule.match)
    byMatch.set(rule.match, rule)
  }
  return [...byMatch.values()]
}

/** Normalize stored or received settings, falling back to the fail-closed default. */
export function sanitizeSettings(value: unknown): PluginSettings {
  const record = readRecord(value)
  return {
    enabled: typeof record.enabled === "boolean" ? record.enabled : DEFAULT_SETTINGS.enabled,
    default: sanitizePolicy(record.default),
    branches: sanitizeRules(record.branches),
    repos: sanitizeRules(record.repos),
    debug: typeof record.debug === "boolean" ? record.debug : DEFAULT_SETTINGS.debug,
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

  const rules = (raw: unknown): Rule[] => {
    if (Array.isArray(raw)) return sanitizeRules(raw)
    return Object.entries(readRecord(raw)).map(([match, policy]) => ({
      match,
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

/** The shape `resolvePolicy` consumes. */
export function toConfig(settings: PluginSettings): Config {
  const map = (rules: readonly Rule[]): Record<string, Policy> =>
    Object.fromEntries(rules.map((rule) => [rule.match, { allow: rule.allow, ask: rule.ask, deny: rule.deny }]))

  return {
    default: settings.default,
    branches: map(settings.branches),
    repos: map(settings.repos),
  }
}

/** True when any branch or repository exception exists. */
export function hasRules(settings: PluginSettings): boolean {
  return settings.branches.length > 0 || settings.repos.length > 0
}
