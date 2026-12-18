import {
  approvalsContract,
  debugContract,
  settingsContract,
} from "./lib/contracts"
import type {
  ApprovalEntriesInput,
  ApprovalOwnerInput,
  ApprovalOwnersInput,
  ApprovalRemoveInput,
  ApprovalSearchInput,
  ApprovalStats,
  ApprovalOwnerSummary,
  ApprovalEntryView,
} from "./lib/approvals"
import { sanitizeSettings, type PluginSettings } from "./lib/settings"
import type { DebugInfo } from "./lib/format"
import { rpcOutput, settingsEnvelope, versionEnvelope } from "./lib/wire"

export type ApprovalOwnersPage = {
  readonly owners: ApprovalOwnerSummary[]
  readonly next?: number
}

export type ApprovalEntriesPage = {
  readonly owner?: ApprovalOwnerSummary
  readonly entries: ApprovalEntryView[]
  readonly next?: number
}

export type ApprovalSearchPage = {
  readonly entries: ApprovalEntryView[]
  readonly next?: number
}

export type ProjectName = {
  readonly id: string
  readonly name: string
}

type GuiServerResponse = {
  readonly ok: boolean
  readonly status: number
  readonly json?: unknown
  readonly error?: string
}

type GuiServerOptions = { readonly server?: string }

export type GuiHostContext = {
  GetService(name: "Server"): {
    RpcAsync(
      rpcId: string,
      method: string,
      input?: unknown,
      options?: GuiServerOptions,
    ): Promise<GuiServerResponse>
    RequestAsync(
      method: "GET",
      path: string,
      body?: unknown,
      options?: GuiServerOptions,
    ): Promise<GuiServerResponse>
  }
  GetService(name: "Sessions"): {
    Routed(): { readonly serverId?: string } | null
  }
  GetService(name: "Servers"): {
    Current(): string | null
  }
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

export function createGuiApi(ctx: GuiHostContext) {
  const Server = ctx.GetService("Server")

  function options(server: string | undefined): Record<string, unknown> | undefined {
    return server === undefined || server === "" ? undefined : { server }
  }

  async function call(
    rpcId: string,
    method: string,
    input: Record<string, unknown>,
    server: string | undefined,
  ): Promise<unknown> {
    const requestOptions = options(server) as GuiServerOptions | undefined
    const res = requestOptions === undefined
      ? await Server.RpcAsync(rpcId, method, input)
      : await Server.RpcAsync(rpcId, method, input, requestOptions)
    if (!res.ok) throw new Error(res.error ?? `HTTP ${res.status}`)
    return rpcOutput(res.json)
  }

  const callSettings = (method: string, input: Record<string, unknown>, server: string | undefined) =>
    call(settingsContract.id, method, input, server)
  const callDebug = (method: string, input: Record<string, unknown>, server: string | undefined) =>
    call(debugContract.id, method, input, server)
  const callApprovals = (
    method: string,
    input: Record<string, unknown>,
    server: string | undefined,
  ) => call(approvalsContract.id, method, input, server)

  return {
    serverKey(): string | undefined {
      const sessions = ctx.GetService("Sessions")
      const routed = sessions.Routed()
      if (routed?.serverId !== undefined && routed.serverId !== "") return routed.serverId
      const current = ctx.GetService("Servers").Current()
      return current === null || current === "" ? undefined : current
    },

    async getSettings(server: string | undefined): Promise<PluginSettings> {
      const out = await callSettings("get", {}, server)
      return sanitizeSettings(settingsEnvelope(out))
    },

    async setSettings(next: PluginSettings, server: string | undefined): Promise<PluginSettings> {
      const out = await callSettings("set", { settings: next }, server)
      return sanitizeSettings(settingsEnvelope(out))
    },

    async resetSettings(server: string | undefined): Promise<PluginSettings> {
      const out = await callSettings("reset", {}, server)
      return sanitizeSettings(settingsEnvelope(out))
    },

    async version(server: string | undefined): Promise<string> {
      const out = await callSettings("version", {}, server)
      return versionEnvelope(out) ?? ""
    },

    async debugInfo(server: string | undefined): Promise<DebugInfo | undefined> {
      const out: any = await callDebug("info", {}, server)
      if (typeof out?.path !== "string" || typeof out?.bytes !== "number") return undefined
      return { path: out.path, bytes: out.bytes }
    },

    async clearDebug(server: string | undefined): Promise<void> {
      await callDebug("clear", {}, server)
    },

    async approvalStats(server: string | undefined): Promise<ApprovalStats> {
      return (await callApprovals("stats", {}, server)) as ApprovalStats
    },

    async approvalOwners(
      input: Partial<ApprovalOwnersInput>,
      server: string | undefined,
    ): Promise<ApprovalOwnersPage> {
      return (await callApprovals("owners", input as Record<string, unknown>, server)) as ApprovalOwnersPage
    },

    async approvalEntries(
      input: ApprovalEntriesInput,
      server: string | undefined,
    ): Promise<ApprovalEntriesPage> {
      return (await callApprovals("entries", input as Record<string, unknown>, server)) as ApprovalEntriesPage
    },

    async approvalSearch(
      input: ApprovalSearchInput,
      server: string | undefined,
    ): Promise<ApprovalSearchPage> {
      return (await callApprovals("search", input as Record<string, unknown>, server)) as ApprovalSearchPage
    },

    async approvalRemove(
      input: ApprovalRemoveInput,
      server: string | undefined,
    ): Promise<boolean> {
      const out: any = await callApprovals("remove", input as Record<string, unknown>, server)
      return out?.removed === true
    },

    async approvalRemoveOwner(
      input: ApprovalOwnerInput,
      server: string | undefined,
    ): Promise<boolean> {
      const out: any = await callApprovals("removeOwner", input as Record<string, unknown>, server)
      return out?.removed === true
    },

    async approvalRemoveProject(
      projectID: string,
      server: string | undefined,
    ): Promise<number> {
      const out: any = await callApprovals("removeProject", { projectID }, server)
      return typeof out?.removed === "number" ? out.removed : 0
    },

    async approvalPurge(server: string | undefined): Promise<number> {
      const out: any = await callApprovals("purge", { confirm: true }, server)
      return typeof out?.removed === "number" ? out.removed : 0
    },

    async projectNames(server: string | undefined): Promise<Record<string, string>> {
      try {
        const requestOptions = options(server) as GuiServerOptions | undefined
        const res = requestOptions === undefined
          ? await Server.RequestAsync("GET", "/api/project")
          : await Server.RequestAsync("GET", "/api/project", undefined, requestOptions)
        if (!res.ok) return {}
        const body: any = res.json
        const projects = Array.isArray(body) ? body : Array.isArray(body?.data) ? body.data : []
        const names: Record<string, string> = {}
        for (const project of projects) {
          const item = object(project)
          if (item === undefined) continue
          const id = typeof item.id === "string" ? item.id : ""
          const name = typeof item.name === "string" ? item.name.trim() : ""
          if (id !== "" && name !== "") names[id] = name
        }
        return names
      } catch {
        return {}
      }
    },
  }
}

export type GuiApi = ReturnType<typeof createGuiApi>
