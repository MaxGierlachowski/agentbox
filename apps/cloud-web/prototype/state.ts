import { useSyncExternalStore } from "react"

export type Location = "fsn1" | "hel1"
export type Box = {
  id: string
  name: string
  location: Location
  /** Start of the build (ms). */
  buildAt: number
  stopped?: boolean
  restartAt?: number
  createdAt: number
  /** Only these people; everybody when missing. */
  access?: string[]
  /** Ace's setup was finished on it. */
  setup?: boolean
  trial: boolean
}
export type Person = { id: string; name: string; email: string; role: "member" | "admin" }
export type Page = "boxes" | "access" | "billing" | "account"
export type State = {
  stage:
    | "signup"
    | "configure"
    | "checkout"
    | "building"
    | "intro"
    | "waiting"
    | "chat"
    | "app"
    | "saas"
  page: Page
  user: { name: string; email: string; via: string }
  draft: { name: string; location: Location; template: string }
  box: string | null
  boxes: Box[]
  people: Person[]
  invites: { email: string; role: Person["role"] }[]
  invoices: { id: string; box: string; at: number; cents: number }[]
  canceled: Record<string, boolean>
  open: Record<string, "done" | "later" | "hidden">
  data: Record<string, unknown>
  settings?: string | null
  setup: string | null
  sample: boolean
  run: number
  [key: string]: unknown
}
type Store = {
  get(): State
  set(patch: Partial<State> | ((s: State) => Partial<State>)): void
  sub(f: () => void): () => void
  reset(patch?: Partial<State>): void
  newName(): string
}
export const store = (window as unknown as { __proto: Store }).__proto
export const useProto = () => useSyncExternalStore(store.sub, store.get)
export const go = (stage: State["stage"], patch: Partial<State> = {}) =>
  store.set({ stage, ...patch })
export const page = (p: Page) => go("saas", { page: p })
export const DOMAIN = "box.agentbox.mxgi.io"
/** The prototype builds in 75 s, a real box takes about two minutes. */
export const BUILD_MS = 75_000
export const progressOf = (box: Box | undefined, now = Date.now()) => {
  if (!box) return 0
  const from = box.restartAt ?? box.buildAt
  const total = box.restartAt ? 6_000 : BUILD_MS
  return Math.min(1, Math.max(0, (now - from) / total))
}
export const isReady = (box?: Box, now = Date.now()) => progressOf(box, now) >= 1 && !box?.stopped
export const currentBox = (s: State) => s.boxes.find((b) => b.id === s.box)
