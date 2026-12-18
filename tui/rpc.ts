import { Rpc } from "@opencode/plugin/rpc"
import { approvalsContract, debugContract, settingsContract } from "../gui/lib/contracts"

/** TUI-local host bindings for the shared pure contracts. */
export const BranchGuardSettingsRpc = Rpc.define(settingsContract)
export const BranchGuardApprovalsRpc = Rpc.define(approvalsContract)
export const BranchGuardDebugRpc = Rpc.define(debugContract)
