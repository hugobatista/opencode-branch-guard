import { describe, expect, test } from "bun:test"
import {
  addOps,
  entryView,
  matchingEntryIDs,
  ownerKey,
  parseEntriesInput,
  parseOwnerInput,
  parseOwnerKey,
  parseOwnersInput,
  parseRemoveInput,
  parseSearchInput,
  sanitizeOwner,
  statsOf,
  summarizeOwner,
  type ApprovalEntry,
  type ApprovalOwner,
} from "../gui/lib/approvals"
import { createApprovalStore } from "../server/approvals-store"

const entry = (id: string, op: ApprovalEntry["op"], createdAt = 1000): ApprovalEntry => ({
  id,
  op,
  createdAt,
  uses: 0,
})

function owner(overrides: Partial<ApprovalOwner> = {}): ApprovalOwner {
  return {
    version: 2,
    scope: "project",
    projectID: "project_1",
    directory: "/repo",
    createdAt: 1000,
    entries: [entry("entry_1", "commit")],
    ...overrides,
  }
}

function fakeStorage() {
  const values = new Map<string, unknown>()
  return {
    values,
    get: async (key: string) => values.get(key),
    set: async (key: string, value: unknown) => {
      values.set(key, value)
    },
    remove: async (key: string) => {
      values.delete(key)
    },
    scan: async (input: { prefix: string; after?: string; limit?: number }) => {
      const keys = [...values.keys()].filter((key) => key.startsWith(input.prefix)).sort()
      const start = input.after === undefined ? 0 : keys.indexOf(input.after) + 1
      const page = keys.slice(start, start + (input.limit ?? 100))
      const last = page[page.length - 1]
      return {
        entries: page.map((key) => ({ key, value: values.get(key) })),
        ...(start + page.length < keys.length && last !== undefined ? { next: last } : {}),
      }
    },
  }
}

describe("matchingEntryIDs", () => {
  const entries = [entry("add", "add"), entry("commit", "commit")]

  test("requires every operation to be approved", () => {
    expect(matchingEntryIDs(entries, ["add", "commit"])).toEqual(["add", "commit"])
    expect(matchingEntryIDs(entries, ["commit"])).toEqual(["commit"])
    expect(matchingEntryIDs(entries, ["push"])).toBeUndefined()
    expect(matchingEntryIDs(entries, [])).toBeUndefined()
  })
})

describe("addOps", () => {
  test("keeps existing operations and counts new ones", () => {
    let id = 1
    const next = addOps(owner(), ["commit", "push"], 2000, () => `entry_${++id}`)
    expect(next.entries.map((item) => item.op)).toEqual(["commit", "push"])
    expect(next.entries[1]?.uses).toBe(1)
    expect(next.entries[1]?.id).toBe("entry_2")
  })

  test("ignores unknown and duplicate operations", () => {
    const next = addOps(owner(), ["", "nope", "commit"], 2000, () => "new")
    expect(next.entries).toHaveLength(1)
  })
})

describe("sanitizeOwner", () => {
  test("normalizes a version 2 document and deduplicates operations", () => {
    const value = {
      version: 2,
      scope: "project",
      projectID: "project_1",
      directory: "/repo",
      createdAt: 1000,
      entries: [
        { id: "a", op: "commit", createdAt: 1000, uses: 2 },
        { id: "b", op: "commit", createdAt: 2000, uses: 1 },
        { id: "c", op: "nope", createdAt: 1000, uses: 1 },
      ],
    }
    const parsed = sanitizeOwner(value)
    expect(parsed?.version).toBe(2)
    expect(parsed?.entries).toHaveLength(1)
    expect(parsed?.entries[0]?.id).toBe("a")
  })

  test("migrates version 1 shell patterns to git operations", () => {
    const value = {
      scope: "project",
      projectID: "project_1",
      directory: "/repo",
      createdAt: 1000,
      entries: [
        { id: "a", pattern: "git add *", createdAt: 1000, uses: 2 },
        { id: "b", pattern: "git commit *", createdAt: 1000, uses: 1 },
        { id: "c", pattern: "git -C *", createdAt: 1000, uses: 1 },
        { id: "d", pattern: "tail *", createdAt: 1000, uses: 1 },
        { id: "e", pattern: "echo *", createdAt: 1000, uses: 1 },
        { id: "f", pattern: "[ *", createdAt: 1000, uses: 1 },
      ],
    }
    const parsed = sanitizeOwner(value)
    expect(parsed?.entries.map((item) => item.op)).toEqual(["add", "commit"])
  })

  test("the expected key wins over a corrupted document", () => {
    const parsed = sanitizeOwner(
      {
        version: 2,
        scope: "project",
        projectID: "other",
        directory: "/repo",
        entries: [{ id: "a", op: "commit", createdAt: 1000, uses: 0 }],
      },
      { scope: "project", ownerID: "expected" },
    )
    expect(parsed?.projectID).toBe("expected")
  })

  test("a session document requires a session ID", () => {
    expect(
      sanitizeOwner({
        version: 2,
        scope: "session",
        projectID: "project_1",
        directory: "/repo",
        entries: [{ id: "a", op: "commit", createdAt: 1000, uses: 0 }],
      }),
    ).toBeUndefined()
  })

  test("an empty document is ignored", () => {
    expect(sanitizeOwner({ version: 2, scope: "project", projectID: "p", directory: "/repo", entries: [] })).toBeUndefined()
  })
})

