// Minimal scheduler globals used when the TUI-agnostic GUI settings sync is
// imported by Bun tests. The real declarations come from the host contract in
// gui/tsconfig.json.
type TaskHandle = { cancel(): void }
declare const task: {
  delay(seconds: number, callback: () => void): TaskHandle
  cancel(handle: TaskHandle): void
}
