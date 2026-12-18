import pkg from "../package.json"

/** The installed package version, inlined by the server build and exposed over RPC. */
export const PLUGIN_VERSION: string = pkg.version
