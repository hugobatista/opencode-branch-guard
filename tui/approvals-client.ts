import type { OpenCodeClient } from "@opencode/client"
import type {
  ApprovalEntriesInput,
  ApprovalEntryView,
  ApprovalOwnerInput,
  ApprovalOwnerSummary,
  ApprovalOwnersInput,
  ApprovalRemoveInput,
  ApprovalSearchInput,
  ApprovalStats,
} from "../gui/lib/approvals"
import { BranchGuardApprovalsRpc } from "./rpc"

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

/**
 * Typed client for the approval mirror. The server owns the store; the TUI and
 * Desktop only list owners, read one owner, or search.
 */
export type ApprovalsClient = {
  stats(): Promise<ApprovalStats>
  owners(input: ApprovalOwnersInput): Promise<ApprovalOwnersPage>
  entries(input: ApprovalEntriesInput): Promise<ApprovalEntriesPage>
  search(input: ApprovalSearchInput): Promise<ApprovalSearchPage>
  remove(input: ApprovalRemoveInput): Promise<boolean>
  removeOwner(input: ApprovalOwnerInput): Promise<boolean>
  removeProject(projectID: string): Promise<number>
  purge(): Promise<number>
  subscribe(handler: () => void): () => void
}

export function createApprovalsClient(client: () => OpenCodeClient): ApprovalsClient {
  function rpc() {
    const current = client()
    if (typeof current.rpc !== "function") return undefined
    return current.rpc(BranchGuardApprovalsRpc)
  }

  function required() {
    const value = rpc()
    if (value === undefined) throw new Error("Branch Guard approvals are unavailable.")
    return value
  }

  return {
    stats: async () => (await required().stats({})) as ApprovalStats,
    owners: async (input) => (await required().owners(input)) as ApprovalOwnersPage,
    entries: async (input) => (await required().entries(input)) as ApprovalEntriesPage,
    search: async (input) => (await required().search(input)) as ApprovalSearchPage,
    remove: async (input) => {
      const result = (await required().remove(input)) as { removed: boolean }
      return result.removed
    },
    removeOwner: async (input) => {
      const result = (await required().removeOwner(input)) as { removed: boolean }
      return result.removed
    },
    removeProject: async (projectID) => {
      const result = (await required().removeProject({ projectID })) as { removed: number }
      return result.removed
    },
    purge: async () => {
      const result = (await required().purge({ confirm: true })) as { removed: number }
      return result.removed
    },
    subscribe: (handler) => {
      const value = rpc()
      if (value === undefined) return () => {}
      try {
        return value.events.on("updated", handler)
      } catch {
        return () => {}
      }
    },
  }
}
