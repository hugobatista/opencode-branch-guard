/** Turn a thrown value into the short message shown in the GUI. */
export function errorText(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}
