// Pure branch-guard logic. No OpenCode imports, so it is fully unit-testable.

export const OPS = [
  "add",
  "branch",
  "checkout",
  "cherry-pick",
  "clean",
  "commit",
  "merge",
  "mv",
  "push",
  "rebase",
  "reset",
  "restore",
  "revert",
  "rm",
  "stash",
  "switch",
  "tag",
] as const

export type GitOp = (typeof OPS)[number]

// Git global flags that consume the following token as their value.
const FLAG_WITH_VALUE = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--exec-path",
  "--namespace",
  "--separate-git-dir",
  "--config-env",
])

export type BranchPolicy = {
  allow?: string[]
  ask?: string[]
  deny?: string[]
}

/** A rule's exceptions. Operations without an override inherit the next layer. */
export type RulePolicy = {
  readonly overrides: Readonly<Partial<Record<GitOp, Effect>>>
}

/** A branch rule applies to every branch in `matches`. */
export type BranchRulePolicy = RulePolicy & {
  readonly matches: readonly string[]
}

export type Config = {
  default?: BranchPolicy
  /** Ordered: later matching rules override earlier ones for the operations they set. */
  branches?: readonly BranchRulePolicy[]
  /** Keyed by the exact session directory. */
  repos?: Record<string, RulePolicy>
}

export type DefaultSetting = "allow" | "ask" | "never" | "unset"

/** Where a git operation stands in the default policy. */
export function defaultSetting(policy: BranchPolicy, op: GitOp): DefaultSetting {
  if (policy.deny?.includes(op) ?? false) return "never"
  if (policy.ask?.includes(op) ?? false) return "ask"
  if (policy.allow?.includes(op) ?? false) return "allow"
  return "unset"
}

export type PolicySource = "default" | "branch" | "repository"

export type ResolvedEffect = {
  readonly effect: Effect
  readonly source: PolicySource
  /** A default `deny` cannot be overridden by a branch or repository rule. */
  readonly hardDeny: boolean
  /** The branch rule's matches or the repository directory that set it. */
  readonly matched?: string
}

export type ResolvedPolicy = {
  allow: string[]
  ask: string[]
  deny: string[]
}

export type Effect = "allow" | "ask" | "deny"

export type Decision = {
  effect: Effect
  message?: string
}

export function isGitOp(value: string): value is GitOp {
  return (OPS as readonly string[]).includes(value)
}

// Extract the git mutation from a shell command string. Returns null for
// non-git commands, git invocations without a known mutation, and read-only
// commands (`status`, `log`, `diff`, ...).
export function gitOp(cmd: string): GitOp | null {
  const tokens = cmd.trim().split(/\s+/).filter(Boolean)
  if (tokens[0] !== "git") return null

  let i = 1
  while (i < tokens.length) {
    const token = tokens[i]
    if (token === undefined) return null
    if (!token.startsWith("-")) {
      return isGitOp(token) ? token : null
    }
    if (token.startsWith("--") && token.includes("=")) {
      i += 1
    } else if (FLAG_WITH_VALUE.has(token)) {
      i += 2
    } else {
      i += 1
    }
  }
  return null
}

// Extract every known mutation from a compound command's resources. Resources
// that are not git mutations are ignored.
export function gitOps(resources: readonly string[]): GitOp[] {
  const ops: GitOp[] = []
  for (const resource of resources) {
    const op = gitOp(resource)
    if (op !== null) ops.push(op)
  }
  return ops
}

function defaultEffect(policy: BranchPolicy, op: GitOp): Effect {
  const setting = defaultSetting(policy, op)
  return setting === "ask" ? "ask" : setting === "allow" ? "allow" : "deny"
}

// Resolve one operation through the layers. A default `deny` is absolute. For
// the rest, branch rules apply in order (later matching rules win per
// operation), then the repository rule.
export function resolveEffect(
  config: Config,
  branch: string | undefined,
  directory: string | undefined,
  op: GitOp,
): ResolvedEffect {
  const base = config.default ?? {}
  if (defaultSetting(base, op) === "never") {
    return { effect: "deny", source: "default", hardDeny: true }
  }

  let effect = defaultEffect(base, op)
  let source: PolicySource = "default"
  let matched: string | undefined

  if (branch !== undefined) {
    for (const rule of config.branches ?? []) {
      if (!rule.matches.includes(branch)) continue
      const override = rule.overrides[op]
      if (override === undefined) continue
      effect = override
      source = "branch"
      matched = rule.matches.join(", ")
    }
  }

  const repos = config.repos
  const repoRule =
    directory !== undefined && repos !== undefined && Object.hasOwn(repos, directory)
      ? repos[directory]
      : undefined
  const repoEffect = repoRule?.overrides[op]
  if (repoEffect !== undefined) {
    effect = repoEffect
    source = "repository"
    matched = directory
  }

  return { effect, source, hardDeny: false, matched }
}

// Resolve the effective lists for a command. Explicit denies are listed; an
// operation that no layer sets is left out, so `decide` reports it as not
// allowed. Both cases deny (fail-closed).
export function resolvePolicy(
  config: Config,
  branch: string | undefined,
  directory: string | undefined,
): ResolvedPolicy {
  const allow: string[] = []
  const ask: string[] = []
  const deny: string[] = []
  for (const op of OPS) {
    const resolved = resolveEffect(config, branch, directory, op)
    if (resolved.effect === "allow") allow.push(op)
    else if (resolved.effect === "ask") ask.push(op)
    else if (resolved.hardDeny || resolved.source !== "default") deny.push(op)
  }
  return { allow, ask, deny }
}

// Resolve the effect for one git operation. Precedence is `deny > ask > allow`.
// An operation missing from every list is denied (fail-closed).
export function decide(op: string, policy: ResolvedPolicy): Decision {
  if (policy.deny.includes(op)) {
    return { effect: "deny", message: `Blocked: git ${op} is denied by config` }
  }
  if (policy.ask.includes(op)) {
    return { effect: "ask", message: `git ${op} requires approval by config` }
  }
  if (policy.allow.includes(op)) {
    return { effect: "allow" }
  }
  return { effect: "deny", message: `Blocked: git ${op} is not allowed by config` }
}

export type AggregateDecision = {
  effect: Effect
  message?: string
  decisions: string[]
}

// Apply `decide` to every operation of a compound command. Precedence is
// `deny > ask > allow`: the first deny stops the loop, otherwise an ask
// escalates the command. `decisions` records one detail per operation.
export function decideAll(ops: readonly string[], policy: ResolvedPolicy): AggregateDecision {
  let effect: Effect = "allow"
  let message: string | undefined
  const decisions: string[] = []
  for (const op of ops) {
    const decision = decide(op, policy)
    decisions.push(`${op}:${decision.effect}`)
    if (decision.effect === "deny") {
      effect = "deny"
      message = decision.message
      break
    }
    if (decision.effect === "ask") {
      effect = "ask"
      message ??= decision.message
    }
  }
  return { effect, message, decisions }
}
