import {
  type BrowserSignIn as BrowserRequest,
  BrowserSignIn,
  BrowserSignInFinish,
  type BrowserSignInStarted,
  SIGN_IN_REFUSALS as CLOUD_REFUSALS,
  type SignInReason as CloudReason,
  type CloudSignedIn,
  EdgeDeviceRequest,
} from "@workspace/cloud-contract"
import {
  type BoxConnection,
  type DoorCheck,
  type NewDevice,
  type ServiceKey,
  type SignedIn,
  type SignInDoor,
  type SignInReason,
  SignInRequest,
  type SignInServer,
} from "@workspace/contract"
import { type Answer, addDevice, type MockPerson, OWNER_ID, personFor } from "./members"
import type { MockState } from "./state"

// Signing in on a new device, as a box answers it and as Agentbox Cloud does (`server`).

const WRONG_PASSWORDS = 10
const CONNECT_MS = 10 * 60_000

interface Waiting extends BrowserRequest {
  code: string
  expiresAt: number
  /** Id of the person who confirmed it in the browser. */
  person: string | null
}
export interface SignInState {
  /** Who answers `/api/signin`. */
  server: SignInServer["kind"]
  /** Cloud: the account has a second factor. */
  needsBrowser: boolean
  /** Cloud: how many boxes the person may use. The second one is still being made. */
  boxes: number
  /** Edge: the box is from before `devices/add`. */
  oldBox: boolean
  /** Wrong passwords by what was entered. */
  wrong: Map<string, number>
  waiting: Map<string, Waiting>
  tickets: Map<string, { person: string; device: NewDevice }>
  door: SignInDoor
}

export const createSignIn = (): SignInState => ({
  ...{ server: "box", needsBrowser: false, boxes: 1, oldBox: false },
  ...{ wrong: new Map(), waiting: new Map(), tickets: new Map() },
  door: {
    domain: null,
    targets: { lan: "https://192.168.1.50:8443", local: "http://127.0.0.1:8080" },
    key: null,
  },
})

const TEXTS: Record<CloudReason, string> = {
  password: "Address or password is wrong.",
  browser: "Sign in in the browser to go on.",
  wait: "Too many tries. Wait a while.",
  suspended: "An admin has paused your access.",
  other_person: "This device belongs to somebody else on this box.",
  update: "This box needs an update first. Open it in the browser.",
  ticket: "This took too long. Sign in again.",
}
const refusal = <R extends CloudReason>(reason: R) => ({ error: TEXTS[reason], reason })
const refused = (reason: CloudReason): Answer => ({
  status: CLOUD_REFUSALS[reason],
  body: refusal(reason),
})
const WRONG_FORM: Answer = { status: 400, body: { error: "Check the form fields." } }

export const boxConnection = (state: MockState): BoxConnection => ({
  name: state.team.name,
  endpointId: "8f3c1a9e27b44d0f9e6a5b3c2d1e0f9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e",
  base: "/hermes",
  relay: null,
})

/** Puts the device into the list. `from`: the device that is connected and asks, which may change its person. */
export function enter(
  state: MockState,
  who: MockPerson,
  device: NewDevice,
  from?: string,
): SignedIn | { error: string; reason: SignInReason } {
  if (who.status === "suspended") return refusal("suspended")
  const person = { id: who.id, name: who.name }
  const known = state.devices.find((d) => d.irohId === device.irohId)
  if (known && (known.person?.id ?? OWNER_ID) !== who.id && known.id !== from)
    return refusal("other_person")
  if (known) Object.assign(known, device, { person, confirmed: true })
  else addDevice(state, who, device)
  return { person, box: boxConnection(state) }
}

export const signInServer = (state: MockState): SignInServer => ({
  v: 1,
  kind: state.signIn.server,
  name: state.signIn.server === "cloud" ? "Agentbox Cloud" : state.team.name,
})

/** `POST /api/signin` of the box or the Cloud. `session`: of the device that is connected already. */
export function signIn(
  state: MockState,
  input: unknown,
  host: string,
  session: string | null,
): Answer {
  const parsed = SignInRequest.safeParse(input)
  if (!parsed.success) return WRONG_FORM
  const { login, password, device } = parsed.data
  const { wrong, server, needsBrowser } = state.signIn
  const tries = wrong.get(login) ?? 0
  if (tries >= WRONG_PASSWORDS) return { ...refused("wait"), headers: { "retry-after": "3600" } }
  const who = personFor(state, login)
  if (!who?.password || who.password !== password) {
    wrong.set(login, tries + 1)
    return refused("password")
  }
  wrong.delete(login)
  if (server === "cloud")
    return needsBrowser ? refused("browser") : cloudAnswer(state, who, device, host)

  const from = state.sessionDevices.get(session ?? "")
  const answer = enter(state, who, device, from)
  if ("reason" in answer) return refused(answer.reason)
  const same = state.devices.find((d) => d.irohId === device.irohId)?.id === from
  if (session && from && same) state.sessions.set(session, who.id)
  return { status: 200, body: answer }
}

