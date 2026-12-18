/**
 * Pure RPC contracts shared by the Desktop GUI, server and TUI.
 *
 * This module must stay importable from inside the Psychoscript GUI folder:
 * no host imports, only plain JSON Schema and contract data. Host-bound
 * `Rpc.define(...)` bindings live in server/rpc.ts, server/debug-rpc.ts and
 * tui/rpc.ts.
 */

const Policy = {
  type: "object",
  properties: {
    allow: { type: "array", items: { type: "string" } },
    ask: { type: "array", items: { type: "string" } },
    deny: { type: "array", items: { type: "string" } },
  },
  required: ["allow", "ask", "deny"],
  additionalProperties: false,
} as const

const Effect = { type: "string", enum: ["allow", "ask", "deny"] } as const

const AlwaysScope = { type: "string", enum: ["none", "project", "session"] } as const

const ApprovalScope = { type: "string", enum: ["project", "session"] } as const

const ApprovalSort = { type: "string", enum: ["lastUsed", "created", "name"] } as const

const Rule = {
  type: "object",
  properties: {
    // `match` is the pre-0.3 string form; `matches` is the current list.
    match: { type: "string" },
    matches: { type: "array", items: { type: "string" } },
    overrides: { type: "object", additionalProperties: Effect },
    // Legacy shape, read as full overrides before storing.
    allow: { type: "array", items: { type: "string" } },
    ask: { type: "array", items: { type: "string" } },
    deny: { type: "array", items: { type: "string" } },
  },
  additionalProperties: false,
} as const

const Settings = {
  type: "object",
  properties: {
    enabled: { type: "boolean" },
    default: Policy,
    branches: { type: "array", items: Rule },
    repos: { type: "array", items: Rule },
    debug: { type: "boolean" },
    alwaysScope: AlwaysScope,
  },
  required: ["enabled", "default", "branches", "repos", "debug", "alwaysScope"],
  additionalProperties: false,
} as const

const Envelope = {
  type: "object",
  properties: { settings: Settings },
  required: ["settings"],
  additionalProperties: false,
} as const

const Empty = { type: "object", additionalProperties: false } as const

const Version = {
  type: "object",
  properties: { version: { type: "string" } },
  required: ["version"],
  additionalProperties: false,
} as const

/**
 * The shared settings RPC. `get` returns the fail-closed defaults when nothing
 * is stored; `set` replaces the full object; `reset` removes the stored value;
 * `version` returns the installed plugin version. `updated` reaches every open
 * TUI and desktop window.
 */
export const settingsContract = {
  id: "branch-guard.settings",
  methods: {
    get: { input: Empty, output: Envelope },
    set: { input: Envelope, output: Envelope },
    reset: { input: Empty, output: Envelope },
    version: { input: Empty, output: Version },
  },
  events: {
    updated: { schema: Envelope },
  },
} as const

const OwnerSummary = {
  type: "object",
  properties: {
    scope: ApprovalScope,
    ownerID: { type: "string" },
    projectID: { type: "string" },
    directory: { type: "string" },
    sessionID: { type: "string" },
    sessionTitle: { type: "string" },
    originSessionID: { type: "string" },
    count: { type: "integer" },
    createdAt: { type: "number" },
    lastUsedAt: { type: "number" },
    active: { type: "boolean" },
  },
  required: ["scope", "ownerID", "projectID", "directory", "count", "createdAt", "active"],
  additionalProperties: false,
} as const

const EntryView = {
  type: "object",
  properties: {
    id: { type: "string" },
    op: { type: "string" },
    createdAt: { type: "number" },
    lastUsedAt: { type: "number" },
    uses: { type: "integer" },
    scope: ApprovalScope,
    ownerID: { type: "string" },
    projectID: { type: "string" },
    directory: { type: "string" },
    sessionID: { type: "string" },
    sessionTitle: { type: "string" },
    originSessionID: { type: "string" },
    active: { type: "boolean" },
  },
  required: [
    "id",
    "op",
    "createdAt",
    "uses",
    "scope",
    "ownerID",
    "projectID",
    "directory",
    "active",
  ],
  additionalProperties: false,
} as const

const Stats = {
  type: "object",
  properties: {
    entries: { type: "integer" },
    projects: { type: "integer" },
    projectOwners: { type: "integer" },
    sessions: { type: "integer" },
    lastUsedAt: { type: "number" },
  },
  required: ["entries", "projects", "projectOwners", "sessions"],
  additionalProperties: false,
} as const

