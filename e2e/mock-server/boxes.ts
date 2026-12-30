import { ORPCError } from "@orpc/server"
import {
  allows,
  BOX_REFUSAL_STATUS,
  BOX_REFUSALS,
  type BoxAccept,
  type BoxChanges,
  type BoxInvite,
  type BoxOffer,
  type BoxRefusal,
  type Connected,
  readBoxLink,
  writeBoxLink,
} from "@workspace/contract"
import type { z } from "zod"
import { type MockPerson, membersOf, OWNER_ID } from "./members"
import type { MockState } from "./state"

const DAY = 86_400_000
const at = (ms = 0) => new Date(Date.now() + ms).toISOString()
const APP = "https://maxgierlachowski.github.io/agentbox-ui/app"
const OWN_ENDPOINT = "a1".repeat(32)
const OTHER_ENDPOINT = "b2".repeat(32)

type Details = NonNullable<Connected["details"]>
export type MockBox = Omit<Connected, "details"> & {
  details: Details
  /** Of the link, while it is out. */
  linkCode?: string
  /** Taken back, `inviteRestore` brings it again. */
  revoked?: boolean
}
export type BoxesState = {
  boxes: MockBox[]
  /** Links other boxes gave out: code → what it answers. */
  offers: Record<string, BoxOffer | BoxRefusal>
}

/** A link of another box, to paste into the app. `name`: `studio`, or a reason of `BOX_REFUSALS`. */
export const demoBoxLink = (name: string) =>
  writeBoxLink(APP, {
    ...{ endpointId: OTHER_ENDPOINT, code: `demo-box-link-${name}`, key: "c3".repeat(32) },
    relay: null,
  })

const ADA = { id: OWNER_ID, name: "Ada Example" }
const newBox = (given: Partial<MockBox>, details: Partial<Details> = {}): MockBox => ({
  ...{ id: `box_${crypto.randomUUID().slice(0, 8)}`, name: "", state: "invited" },
  ...{ online: null, outdated: false },
  ...given,
  details: {
    ...{
      ownName: given.name ?? "",
      label: null,
      relation: "team",
      person: null,
      contact: ADA,
      invitedBy: ADA,
    },
    ...{ code: null, seenAt: null, createdAt: at(), expiresAt: null, endedAt: null },
    ...details,
  },
})

/** `full`: two connections, one of them with a box that is off. */
export function createBoxes(full: boolean): BoxesState {
  const refusals = Object.keys(BOX_REFUSALS) as BoxRefusal[]
  const since = { createdAt: at(-10 * DAY) }
  const boxes = [
    newBox(
      { id: "box_studio", name: "Studio Nord", state: "active", online: true },
      { ...since, person: "Anna Example", seenAt: at(-60_000) },
    ),
    newBox(
      { id: "box_books", name: "Bookkeeping", state: "active", online: false },
      {
        ...{ ...since, ownName: "Agentbox", label: "Bookkeeping", person: "Ben Example" },
        ...{ contact: { id: "person_diana", name: "Diana Example" }, seenAt: at(-2 * DAY) },
      },
    ),
  ]
  return {
    boxes: full ? boxes : [],
    offers: {
      "demo-box-link-studio": {
        ...{ name: "Workshop", person: "Clara Example", expiresAt: at(6 * DAY) },
      },
      ...Object.fromEntries(refusals.map((reason) => [`demo-box-link-${reason}`, reason])),
    },
  }
}

const refused = (reason: BoxRefusal) =>
  new ORPCError(reason, { status: BOX_REFUSAL_STATUS, message: BOX_REFUSALS[reason] })
const wrong = (message: string) => new ORPCError("BAD_REQUEST", { message })

const ORDER = ["invited", "confirm", "waiting", "active", "ended"]

