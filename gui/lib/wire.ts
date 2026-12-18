/**
 * Pure helpers for the Psychoscript GUI's RPC and event payloads.
 *
 * The host wraps RPC answers differently across versions (`json.output` or
 * `json.data.output`), and event payloads may nest the same way. Keep the
 * unwrapping rules here so the GUI stays small and unit-testable.
 */

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

/** Extract the plugin output from a `Server.RpcAsync` response body. */
export function rpcOutput(json: unknown): unknown {
  const body = record(json)
  if (body === undefined) return undefined
  if ("output" in body) return body.output
  const data = record(body.data)
  if (data !== undefined && "output" in data) return data.output
  return json
}

/** Extract the `{ settings }` envelope from an RPC answer or event payload. */
export function settingsEnvelope(input: unknown): unknown {
  let current: unknown = input
  for (let depth = 0; depth < 4; depth += 1) {
    const body = record(current)
    if (body === undefined) return undefined
    if ("settings" in body) return body.settings
    if ("output" in body) {
      current = body.output
      continue
    }
    const data = record(body.data)
    if (data !== undefined) {
      current = data
      continue
    }
    return undefined
  }
  return undefined
}

/** Extract the `{ version }` envelope from a version RPC answer. */
export function versionEnvelope(input: unknown): string | undefined {
  let current: unknown = input
  for (let depth = 0; depth < 4; depth += 1) {
    const body = record(current)
    if (body === undefined) return undefined
    if (typeof body.version === "string") return body.version
    if ("output" in body) {
      current = body.output
      continue
    }
    const data = record(body.data)
    if (data !== undefined) {
      current = data
      continue
    }
    return undefined
  }
  return undefined
}
