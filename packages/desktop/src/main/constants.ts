import { app } from "electron"

type Channel = "dev" | "beta" | "prod"
const raw = import.meta.env.OPENCODE_CHANNEL
export const CHANNEL: Channel = raw === "dev" || raw === "beta" || raw === "prod" ? raw : "dev"

// This build must never replace itself with an official OpenCode release.
export const UPDATER_ENABLED: boolean = false && app.isPackaged
