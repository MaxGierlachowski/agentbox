import { hostname } from "node:os"
import { cancel, intro, password, text } from "@clack/prompts"
import type { BoxLink } from "./link"

type Post = (path: string, body: unknown) => Promise<Response>
interface Offer {
  kind: "invite" | "password"
  team: string
  name: string
  email: string | null
}

async function read<T>(res: Response): Promise<T> {
  const body = (await res.json().catch(() => ({}))) as T & { error?: string }
  if (!res.ok) throw new Error(body.error ?? `the box refused it (${res.status})`)
  return body
}

/** Ctrl-C in a question ends the command. */
async function answer(question: Promise<string | symbol>): Promise<string> {
  const value = await question
  if (typeof value === "string") return value
  cancel("Not joined. The invitation is still good.")
  process.exit(1)
}

const questions = {
  name: (name: string) =>
    answer(
      text({
        message: "Your name",
        initialValue: name,
        validate: (v) => (v?.trim() ? undefined : "Enter your name"),
      }),
    ),
  login: (email: string) =>
    answer(
      text({
        message: "Email or username to sign in with",
        initialValue: email,
        validate: (v) => (v?.trim() ? undefined : "Enter one of them"),
      }),
    ),
  password: () =>
    answer(
      password({
        message: "Password, at least 12 characters",
        validate: (v) => ((v?.length ?? 0) < 12 ? "At least 12 characters" : undefined),
      }),
    ),
}

/**
 * Joins the team of a box with an invitation. `post` goes to the box with the invitation's one-time key, `irohId` is
 * this laptop's own id: the box lets that one in from then on. The password is asked for, never an argument.
 */
export async function join(
  invite: NonNullable<BoxLink["invite"]>,
  post: Post,
  irohId: string,
  name = hostname(),
  ask = questions,
) {
  const { code } = invite
  const offer = await read<Offer>(await post("/hermes/api/join/look", { code }))
  if (offer.kind === "password")
    throw new Error("this link sets a new password: open it in the app or a browser")
  intro(`Join ${offer.team}`)
  const person = await ask.name(offer.name)
  let login = offer.email ?? ""
  for (;;) {
    login = await ask.login(login)
    const res = await post("/hermes/api/join/redeem", {
      code,
      name: person.trim(),
      login: login.trim().toLowerCase(),
      password: await ask.password(),
      device: { irohId, name, kind: "laptop" },
    })
    if (res.status !== 409) return read<{ person: { name: string } }>(res)
    // Without a reason somebody signs in with that already: ask again.
    const refusal = (await res.json()) as { error: string; reason?: string }
    if (refusal.reason) throw new Error(refusal.error)
    console.log(refusal.error)
  }
}
