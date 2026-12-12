import { gitOp, isGitOp, type GitOp } from "./core"

/**
 * Pure approval data and matching.
 *
 * Branch Guard mirrors the git operations that were approved in its own
 * "Allow always" replies. The host's shell patterns and the plugin's mirror are
 * separate: this store never keeps `git -C *`, `tail *` or other shell prefixes.
 */
export type AlwaysScope = "none" | "project" | "session"

/** The two scopes that can own a stored approval. */
export type ApprovalScope = Exclude<AlwaysScope, "none">

export type ApprovalSort = "lastUsed" | "created" | "name"

export type ApprovalEntry = {
  readonly id: string
  /** The approved git operation, for example `commit`. */
  readonly op: GitOp
  readonly createdAt: number
  readonly lastUsedAt?: number
  readonly uses: number
}

export type ApprovalOwner = {
  readonly version: 2
  readonly scope: ApprovalScope
  readonly projectID: string
  readonly directory: string
  readonly sessionID?: string
  readonly sessionTitle?: string
  /** Child session where the approval was created, when it differs from the root. */
  readonly originSessionID?: string
  readonly createdAt: number
  readonly entries: ApprovalEntry[]
}

/** A display summary for one owner, without its entries. */
export type ApprovalOwnerSummary = {
  readonly scope: ApprovalScope
  readonly ownerID: string
  readonly projectID: string
  readonly directory: string
  readonly sessionID?: string
  readonly sessionTitle?: string
  readonly originSessionID?: string
  readonly count: number
  readonly createdAt: number
  readonly lastUsedAt?: number
  readonly active: boolean
}

/** One entry with the owner fields needed by a flat search result. */
export type ApprovalEntryView = ApprovalEntry & {
  readonly scope: ApprovalScope
  readonly ownerID: string
  readonly projectID: string
  readonly directory: string
  readonly sessionID?: string
  readonly sessionTitle?: string
  readonly originSessionID?: string
  readonly active: boolean
}

export type ApprovalStats = {
  readonly entries: number
  readonly projects: number
  /** Project owner documents, which is what the Projects list shows. */
  readonly projectOwners: number
  readonly sessions: number
  readonly lastUsedAt?: number
}

export type ApprovalOwnersInput = {
  readonly scope?: ApprovalScope
  readonly projectID?: string
  readonly search?: string
  readonly sort: ApprovalSort
  readonly offset: number
  readonly limit: number
}

export type ApprovalEntriesInput = {
  readonly scope: ApprovalScope
  readonly ownerID: string
  readonly offset: number
  readonly limit: number
}

export type ApprovalSearchInput = {
  readonly query: string
  readonly offset: number
  readonly limit: number
}

export type ApprovalRemoveInput = {
  readonly scope: ApprovalScope
  readonly ownerID: string
  readonly entryID: string
}

export type ApprovalOwnerInput = {
  readonly scope: ApprovalScope
  readonly ownerID: string
}

export type ApprovalOwnersPage = {
  readonly owners: ApprovalOwner[]
  readonly next?: number
}

export type ApprovalEntriesPage = {
  readonly owner?: ApprovalOwner
  readonly entries: ApprovalEntry[]
  readonly next?: number
}

export type ApprovalSearchHit = {
  readonly owner: ApprovalOwner
  readonly entry: ApprovalEntry
}

export type ApprovalSearchPage = {
  readonly hits: ApprovalSearchHit[]
  readonly next?: number
}

export const APPROVALS_PREFIX = "approvals/"
export const MAX_APPROVALS_PER_OWNER = 200
export const DEFAULT_USAGE_FLUSH_MS = 15_000
export const DEFAULT_PAGE_SIZE = 20
export const MAX_PAGE_SIZE = 100

/** The storage key of one owner document. */
export function ownerKey(scope: ApprovalScope, ownerID: string): string {
  return `${APPROVALS_PREFIX}${scope}/${ownerID}`
}

/** Read a scope and owner back from a storage key. */
export function parseOwnerKey(key: string): { scope: ApprovalScope; ownerID: string } | undefined {
  const match = /^approvals\/(project|session)\/(.+)$/.exec(key)
  const scope = match?.[1]
  const ownerID = match?.[2]
  if (scope === undefined || ownerID === undefined || ownerID === "") return undefined
  return { scope: scope as ApprovalScope, ownerID }
}

function readRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function finite(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

function nonNegative(value: unknown): number | undefined {
  const number = finite(value)
  return number === undefined || number < 0 ? undefined : Math.floor(number)
}

function text(value: unknown, max = 500): string | undefined {
  if (typeof value !== "string") return undefined
  const trimmed = value.trim()
  return trimmed === "" || trimmed.length > max ? (trimmed === "" ? undefined : trimmed.slice(0, max)) : trimmed
}

function clamp(value: unknown, min: number, max: number, fallback: number): number {
  const number = finite(value)
  if (number === undefined) return fallback
  return Math.min(max, Math.max(min, Math.floor(number)))
}

/**
 * The entries that cover every operation, or undefined when at least one
 * operation is not approved. The hook uses this for compound commands.
 */
export function matchingEntryIDs(
  entries: readonly ApprovalEntry[],
  ops: readonly GitOp[],
): string[] | undefined {
  if (ops.length === 0) return undefined
  const byOp = new Map<GitOp, string>()
  for (const entry of entries) byOp.set(entry.op, entry.id)
  const ids = new Set<string>()
  for (const op of ops) {
    const id = byOp.get(op)
    if (id === undefined) return undefined
    ids.add(id)
  }
  return [...ids]
}

/**
 * Add operations to an owner document. Existing operations keep their creation
 * time; new operations count the current approval as their first use.
 */
export function addOps(
  owner: ApprovalOwner,
  ops: readonly string[],
  now: number,
  newID: () => string,
): ApprovalOwner {
  const entries = owner.entries.map((entry) => ({ ...entry }))
  const seen = new Set(entries.map((entry) => entry.op))
  for (const raw of ops) {
    if (!isGitOp(raw) || seen.has(raw)) continue
    seen.add(raw)
    entries.push({ id: newID(), op: raw, createdAt: now, lastUsedAt: now, uses: 1 })
  }
  if (entries.length === owner.entries.length) return owner
  return {
    ...owner,
    entries: entries.length > MAX_APPROVALS_PER_OWNER ? leastRecent(entries, MAX_APPROVALS_PER_OWNER) : entries,
  }
}

function leastRecent(entries: ApprovalEntry[], keep: number): ApprovalEntry[] {
  return [...entries]
    .sort((left, right) => (left.lastUsedAt ?? left.createdAt) - (right.lastUsedAt ?? right.createdAt))
    .slice(entries.length - keep)
}

function sanitizeEntries(value: unknown): ApprovalEntry[] {
  if (!Array.isArray(value)) return []
  const byOp = new Map<GitOp, ApprovalEntry>()
  for (const item of value) {
    const record = readRecord(item)
    const id = text(record.id, 200)
    const createdAt = finite(record.createdAt)
    if (id === undefined || createdAt === undefined) continue

    // Version 2 stores `op`. Version 1 stored a host shell pattern; migrate
    // the patterns that name a known git operation and drop the rest, such as
    // `git -C *`, `tail *` and `echo *`.
    let op: GitOp | undefined
    const storedOp = text(record.op, 50)
    if (storedOp !== undefined && isGitOp(storedOp)) {
      op = storedOp
    } else {
      const pattern = text(record.pattern)
      if (pattern !== undefined) {
        const parsed = gitOp(pattern)
        if (parsed !== null) op = parsed
      }
    }
    if (op === undefined) continue

    const lastUsedAt = finite(record.lastUsedAt)
    const uses = nonNegative(record.uses) ?? 0
    const existing = byOp.get(op)
    if (existing === undefined) {
      byOp.set(op, {
        id,
        op,
        createdAt,
        ...(lastUsedAt === undefined ? {} : { lastUsedAt }),
        uses,
      })
    } else {
      byOp.set(op, {
        ...existing,
        createdAt: Math.min(existing.createdAt, createdAt),
        ...(lastUsedAt === undefined
          ? {}
          : { lastUsedAt: Math.max(existing.lastUsedAt ?? 0, lastUsedAt) }),
        uses: Math.max(existing.uses, uses),
      })
    }
  }
  const entries = [...byOp.values()]
  return entries.length > MAX_APPROVALS_PER_OWNER
    ? leastRecent(entries, MAX_APPROVALS_PER_OWNER)
    : entries
}

/**
 * Normalize a stored owner document. When `expected` is given, its key wins:
 * a corrupted document cannot move an approval to another owner.
 */
export function sanitizeOwner(
  value: unknown,
  expected?: { readonly scope: ApprovalScope; readonly ownerID: string },
): ApprovalOwner | undefined {
  const record = readRecord(value)
  const scope = expected?.scope ?? (record.scope === "project" || record.scope === "session" ? record.scope : undefined)
  if (scope === undefined) return undefined

  const projectID = expected?.ownerID !== undefined && scope === "project"
    ? expected.ownerID
    : text(record.projectID, 200)
  if (projectID === undefined) return undefined

  const sessionID = scope === "session"
    ? expected?.ownerID ?? text(record.sessionID, 200)
    : undefined
  if (scope === "session" && sessionID === undefined) return undefined

  const entries = sanitizeEntries(record.entries)
  if (entries.length === 0) return undefined

  const directory = text(record.directory, 2000) ?? ""
  const sessionTitle = scope === "session" ? text(record.sessionTitle, 300) : undefined
  const originSessionID = scope === "session" ? text(record.originSessionID, 200) : undefined
  const createdAt = finite(record.createdAt) ?? entries.reduce((min, entry) => Math.min(min, entry.createdAt), Number.POSITIVE_INFINITY)

  return {
    version: 2,
    scope,
    projectID,
    directory,
    ...(sessionID === undefined ? {} : { sessionID }),
    ...(sessionTitle === undefined ? {} : { sessionTitle }),
    ...(originSessionID === undefined ? {} : { originSessionID }),
    createdAt: Number.isFinite(createdAt) ? createdAt : 0,
    entries,
  }
}

/** The owner's stable ID: the project ID or the root session ID. */
export function ownerID(owner: ApprovalOwner): string {
  return owner.scope === "project" ? owner.projectID : owner.sessionID ?? ""
}

function lastUsed(owner: ApprovalOwner): number | undefined {
  let value: number | undefined
  for (const entry of owner.entries) {
    if (entry.lastUsedAt !== undefined && (value === undefined || entry.lastUsedAt > value)) value = entry.lastUsedAt
  }
  return value
}

export function summarizeOwner(owner: ApprovalOwner, active: boolean): ApprovalOwnerSummary {
  const id = ownerID(owner)
  return {
    scope: owner.scope,
    ownerID: id,
    projectID: owner.projectID,
    directory: owner.directory,
    ...(owner.sessionID === undefined ? {} : { sessionID: owner.sessionID }),
    ...(owner.sessionTitle === undefined ? {} : { sessionTitle: owner.sessionTitle }),
    ...(owner.originSessionID === undefined ? {} : { originSessionID: owner.originSessionID }),
    count: owner.entries.length,
    createdAt: owner.createdAt,
    ...(lastUsed(owner) === undefined ? {} : { lastUsedAt: lastUsed(owner) }),
    active,
  }
}

export function entryView(owner: ApprovalOwner, entry: ApprovalEntry, active: boolean): ApprovalEntryView {
  return {
    ...entry,
    scope: owner.scope,
    ownerID: ownerID(owner),
    projectID: owner.projectID,
    directory: owner.directory,
    ...(owner.sessionID === undefined ? {} : { sessionID: owner.sessionID }),
    ...(owner.sessionTitle === undefined ? {} : { sessionTitle: owner.sessionTitle }),
    ...(owner.originSessionID === undefined ? {} : { originSessionID: owner.originSessionID }),
    active,
  }
}

export function statsOf(owners: readonly ApprovalOwner[]): ApprovalStats {
  let entries = 0
  let projectOwners = 0
  let sessions = 0
  let lastUsedAt: number | undefined
  const projects = new Set<string>()
  for (const owner of owners) {
    entries += owner.entries.length
    projects.add(owner.projectID)
    if (owner.scope === "project") projectOwners += 1
    else sessions += 1
    const used = lastUsed(owner)
    if (used !== undefined && (lastUsedAt === undefined || used > lastUsedAt)) lastUsedAt = used
  }
  return {
    entries,
    projects: projects.size,
    projectOwners,
    sessions,
    ...(lastUsedAt === undefined ? {} : { lastUsedAt }),
  }
}

export function parseOwnersInput(value: unknown): ApprovalOwnersInput {
  const record = readRecord(value)
  return {
    scope: record.scope === "project" || record.scope === "session" ? record.scope : undefined,
    projectID: text(record.projectID, 200),
    search: text(record.search, 200),
    sort: record.sort === "created" || record.sort === "name" ? record.sort : "lastUsed",
    offset: clamp(record.offset, 0, 100_000, 0),
    limit: clamp(record.limit, 1, MAX_PAGE_SIZE, DEFAULT_PAGE_SIZE),
  }
}

export function parseEntriesInput(value: unknown): ApprovalEntriesInput {
  const record = readRecord(value)
  const scope = record.scope === "project" || record.scope === "session" ? record.scope : "project"
  return {
    scope,
    ownerID: text(record.ownerID, 200) ?? "",
    offset: clamp(record.offset, 0, 100_000, 0),
    limit: clamp(record.limit, 1, MAX_PAGE_SIZE, 50),
  }
}

export function parseSearchInput(value: unknown): ApprovalSearchInput {
  const record = readRecord(value)
  return {
    query: text(record.query, 200) ?? "",
    offset: clamp(record.offset, 0, 100_000, 0),
    limit: clamp(record.limit, 1, MAX_PAGE_SIZE, DEFAULT_PAGE_SIZE),
  }
}

export function parseRemoveInput(value: unknown): ApprovalRemoveInput | undefined {
  const record = readRecord(value)
  const scope = record.scope === "project" || record.scope === "session" ? record.scope : undefined
  const owner = text(record.ownerID, 200)
  const entryID = text(record.entryID, 200)
  if (scope === undefined || owner === undefined || entryID === undefined) return undefined
  return { scope, ownerID: owner, entryID }
}

export function parseOwnerInput(value: unknown): ApprovalOwnerInput | undefined {
  const record = readRecord(value)
  const scope = record.scope === "project" || record.scope === "session" ? record.scope : undefined
  const owner = text(record.ownerID, 200)
  if (scope === undefined || owner === undefined) return undefined
  return { scope, ownerID: owner }
}
