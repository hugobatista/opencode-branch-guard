import { Rpc } from "@opencode/plugin/rpc"

// JSON Schema keeps the RPC definition dependency-free and portable. The host
// validates every call and event; the server also sanitizes before it stores.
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
  },
  required: ["enabled", "default", "branches", "repos", "debug"],
  additionalProperties: false,
} as const

const Envelope = {
  type: "object",
  properties: { settings: Settings },
  required: ["settings"],
  additionalProperties: false,
} as const

const Empty = { type: "object", additionalProperties: false } as const

/**
 * The shared settings RPC. `get` returns the fail-closed defaults when nothing
 * is stored; `set` replaces the full object; `reset` removes the stored value.
 * `updated` reaches every open TUI and desktop window.
 */
export const BranchGuardSettingsRpc = Rpc.define({
  id: "branch-guard.settings",
  methods: {
    get: { input: Empty, output: Envelope },
    set: { input: Envelope, output: Envelope },
    reset: { input: Empty, output: Envelope },
  },
  events: {
    updated: { schema: Envelope },
  },
})