function cloudAnswer(state: MockState, who: MockPerson, device: NewDevice, host: string): Answer {
  const boxes = Array.from({ length: state.signIn.boxes }, (_, i) => {
    const ready = i !== 1
    const ticket = ready ? crypto.randomUUID() : null
    if (ticket) state.signIn.tickets.set(ticket, { person: who.id, device })
    const name = i ? `box-${i + 1}` : "studio"
    return { id: `box_${i + 1}`, name, team: i ? "Family" : state.team.name, host, ready, ticket }
  })
  return { status: 200, body: { person: { name: who.name }, boxes } satisfies CloudSignedIn }
}

/** `POST /api/signin/start` of the Cloud. */
export function startInBrowser(state: MockState, input: unknown, origin: string): Answer {
  const parsed = BrowserSignIn.safeParse(input)
  if (!parsed.success) return WRONG_FORM
  const id = crypto.randomUUID()
  const code = String(Math.floor(Math.random() * 10_000)).padStart(4, "0")
  const expiresAt = Date.now() + CONNECT_MS
  state.signIn.waiting.set(id, { ...parsed.data, code, expiresAt, person: null })
  const url = `${origin}/connect/?id=${id}`
  const body: BrowserSignInStarted = { id, code, url, expiresAt: new Date(expiresAt).toISOString() }
  return { status: 200, body }
}

/** `POST /__mock/connect`: what somebody does on the page `/connect`. */
export function confirmInBrowser(state: MockState, code: string, person: string) {
  const found = [...state.signIn.waiting.values()].find((w) => w.code === code)
  if (found) found.person = person
  return Boolean(found)
}

/** `POST /api/signin/finish` of the Cloud. */
export function finishInBrowser(state: MockState, input: unknown, host: string): Answer {
  const parsed = BrowserSignInFinish.safeParse(input)
  if (!parsed.success) return WRONG_FORM
  const { id, verifier } = parsed.data
  const waiting = state.signIn.waiting.get(id)
  const challenge = new Bun.CryptoHasher("sha256").update(verifier).digest("base64url")
  if (!waiting || waiting.expiresAt < Date.now() || waiting.challenge !== challenge)
    return refused("ticket")
  if (!waiting.person) return { status: 202, body: { pending: true } }
  state.signIn.waiting.delete(id)
  const who = state.team.people.find((p) => p.id === waiting.person)
  return who ? cloudAnswer(state, who, waiting.device, host) : refused("ticket")
}

/** `POST /.edge/device` at the host of a box. */
export function addThroughEdge(state: MockState, input: unknown): Answer {
  const { ticket } = EdgeDeviceRequest.safeParse(input).data ?? {}
  const found = state.signIn.tickets.get(ticket ?? "")
  const who = state.team.people.find((p) => p.id === found?.person)
  if (!ticket || !found || !who) return refused("ticket")
  state.signIn.tickets.delete(ticket)
  if (state.signIn.oldBox) return refused("update")
  const answer = enter(state, who, found.device)
  return "reason" in answer ? refused(answer.reason) : { status: 200, body: answer }
}

/** The start of the domain chooses the result, such as `certificate.example.org`. */
export function checkDoor(state: MockState): DoorCheck {
  const { domain } = state.signIn.door
  const texts: Record<DoorCheck["result"], string> = {
    ok: "Your box answers at this address.",
    name: "This domain leads nowhere yet. Add it at your DNS provider.",
    unreachable: "Nothing answers at this address. Check the port of your proxy or tunnel.",
    certificate: "The address has no valid certificate.",
    other: "Something else answers at this address. Check where your proxy sends it.",
  }
  const wanted = domain?.split(".")[0] ?? "name"
  const result = wanted in texts ? (wanted as DoorCheck["result"]) : "ok"
  return { result, message: texts[result] }
}

export function makeKey(state: MockState): ServiceKey {
  state.signIn.door.key = { createdAt: new Date().toISOString() }
  const { endpointId, relay } = boxConnection(state)
  return { key: "0e".repeat(32), endpointId, relay }
}