/** The connections as the box answers them, for whoever is signed in as `who`. */
export function boxesOf(state: MockState, who: MockPerson) {
  const all = state.boxes as BoxesState
  const me = { id: who.id, name: who.name }
  const mayConnect = allows(membersOf(state, who).me(), "boxes.connect")

  const show = ({ linkCode: _c, revoked: _r, ...box }: MockBox): Connected => box
  const find = (id: string, ...states: Connected["state"][]) => {
    const box = all.boxes.find((b) => b.id === id)
    if (!box || !states.includes(box.state)) throw wrong("This connection has changed. Look again.")
    return box
  }
  const offer = (link: string) => {
    const code = readBoxLink(link)?.code ?? ""
    if (all.boxes.some((b) => b.linkCode === code)) throw refused("own")
    const found = all.offers[code] ?? "unknown"
    if (typeof found === "string") throw refused(found)
    return { code, found }
  }

  return {
    list: (): Connected[] =>
      all.boxes
        .filter((b) => !b.revoked)
        .filter((b) => mayConnect || b.state === "active" || b.state === "ended")
        .sort(
          (a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || a.name.localeCompare(b.name),
        )
        .map((b) => ({ ...show(b), details: mayConnect ? b.details : null })),
    invite: (): BoxInvite => {
      const linkCode = crypto.randomUUID()
      const box = newBox({ linkCode }, { contact: me, invitedBy: me, expiresAt: at(7 * DAY) })
      all.boxes.push(box)
      const key = crypto.randomUUID().replaceAll("-", "").repeat(2)
      const parts = { endpointId: OWN_ENDPOINT, code: linkCode, key, relay: null }
      return { box: show(box), link: writeBoxLink(APP, parts) }
    },
    revoke: (id: string) => {
      find(id, "invited").revoked = true
    },
    restore: (id: string) => {
      const box = find(id, "invited")
      box.revoked = false
      return show(box)
    },
    look: (link: string): BoxOffer => offer(link).found,
    accept: ({ link, relation = "team" }: z.infer<typeof BoxAccept>) => {
      const { code, found } = offer(link)
      all.offers[code] = "used"
      const box = newBox(
        { name: found.name, state: "waiting", online: true },
        { relation, person: found.person, contact: me, code: "402817", seenAt: at() },
      )
      all.boxes.push(box)
      return show(box)
    },
    confirm: (id: string) => {
      const box = find(id, "confirm")
      box.state = "active"
      box.details.code = null
      return show(box)
    },
    reject: (id: string) => {
      const box = find(id, "confirm", "waiting")
      all.boxes = all.boxes.filter((b) => b !== box)
    },
    update: ({ id, label, contact, relation }: z.infer<typeof BoxChanges>) => {
      const box = find(id, "confirm", "waiting", "active")
      if (label !== undefined) {
        box.details.label = label
        box.name = label ?? box.details.ownName
      }
      if (relation) box.details.relation = relation
      if (contact) {
        const person = state.team.people.find((p) => p.id === contact && p.status === "active")
        if (!person) throw wrong("This person is not in the team.")
        box.details.contact = { id: person.id, name: person.name }
      }
      return show(box)
    },
    end: (id: string) => {
      const box = find(id, "active")
      Object.assign(box, { state: "ended", online: null })
      box.details.endedAt = at()
      return show(box)
    },
  }
}

/** `POST /__mock/boxes {"id","does"}`: what the people on the other box do. */
export function otherBox(state: MockState, { id, does }: Record<string, unknown>) {
  const box = state.boxes?.boxes.find((b) => b.id === id && !b.revoked)
  if (!state.boxes || !box) return null
  const { details } = box
  if (does === "join" && box.state === "invited") {
    Object.assign(box, { state: "confirm", name: "Workshop", online: true, linkCode: undefined })
    const joined = { ownName: "Workshop", person: "Clara Example", code: "402817" }
    Object.assign(details, { ...joined, seenAt: at(), expiresAt: null })
  }
  if (does === "confirm" && box.state === "waiting") {
    box.state = "active"
    details.code = null
  }
  if (does === "reject" && box.state === "waiting")
    state.boxes.boxes = state.boxes.boxes.filter((b) => b !== box)
  if (does === "end" && box.state === "active") {
    Object.assign(box, { state: "ended", online: null })
    details.endedAt = at()
  }
  if (does === "off" || does === "on") box.online = does === "on"
  return { id: box.id, state: box.state, online: box.online }
}
