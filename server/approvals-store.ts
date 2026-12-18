import type { Plugin } from "@opencode/plugin"
import {
  APPROVALS_PREFIX,
  DEFAULT_USAGE_FLUSH_MS,
  addOps,
  entryView,
  matchingEntryIDs,
  ownerKey,
  ownerID as ownerOf,
  parseOwnerKey,
  sanitizeOwner,
  statsOf,
  summarizeOwner,
  type ApprovalEntriesInput,
  type ApprovalEntriesPage,
  type ApprovalEntry,
  type ApprovalEntryView,
  type ApprovalOwner,
  type ApprovalOwnersInput,
  type ApprovalOwnersPage,
  type ApprovalOwnerSummary,
  type ApprovalSearchHit,
  type ApprovalSearchInput,
  type ApprovalSearchPage,
  type ApprovalScope,
  type ApprovalStats,
  type AlwaysScope,
} from "../gui/lib/approvals"

type Storage = Pick<Plugin.Context["storage"], "get" | "set" | "remove" | "scan">

export type ApprovalOwnerMetadata = {
  readonly projectID: string
  readonly directory: string
  readonly sessionID?: string
  readonly sessionTitle?: string
  readonly originSessionID?: string
}

export type RecordResult = {
  readonly owner: ApprovalOwner
  readonly changed: boolean
}

export type ApprovalStoreOptions = {
  readonly storage: Storage
  readonly now?: () => number
  readonly newID?: () => string
  readonly usageFlushMs?: number
}

export type ApprovalStore = {
  find(scope: ApprovalScope, ownerID: string): Promise<ApprovalOwner | undefined>
  record(
    scope: ApprovalScope,
    ownerID: string,
    metadata: ApprovalOwnerMetadata,
    ops: readonly string[],
  ): Promise<RecordResult>
  markUsed(scope: ApprovalScope, ownerID: string, entryIDs: readonly string[]): Promise<void>
  remove(scope: ApprovalScope, ownerID: string, entryID: string): Promise<boolean>
  removeOwner(scope: ApprovalScope, ownerID: string): Promise<boolean>
  removeProject(projectID: string): Promise<number>
  purge(): Promise<number>
  flushUsage(): Promise<void>
  stats(): Promise<ApprovalStats>
  owners(input: ApprovalOwnersInput): Promise<ApprovalOwnersPage>
  entries(input: ApprovalEntriesInput): Promise<ApprovalEntriesPage>
  search(input: ApprovalSearchInput): Promise<ApprovalSearchPage>
}

type PendingUse = {
  uses: number
  lastUsedAt: number
}

/**
 * The shared approval mirror. Writes to one owner are serialized in memory;
 * another location may still write the same owner concurrently, and the last
 * write wins. A lost approval is fail-safe: the next command asks again.
 */
