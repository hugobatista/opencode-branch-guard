/** Turn a thrown value or RPC rejection into the short message shown in the UI. */
export function errorText(cause: unknown): string {
  if (cause instanceof Error && cause.message !== "") return cause.message
  if (cause !== null && typeof cause === "object" && "message" in cause) {
    const message = (cause as { message?: unknown }).message
    if (message !== undefined && message !== null) {
      const text = String(message)
      if (text !== "") return text
    }
  }
  return String(cause)
}