test("summaries expose the owner identity, counts and last use", () => {
  const value = owner({
    entries: [
      { id: "a", op: "commit", createdAt: 1000, lastUsedAt: 3000, uses: 2 },
      { id: "b", op: "push", createdAt: 2000, uses: 0 },
    ],
  })
  const summary = summarizeOwner(value, true)
  expect(summary).toMatchObject({
    scope: "project",
    ownerID: "project_1",
    count: 2,
    createdAt: 1000,
    lastUsedAt: 3000,
    active: true,
  })
  const view = entryView(value, value.entries[0]!, true)
  expect(view).toMatchObject({ op: "commit", projectID: "project_1", active: true })
})

test("stats count entries, distinct projects and sessions", () => {
  const project = owner()
  const session = owner({
    scope: "session",
    sessionID: "ses_1",
    sessionTitle: "Session",
    projectID: "project_2",
    entries: [{ id: "s", op: "add", createdAt: 2000, lastUsedAt: 4000, uses: 1 }],
  })
  expect(statsOf([project, session])).toEqual({
    entries: 2,
    projects: 2,
    projectOwners: 1,
    sessions: 1,
    lastUsedAt: 4000,
  })
})

test("owner keys parse back to a scope and owner", () => {
  expect(ownerKey("session", "ses_1")).toBe("approvals/session/ses_1")
  expect(parseOwnerKey("approvals/session/ses_1")).toEqual({ scope: "session", ownerID: "ses_1" })
  expect(parseOwnerKey("other/session/ses_1")).toBeUndefined()
})

test("RPC inputs are clamped and defaulted", () => {
  expect(parseOwnersInput({ scope: "session", sort: "name", offset: -5, limit: 1000 })).toEqual({
    scope: "session",
    projectID: undefined,
    search: undefined,
    sort: "name",
    offset: 0,
    limit: 100,
  })
  expect(parseEntriesInput({ scope: "session", ownerID: "ses_1", limit: 0 })).toEqual({
    scope: "session",
    ownerID: "ses_1",
    offset: 0,
    limit: 1,
  })
  expect(parseSearchInput({ query: "commit" })).toEqual({ query: "commit", offset: 0, limit: 20 })
  expect(parseRemoveInput({ scope: "project", ownerID: "p", entryID: "e" })).toEqual({
    scope: "project",
    ownerID: "p",
    entryID: "e",
  })
  expect(parseOwnerInput({ scope: "project", ownerID: "p" })).toEqual({ scope: "project", ownerID: "p" })
  expect(parseRemoveInput({ scope: "project" })).toBeUndefined()
})

describe("approval store", () => {
  test("records, finds and marks operations as used", async () => {
    const storage = fakeStorage()
    let clock = 1000
    let id = 0
    const store = createApprovalStore({
      storage: storage as never,
      now: () => clock,
      newID: () => `entry_${++id}`,
      usageFlushMs: 15_000,
    })
    const metadata = { projectID: "project_1", directory: "/repo" }
    const recorded = await store.record("project", "project_1", metadata, ["commit"])
    expect(recorded.changed).toBe(true)
    expect(recorded.owner.entries[0]?.uses).toBe(1)

    const again = await store.record("project", "project_1", metadata, ["commit"])
    expect(again.changed).toBe(false)

    const found = await store.find("project", "project_1")
    expect(found?.entries[0]?.op).toBe("commit")
    clock = 2000
    await store.markUsed("project", "project_1", [found!.entries[0]!.id])
    const pending = await store.find("project", "project_1")
    expect(pending?.entries[0]?.uses).toBe(2)
    expect(pending?.entries[0]?.lastUsedAt).toBe(2000)

    await store.flushUsage()
    const stored = storage.values.get(ownerKey("project", "project_1")) as ApprovalOwner
    expect(stored.entries[0]?.uses).toBe(2)
  })

  test("lists owners and entries, searches and stats", async () => {
    const storage = fakeStorage()
    const store = createApprovalStore({ storage: storage as never, now: () => 1000, newID: () => "x" })
    await store.record("project", "project_1", { projectID: "project_1", directory: "/one" }, ["commit"])
    await store.record(
      "session",
      "ses_1",
      { projectID: "project_1", directory: "/one", sessionTitle: "Session" },
      ["push"],
    )

    const stats = await store.stats()
    expect(stats).toMatchObject({ entries: 2, projects: 1, sessions: 1 })

    const owners = await store.owners({
      sort: "lastUsed",
      offset: 0,
      limit: 20,
    })
    expect(owners.owners).toHaveLength(2)

    const entries = await store.entries({
      scope: "session",
      ownerID: "ses_1",
      offset: 0,
      limit: 20,
    })
    expect(entries.entries[0]?.op).toBe("push")

    const hits = await store.search({ query: "commit", offset: 0, limit: 20 })
    expect(hits.hits).toHaveLength(1)
    expect(hits.hits[0]?.entry.op).toBe("commit")
  })

  test("removes entries, owners, projects and everything", async () => {
    const storage = fakeStorage()
    let id = 0
    const store = createApprovalStore({
      storage: storage as never,
      now: () => 1000,
      newID: () => `entry_${++id}`,
    })
    await store.record("project", "project_1", { projectID: "project_1", directory: "/one" }, [
      "commit",
      "push",
    ])
    await store.record(
      "session",
      "ses_1",
      { projectID: "project_1", directory: "/one", sessionTitle: "Session" },
      ["add"],
    )
    await store.record("project", "project_2", { projectID: "project_2", directory: "/two" }, ["tag"])

    const entries = await store.entries({
      scope: "project",
      ownerID: "project_1",
      offset: 0,
      limit: 20,
    })
    expect(await store.remove("project", "project_1", entries.entries[0]!.id)).toBe(true)
    expect(await store.removeOwner("session", "ses_1")).toBe(true)
    expect(await store.removeProject("project_1")).toBe(1)
    expect((await store.stats()).entries).toBe(1)
    expect(await store.purge()).toBe(1)
    expect((await store.stats()).entries).toBe(0)
  })
})