export function createApprovalStore(options: ApprovalStoreOptions): ApprovalStore {
  const storage = options.storage
  const now = options.now ?? (() => Date.now())
  const newID = options.newID ?? (() => crypto.randomUUID())
  const usageFlushMs = options.usageFlushMs ?? DEFAULT_USAGE_FLUSH_MS

  const queues = new Map<string, Promise<unknown>>()
  const pending = new Map<string, Map<string, PendingUse>>()
  const lastFlush = new Map<string, number>()

  function withLock<T>(key: string, run: () => Promise<T>): Promise<T> {
    const previous = queues.get(key) ?? Promise.resolve()
    const next = previous.then(run, run)
    queues.set(key, next.catch(() => undefined))
    return next
  }

  async function readRaw(scope: ApprovalScope, ownerID: string): Promise<ApprovalOwner | undefined> {
    const key = ownerKey(scope, ownerID)
    const value = await storage.get(key)
    if (value === undefined) return undefined
    return sanitizeOwner(value, { scope, ownerID })
  }

  function applyPending(owner: ApprovalOwner): ApprovalOwner {
    const key = ownerKey(owner.scope, ownerOf(owner))
    const uses = pending.get(key)
    if (uses === undefined || uses.size === 0) return owner
    const entries = owner.entries.map((entry): ApprovalEntry => {
      const change = uses.get(entry.id)
      if (change === undefined) return entry
      return {
        ...entry,
        uses: entry.uses + change.uses,
        lastUsedAt: change.lastUsedAt,
      }
    })
    return { ...owner, entries }
  }

  async function readOwner(scope: ApprovalScope, ownerID: string): Promise<ApprovalOwner | undefined> {
    const owner = await readRaw(scope, ownerID)
    return owner === undefined ? undefined : applyPending(owner)
  }

  async function scanKeys(): Promise<string[]> {
    const keys: string[] = []
    const seen = new Set<string>()
    let after: string | undefined
    for (let page = 0; page < 1000; page += 1) {
      const result = await storage.scan({
        prefix: APPROVALS_PREFIX,
        ...(after === undefined ? {} : { after }),
        limit: 100,
      })
      for (const item of result.entries) {
        if (seen.has(item.key)) continue
        seen.add(item.key)
        keys.push(item.key)
      }
      if (result.next === undefined || result.next === after) return keys
      after = result.next
    }
    return keys
  }

  async function readAllOwners(): Promise<ApprovalOwner[]> {
    const owners: ApprovalOwner[] = []
    const seen = new Set<string>()
    let after: string | undefined
    for (let page = 0; page < 1000; page += 1) {
      const result = await storage.scan({
        prefix: APPROVALS_PREFIX,
        ...(after === undefined ? {} : { after }),
        limit: 100,
      })
      for (const item of result.entries) {
        if (seen.has(item.key)) continue
        seen.add(item.key)
        const parsed = parseOwnerKey(item.key)
        if (parsed === undefined) continue
        const owner = sanitizeOwner(item.value, parsed)
        if (owner === undefined) continue
        owners.push(applyPending(owner))
      }
      if (result.next === undefined || result.next === after) return owners
      after = result.next
    }
    return owners
  }

  function lastUsed(owner: ApprovalOwner): number | undefined {
    let value: number | undefined
    for (const entry of owner.entries) {
      if (entry.lastUsedAt !== undefined && (value === undefined || entry.lastUsedAt > value)) value = entry.lastUsedAt
    }
    return value
  }

  function matches(owner: ApprovalOwner, query: string): boolean {
    const needle = query.toLowerCase()
    if (owner.projectID.toLowerCase().includes(needle)) return true
    if (owner.directory.toLowerCase().includes(needle)) return true
    if (owner.sessionID?.toLowerCase().includes(needle) === true) return true
    if (owner.sessionTitle?.toLowerCase().includes(needle) === true) return true
    return owner.entries.some((entry) => entry.op.toLowerCase().includes(needle))
  }

  function sortOwners(owners: ApprovalOwner[], sort: ApprovalOwnersInput["sort"]): ApprovalOwner[] {
    return [...owners].sort((left, right) => {
      if (sort === "created") return right.createdAt - left.createdAt
      if (sort === "name") {
        const leftName = left.scope === "project" ? left.directory : left.sessionTitle ?? left.sessionID ?? ""
        const rightName = right.scope === "project" ? right.directory : right.sessionTitle ?? right.sessionID ?? ""
        return leftName.localeCompare(rightName)
      }
      const leftUsed = lastUsed(left) ?? 0
      const rightUsed = lastUsed(right) ?? 0
      if (leftUsed !== rightUsed) return rightUsed - leftUsed
      return right.createdAt - left.createdAt
    })
  }

  async function flushKey(key: string): Promise<void> {
    const parsed = parseOwnerKey(key)
    if (parsed === undefined) {
      pending.delete(key)
      return
    }
    await withLock(key, async () => {
      const changes = pending.get(key)
      if (changes === undefined || changes.size === 0) {
        lastFlush.set(key, now())
        return
      }
      const owner = await readRaw(parsed.scope, parsed.ownerID)
      if (owner === undefined) {
        pending.delete(key)
        return
      }
      const next = applyPending(owner)
      await storage.set(key, next)
      pending.delete(key)
      lastFlush.set(key, now())
    })
  }

  async function markUsed(scope: ApprovalScope, ownerID: string, entryIDs: readonly string[]): Promise<void> {
    if (entryIDs.length === 0) return
    const key = ownerKey(scope, ownerID)
    const changes = pending.get(key) ?? new Map<string, PendingUse>()
    const at = now()
    for (const id of entryIDs) {
      const current = changes.get(id) ?? { uses: 0, lastUsedAt: at }
      changes.set(id, { uses: current.uses + 1, lastUsedAt: at })
    }
    pending.set(key, changes)
    if (at - (lastFlush.get(key) ?? 0) >= usageFlushMs) await flushKey(key)
  }

  async function record(
    scope: ApprovalScope,
    ownerID: string,
    metadata: ApprovalOwnerMetadata,
    ops: readonly string[],
  ): Promise<RecordResult> {
    const key = ownerKey(scope, ownerID)
    return withLock(key, async () => {
      const existing = await readRaw(scope, ownerID)
      const at = now()
      const base: ApprovalOwner = existing ?? {
        version: 2,
        scope,
        projectID: metadata.projectID,
        directory: metadata.directory,
        ...(scope === "session" ? { sessionID: ownerID } : {}),
        ...(metadata.sessionTitle === undefined ? {} : { sessionTitle: metadata.sessionTitle }),
        ...(metadata.originSessionID === undefined ? {} : { originSessionID: metadata.originSessionID }),
        createdAt: at,
        entries: [],
      }
      const withPending = applyPending(base)
      const merged = addOps(withPending, ops, at, newID)
      if (existing === undefined && merged.entries.length === 0) {
        return { owner: withPending, changed: false }
      }
      const sessionTitle = scope === "session" ? metadata.sessionTitle ?? merged.sessionTitle : undefined
      const originSessionID =
        scope === "session" ? metadata.originSessionID ?? merged.originSessionID : undefined
      const next: ApprovalOwner = {
        ...merged,
        projectID: metadata.projectID,
        directory: metadata.directory,
        ...(scope === "session" ? { sessionID: ownerID } : {}),
        ...(sessionTitle === undefined ? {} : { sessionTitle }),
        ...(originSessionID === undefined ? {} : { originSessionID }),
      }
      const added = merged.entries.some((entry) => !withPending.entries.some((item) => item.id === entry.id))
      const changed =
        existing === undefined ||
        added ||
        next.projectID !== existing.projectID ||
        next.directory !== existing.directory ||
        next.sessionTitle !== existing.sessionTitle ||
        next.originSessionID !== existing.originSessionID
      if (!changed) return { owner: withPending, changed: false }
      await storage.set(key, next)
      pending.delete(key)
      lastFlush.set(key, at)
      return { owner: next, changed: true }
    })
  }

  async function remove(scope: ApprovalScope, ownerID: string, entryID: string): Promise<boolean> {
    const key = ownerKey(scope, ownerID)
    return withLock(key, async () => {
      const owner = await readRaw(scope, ownerID)
      if (owner === undefined) return false
      const withPending = applyPending(owner)
      const entries = withPending.entries.filter((entry) => entry.id !== entryID)
      if (entries.length === withPending.entries.length) return false
      if (entries.length === 0) {
        await storage.remove(key)
      } else {
        await storage.set(key, { ...withPending, entries })
      }
      pending.delete(key)
      lastFlush.set(key, now())
      return true
    })
  }

  async function removeOwner(scope: ApprovalScope, ownerID: string): Promise<boolean> {
    const key = ownerKey(scope, ownerID)
    return withLock(key, async () => {
      const exists = (await storage.get(key)) !== undefined
      await storage.remove(key)
      pending.delete(key)
      lastFlush.delete(key)
      return exists
    })
  }

  async function removeProject(projectID: string): Promise<number> {
    const owners = (await readAllOwners()).filter((owner) => owner.projectID === projectID)
    let removed = 0
    for (const owner of owners) {
      if (await removeOwner(owner.scope, ownerOf(owner))) removed += 1
    }
    return removed
  }

  async function purge(): Promise<number> {
    const keys = await scanKeys()
    let removed = 0
    for (const key of keys) {
      const parsed = parseOwnerKey(key)
      if (parsed === undefined) continue
      if (await removeOwner(parsed.scope, parsed.ownerID)) removed += 1
    }
    return removed
  }

  async function flushUsage(): Promise<void> {
    for (const key of [...pending.keys()]) await flushKey(key)
  }

  return {
    find: readOwner,
    record,
    markUsed,
    remove,
    removeOwner,
    removeProject,
    purge,
    flushUsage,
    async stats() {
      return statsOf(await readAllOwners())
    },
    async owners(input) {
      const owners = await readAllOwners()
      const filtered = owners.filter(
        (owner) =>
          (input.scope === undefined || owner.scope === input.scope) &&
          (input.projectID === undefined || owner.projectID === input.projectID) &&
          (input.search === undefined || matches(owner, input.search)),
      )
      const sorted = sortOwners(filtered, input.sort)
      const page = sorted.slice(input.offset, input.offset + input.limit)
      const next = input.offset + page.length < sorted.length ? input.offset + page.length : undefined
      return { owners: page, ...(next === undefined ? {} : { next }) }
    },
    async entries(input) {
      const owner = await readOwner(input.scope, input.ownerID)
      if (owner === undefined) return { entries: [] }
      const sorted = [...owner.entries].sort((left, right) => {
        const leftUsed = left.lastUsedAt ?? left.createdAt
        const rightUsed = right.lastUsedAt ?? right.createdAt
        return rightUsed - leftUsed
      })
      const page = sorted.slice(input.offset, input.offset + input.limit)
      const next = input.offset + page.length < sorted.length ? input.offset + page.length : undefined
      return { owner, entries: page, ...(next === undefined ? {} : { next }) }
    },
    async search(input) {
      if (input.query === "") return { hits: [] }
      const needle = input.query.toLowerCase()
      const hits: ApprovalSearchHit[] = []
      for (const owner of await readAllOwners()) {
        const ownerMatches =
          owner.directory.toLowerCase().includes(needle) ||
          owner.projectID.toLowerCase().includes(needle) ||
          owner.sessionID?.toLowerCase().includes(needle) === true ||
          owner.sessionTitle?.toLowerCase().includes(needle) === true
        for (const entry of owner.entries) {
          if (!ownerMatches && !entry.op.toLowerCase().includes(needle)) continue
          hits.push({ owner, entry })
        }
      }
      hits.sort((left, right) => {
        const leftUsed = left.entry.lastUsedAt ?? left.entry.createdAt
        const rightUsed = right.entry.lastUsedAt ?? right.entry.createdAt
        return rightUsed - leftUsed
      })
      const page = hits.slice(input.offset, input.offset + input.limit)
      const next = input.offset + page.length < hits.length ? input.offset + page.length : undefined
      return { hits: page, ...(next === undefined ? {} : { next }) }
    },
  }
}

/** Re-exported so callers do not import the summary helpers from two files. */
export {
  entryView,
  matchingEntryIDs,
  summarizeOwner,
}
export type {
  ApprovalEntryView,
  ApprovalOwnerSummary,
  AlwaysScope,
}
