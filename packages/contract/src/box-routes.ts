import type { Contract } from "./contract"

type Procedure = {
  [G in keyof Contract & string]: `${G}/${keyof Contract[G] & string}`
}[keyof Contract & string]

/**
 * What agentbox-ui reaches of agentbox under `/hermes/api/box/`, and nothing else. Caddyfile.tmpl
 * holds the same list (a test compares them); the mock server uses this one.
 */
export const BOX_PROCEDURES = [
  "auth/me",
  "auth/changePassword",
  "system/info",
  "system/doctor",
  "system/services",
  "onboarding/get",
  "onboarding/save",
  "onboarding/complete",
  "guide/get",
  "guide/start",
  "guide/send",
  "guide/approve",
  "guide/retry",
  "ai/status",
  "ai/accountLoginStart",
  "ai/accountLoginFinish",
  "ai/hermesLoginStart",
  "ai/accountRemove",
  "ai/accountSetDefault",
  "ai/connections",
  "ai/setConnections",
  "ai/setApiKey",
  "ai/removeApiKey",
  "ai/setHermesModel",
  "ai/probe",
  "flows/get",
  "flows/cancel",
  "catalog/search",
  "catalog/get",
  "catalog/suggest",
  "toolkit/get",
  "toolkit/apply",
  "toolkit/connect",
  "workflows/list",
  "workflows/start",
  "workflows/stop",
  "soul/get",
  "soul/save",
  "soul/regenerate",
  "soul/rules",
  "soul/saveRules",
  "soul/templateUrl",
  "profiles/list",
  "profiles/draft",
  "profiles/create",
  "profiles/remove",
  "clis/status",
  "clis/authStart",
  "clis/setToken",
  "clis/signOut",
  "git/identity",
  "git/setIdentity",
  "ssh/status",
  "ssh/generate",
  "ssh/replace",
  "ssh/register",
  "ssh/check",
  "repos/list",
  "repos/local",
  "repos/clone",
  "repos/remove",
  "browser/status",
  "browser/setLock",
  "browser/open",
  "devices/list",
  "devices/pairStart",
  "devices/rename",
  "devices/revoke",
  "runs/list",
  "runs/get",
  "runs/cancel",
  "runs/events",
] as const satisfies readonly Procedure[]

/** Names released apps already use. */
const SHORT = {
  update: "system/update",
  "update/start": "system/updateStart",
  "update/auto": "system/updateAuto",
  cloud: "system/cloud",
  ideas: "onboarding/ideas",
  ai: "ai/connected",
  setup: "onboarding/overview",
  "setup/dismiss": "onboarding/dismiss",
} as const satisfies Record<string, Procedure>

/** Route below `/hermes/api/box/` → path on the agentbox server. */
export const BOX_ROUTES: Readonly<Record<string, string>> = {
  ...Object.fromEntries([
    ...BOX_PROCEDURES.map((p) => [p, `/api/rpc/${p}`]),
    ...Object.entries(SHORT).map(([route, p]) => [route, `/api/rpc/${p}`]),
  ]),
  // Files, not oRPC.
  "data/download": "/api/download",
  "data/restore": "/api/restore",
}
