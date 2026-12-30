import {
  type NewDevice,
  SIGN_IN_REFUSALS,
  type SignedIn,
  type SignInReason,
  type SignInRequest,
} from "@workspace/contract"
import { type Auth, RateLimiter } from "../auth/auth"
import { type DeviceService, OthersDevice } from "../devices/service"
import type { ActivityLog } from "../members/activity"
import type { MembersService } from "../members/service"

const HOUR = 60 * 60 * 1000
const WRONG_PER_LOGIN = 10
/** Behind a proxy every request has the same address, so this counts for the whole box. */
const WRONG_FROM_OUTSIDE = 60

const TEXTS: Record<SignInReason, string> = {
  password: "Address or password is wrong.",
  wait: "Too many tries. Wait a while.",
  suspended: "An admin has paused your access.",
  other_person: "This device belongs to somebody else on this Agentbox.",
}

/** Why somebody may not sign in, or a device not be added. */
export class SignInRefused extends Error {
  readonly status: number
  constructor(
    readonly reason: SignInReason,
    readonly waitSeconds: number | null = null,
  ) {
    super(TEXTS[reason])
    this.status = SIGN_IN_REFUSALS[reason]
  }
}

export type From = {
  /** `outside`: over the domain, the sign-in service or the Cloud. Else one device or address near the box. */
  place: string
  /** The paired device whose connection it is. */
  irohId: string | null
}

/** New devices for people with an address and a password (ADR 0026). The gateway stays closed until both fit. */
export class SignIn {
  private readonly perLogin = new RateLimiter(WRONG_PER_LOGIN, HOUR)
  private readonly outside = new RateLimiter(WRONG_FROM_OUTSIDE, HOUR)

  constructor(
    private readonly d: {
      auth: Auth
      devices: DeviceService
      members: MembersService
      activity: ActivityLog
      /** "New device" in the inbox of its person. */
      announce: (person: string, device: { id: string; name: string }) => void
    },
  ) {}

  async signIn({ login, password, device }: SignInRequest, from: From): Promise<SignedIn> {
    const { auth } = this.d
    const row = auth.people.byLogin(login)
    // By what was entered: counted by person, a second name of theirs would be blocked with the first and tell so.
    const giveBack = this.count(`${from.place} ${login}`, from.place === "outside")
    if (!(await auth.checkPassword(row, password)) || !row) throw new SignInRefused("password")
    giveBack()
    return this.addDevice(row.id, device, from.irohId === device.irohId)
  }

  /** Counts before the check, so that many at once do not get more tries. */
  private count(login: string, isOutside: boolean) {
    const { perLogin, outside } = this
    // The box first: made up names must not fill the memory once it takes no more.
    if (isOutside && !outside.attempt("box"))
      throw new SignInRefused("wait", outside.waitSeconds("box"))
    if (!perLogin.attempt(login)) {
      if (isOutside) outside.giveBack("box")
      throw new SignInRefused("wait", perLogin.waitSeconds(login))
    }
    return () => {
      perLogin.giveBack(login)
      if (isOutside) outside.giveBack("box")
    }
  }

  /** `isItself`: the device is connected and asks, so it may change its person. */
  async addDevice(person: string, device: NewDevice, isItself = false): Promise<SignedIn> {
    const { auth, devices, members, activity, announce } = this.d
    const row = auth.people.get(person)
    if (!row || row.suspendedAt) throw new SignInRefused("suspended")
    const box = { name: members.team().name, ...(await devices.connection()) }
    const before = devices.ownerOf(device.irohId)
    const id = await devices.add(row.id, device, isItself).catch((err) => {
      throw err instanceof OthersDevice ? new SignInRefused("other_person") : err
    })
    if (before && before !== row.id) members.reconnect(before)
    if (before !== row.id) {
      activity.record({ kind: "person", id: row.id }, "devices/add", device.name)
      // The first time there is nobody to warn.
      if (row.lastSeenAt) announce(row.id, { id, name: device.name })
    }
    return { person: { id: row.id, name: auth.people.nameOf(row) }, box }
  }
}
