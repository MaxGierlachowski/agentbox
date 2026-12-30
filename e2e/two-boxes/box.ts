// A box over its own web address, as the people on it use it. Needs nothing from the repository, so it also runs
// on a real box (see README.md).

export const PASSWORD = "correct horse battery staple"

export type Role = "owner" | "admin" | "member" | "viewer"
export interface Person {
  name: string
  login: string
  role: Role
}

/** The first one owns the box. */
export const TEAMS = {
  dev: {
    name: "Development box",
    people: [
      { name: "Max", login: "max@example.com", role: "owner" },
      { name: "Lena", login: "lena@example.com", role: "admin" },
      { name: "Tom", login: "tom", role: "member" },
      { name: "Vera", login: "vera", role: "viewer" },
    ],
  },
  cfo: {
    name: "CFO box",
    people: [
      { name: "Anna", login: "anna@example.com", role: "owner" },
      { name: "Ben", login: "ben@example.com", role: "admin" },
      { name: "Clara", login: "clara", role: "member" },
      { name: "Viktor", login: "viktor", role: "viewer" },
    ],
  },
} as const satisfies Record<string, { name: string; people: Person[] }>
export type BoxId = keyof typeof TEAMS
export const BOX_IDS = Object.keys(TEAMS) as BoxId[]

const cookieOf = (res: Response) =>
  res.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0])
    .join("; ")

export class Box {
  constructor(readonly url: string) {}

  /** Any path of the box, in a browser that is not signed in unless a cookie is given. */
  fetch(path: string, init: RequestInit = {}) {
    const headers = new Headers(init.headers)
    if (!headers.has("origin")) headers.set("origin", this.url)
    if (init.body) headers.set("content-type", "application/json")
    // Each box signs its own certificate.
    const tls = { rejectUnauthorized: false }
    return fetch(`${this.url}${path}`, { redirect: "manual", ...init, headers, tls })
  }

  /** The box takes five of these a minute from one address: a sixth waits for its turn. */
  private async post(path: string, body: object): Promise<Response> {
    const res = await this.fetch(path, { method: "POST", body: JSON.stringify(body) })
    if (res.status === 429) {
      await Bun.sleep(10_000)
      return this.post(path, body)
    }
    if (!res.ok) throw new Error(`${this.url}${path}: ${res.status} ${await res.text()}`)
    return res
  }

  async claimed() {
    const res = await this.fetch("/api/setup/status")
    return ((await res.json()) as { claimed: boolean }).claimed
  }

  /** `otp`: from `sudo agentbox otp`. */
  async claim(otp: string, { name, login }: Person) {
    const res = await this.post("/api/setup/claim", { otp, name, login, password: PASSWORD })
    return new Session(this, cookieOf(res))
  }

  async signIn(login: string, password = PASSWORD) {
    return new Session(this, cookieOf(await this.post("/api/auth/login", { login, password })))
  }

  /** `link`: the one for a browser in the same network. */
  async join(link: string, { name, login }: Person) {
    const code = new URLSearchParams(new URL(link).hash.slice(1)).get("invite")
    const res = await this.post("/api/join/redeem", { code, name, login, password: PASSWORD })
    return new Session(this, cookieOf(res))
  }
}

/** Somebody signed in on a box. */
export class Session {
  constructor(
    readonly box: Box,
    readonly cookie: string,
  ) {}

  /** Any path of the box; those of agentbox-ui are below `/hermes/api/`. */
  fetch(path: string, init: RequestInit = {}) {
    const headers = new Headers(init.headers)
    headers.set("cookie", this.cookie)
    return this.box.fetch(path, { ...init, headers })
  }

  /** A procedure of the box, such as `members/list`. Throws with its message when it refuses. */
  async call<T = unknown>(procedure: string, input?: object): Promise<T> {
    const body = JSON.stringify({ json: input })
    const res = await this.fetch(`/api/rpc/${procedure}`, { method: "POST", body })
    const answer = (await res.json()) as { json: T & { message?: string } }
    if (!res.ok) throw new Error(`${procedure}: ${res.status} ${answer.json?.message ?? ""}`)
    return answer.json
  }
}

/** Gives a fresh box its owner and its team. Does nothing on one that has them. */
export async function fillBox(box: Box, id: BoxId, otp: () => Promise<string>) {
  const { name, people } = TEAMS[id]
  const [owner, ...others] = people
  const session = (await box.claimed())
    ? await box.signIn(owner.login)
    : await box.claim(await otp(), owner)
  await session.call("members/saveTeam", { name })
  const known = await session.call<{ name: string }[]>("members/list")
  for (const person of others) {
    if (known.some((k) => k.name === person.name)) continue
    const { lanLink } = await session.call<{ lanLink: string | null }>("members/invite", {
      ...{ name: person.name, role: person.role, projects: null },
    })
    if (!lanLink) throw new Error(`${name} has no address in the network`)
    await box.join(lanLink, person)
  }
  return session
}

interface Connected {
  id: string
  name: string
  state: "invited" | "confirm" | "waiting" | "active" | "ended"
  details: { code: string | null } | null
}

const connections = (session: Session) => session.call<Connected[]>("boxes/list")

/** Connects two boxes the way two people do: a link, taking it, comparing the six digits. */
export async function connectBoxes(from: Session, to: Session) {
  if ((await connections(from)).some((c) => c.state === "active")) return
  const { box: invited, link } = await from.call<{ box: Connected; link: string }>("boxes/invite")
  const taken = await to.call<Connected>("boxes/accept", { link, relation: "team" })
  const mine = (await connections(from)).find((c) => c.id === invited.id)
  if (!mine?.details?.code || mine.details.code !== taken.details?.code)
    throw new Error(`The codes differ: ${mine?.details?.code} and ${taken.details?.code}`)
  await from.call("boxes/confirm", { id: invited.id })
  const heard = async () =>
    (await connections(to)).find((c) => c.id === taken.id)?.state === "active"
  for (const end = Date.now() + 30_000; Date.now() < end; await Bun.sleep(500))
    if (await heard()) return
  throw new Error("The other box did not hear that the code was confirmed")
}