const OwnersInput = {
  type: "object",
  properties: {
    scope: ApprovalScope,
    projectID: { type: "string" },
    search: { type: "string" },
    sort: ApprovalSort,
    offset: { type: "integer", minimum: 0 },
    limit: { type: "integer", minimum: 1, maximum: 100 },
  },
  additionalProperties: false,
} as const

const OwnersPage = {
  type: "object",
  properties: {
    owners: { type: "array", items: OwnerSummary },
    next: { type: "integer" },
  },
  required: ["owners"],
  additionalProperties: false,
} as const

const EntriesInput = {
  type: "object",
  properties: {
    scope: ApprovalScope,
    ownerID: { type: "string" },
    offset: { type: "integer", minimum: 0 },
    limit: { type: "integer", minimum: 1, maximum: 100 },
  },
  required: ["scope", "ownerID"],
  additionalProperties: false,
} as const

const EntriesPage = {
  type: "object",
  properties: {
    owner: OwnerSummary,
    entries: { type: "array", items: EntryView },
    next: { type: "integer" },
  },
  required: ["entries"],
  additionalProperties: false,
} as const

const SearchInput = {
  type: "object",
  properties: {
    query: { type: "string" },
    offset: { type: "integer", minimum: 0 },
    limit: { type: "integer", minimum: 1, maximum: 100 },
  },
  required: ["query"],
  additionalProperties: false,
} as const

const SearchPage = {
  type: "object",
  properties: {
    entries: { type: "array", items: EntryView },
    next: { type: "integer" },
  },
  required: ["entries"],
  additionalProperties: false,
} as const

const RemoveInput = {
  type: "object",
  properties: {
    scope: ApprovalScope,
    ownerID: { type: "string" },
    entryID: { type: "string" },
  },
  required: ["scope", "ownerID", "entryID"],
  additionalProperties: false,
} as const

const OwnerInput = {
  type: "object",
  properties: {
    scope: ApprovalScope,
    ownerID: { type: "string" },
  },
  required: ["scope", "ownerID"],
  additionalProperties: false,
} as const

const ProjectInput = {
  type: "object",
  properties: { projectID: { type: "string" } },
  required: ["projectID"],
  additionalProperties: false,
} as const

const PurgeInput = {
  type: "object",
  properties: { confirm: { type: "boolean" } },
  required: ["confirm"],
  additionalProperties: false,
} as const

const Removed = {
  type: "object",
  properties: { removed: { type: "boolean" } },
  required: ["removed"],
  additionalProperties: false,
} as const

const Purged = {
  type: "object",
  properties: { removed: { type: "integer" } },
  required: ["removed"],
  additionalProperties: false,
} as const

/**
 * The approval mirror RPC. `owners` lists one summary per project or root
 * session, so the settings UI never loads every approval at once. `entries`
 * reads one owner, and `search` is the only flat result set.
 */
export const approvalsContract = {
  id: "branch-guard.approvals",
  methods: {
    stats: { input: Empty, output: Stats },
    owners: { input: OwnersInput, output: OwnersPage },
    entries: { input: EntriesInput, output: EntriesPage },
    search: { input: SearchInput, output: SearchPage },
    remove: { input: RemoveInput, output: Removed },
    removeOwner: { input: OwnerInput, output: Removed },
    removeProject: { input: ProjectInput, output: Purged },
    purge: { input: PurgeInput, output: Purged },
  },
  events: {
    updated: { schema: Empty },
  },
} as const

const DebugWrite = {
  type: "object",
  properties: {
    level: { type: "string", enum: ["debug", "warn", "error"] },
    message: { type: "string" },
    details: { type: "string" },
  },
  required: ["level", "message"],
  additionalProperties: false,
} as const

const InfoOutput = {
  type: "object",
  properties: {
    path: { type: "string" },
    bytes: { type: "number" },
  },
  required: ["path", "bytes"],
  additionalProperties: false,
} as const

/**
 * The shared debug contract: every surface reports lines to the server, which
 * owns the log file, and the settings page reads its path and clears it.
 */
export const debugContract = {
  id: "branch-guard.debug",
  methods: {
    info: { input: Empty, output: InfoOutput },
    write: { input: DebugWrite, output: Empty },
    clear: { input: Empty, output: Empty },
  },
  events: {},
} as const
