import { Rpc } from "@opencode/plugin/rpc"
import { approvalsContract, settingsContract } from "../gui/lib/contracts"

export const BranchGuardSettingsRpc = Rpc.define(settingsContract)
export const BranchGuardApprovalsRpc = Rpc.define(approvalsContract)
