import type { ApprovalEntryView, ApprovalOwnerSummary, ApprovalStats, AlwaysScope } from "./approvals"

export type OwnerLike = Pick<
  ApprovalOwnerSummary | ApprovalEntryView,
  "scope" | "projectID" | "directory" | "sessionID" | "sessionTitle"
>

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

function two(value: number): string {
  return value < 10 ? `0${value}` : String(value)
}

/**
 * A stable, human date for a timestamp in milliseconds.
 *
 * Psychoscript has no global Intl, so this formats from the standard Date
 * getters instead of relying on locale APIs. The TUI and Desktop then show the
 * same timestamp format.
 */
export function formatWhen(value: number | undefined): string {
  if (value === undefined) return "never"
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return "unknown"
  const month = MONTHS[date.getMonth()] ?? "Jan"
  return `${two(date.getDate())} ${month} ${date.getFullYear()}, ${two(date.getHours())}:${two(date.getMinutes())}`
}

/** The last path component, for projects without a configured name. */
export function basename(path: string): string {
  const parts = path.replace(/[\\/]+$/, "").split(/[\\/]/)
  return parts[parts.length - 1] ?? path
}

export function ownerTitle(owner: OwnerLike, names?: Readonly<Record<string, string>>): string {
  if (owner.scope === "project") {
    return names?.[owner.projectID]?.trim() || basename(owner.directory) || "Unknown project"
  }
  return owner.sessionTitle?.trim() || "Untitled session"
}

export function ownerSubtitle(owner: OwnerLike, names?: Readonly<Record<string, string>>): string {
  const project = names?.[owner.projectID]?.trim() || basename(owner.directory)
  const path = owner.directory.trim()
  if (owner.scope === "project") return path || project
  const id = owner.sessionID === undefined ? undefined : `${owner.sessionID.slice(0, 12)}…`
  return [project, id].filter((part): part is string => part !== undefined && part !== "").join(" · ")
}

export function entryDescription(entry: ApprovalEntryView): string {
  const saved = `Saved ${formatWhen(entry.createdAt)}`
  if (entry.lastUsedAt === undefined) return `${saved} · never used`
  return `${saved} · used ${entry.uses}× · last ${formatWhen(entry.lastUsedAt)}`
}

export function activeLabel(owner: OwnerLike, scope: AlwaysScope): string {
  return scope !== "none" && owner.scope === scope ? "in use" : "not in use"
}

export function approvalCounts(stats: ApprovalStats | undefined): string {
  if (stats === undefined) return "Loading…"
  const entries = `${stats.entries} operation${stats.entries === 1 ? "" : "s"}`
  const projects = `${stats.projects} project${stats.projects === 1 ? "" : "s"}`
  const sessions = `${stats.sessions} session${stats.sessions === 1 ? "" : "s"}`
  return `${entries} across ${projects} · ${sessions}`
}

export function alwaysScopeDescription(scope: AlwaysScope): string {
  if (scope === "none") {
    return "Branch Guard keeps asking. The host still saves its own project rule."
  }
  if (scope === "session") {
    return "Stop asking only in the session where you approved it, including its subagents. The host still saves its own project rule."
  }
  return "Stop asking in every session of this project. The host still saves its own project rule."
}
