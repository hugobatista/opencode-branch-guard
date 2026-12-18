import { formatBytes, type DebugInfo } from "./lib/format"

export function DebugSectionView(props: {
  readonly debug: boolean
  readonly info: DebugInfo | undefined
  readonly onToggle: (enabled: boolean) => void
  readonly onCopy: () => void
  readonly onReveal: () => void
  readonly onClear: () => void
}) {
  return (
    <settingsList key="branch-guard-debug-list" title="Debug">
      <settingsRow
        id="branch-guard-debug"
        title="Debug logging"
        description="Write [branch-guard] diagnostic lines to the log file on the server. The log never includes prompts, command output, tokens or credentials."
      >
        <switch
          label="Debug logging"
          checked={props.debug}
          onChange={(event) => {
            if (typeof event.checked === "boolean") props.onToggle(event.checked)
          }}
        />
      </settingsRow>
      <settingsRow
        id="branch-guard-debug-path"
        title="Log file"
        description={
          props.info !== undefined
            ? `${props.info.path} · ${formatBytes(props.info.bytes)}`
            : "Loading…"
        }
      >
        <row gap={6}>
          <button size="small" variant="ghost" text="Copy" onPress={props.onCopy} />
          <button size="small" variant="ghost" text="Reveal" onPress={props.onReveal} />
        </row>
      </settingsRow>
      <settingsRow
        id="branch-guard-debug-clear"
        title="Clear debug log"
        description="Remove the current debug log file. The next debug line creates it again."
      >
        <button size="small" variant="danger" text="Clear" onPress={props.onClear} />
      </settingsRow>
    </settingsList>
  )
}
