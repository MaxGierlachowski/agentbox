import type { MailServer, MailState } from "@workspace/contract"
import type { SecretStore } from "@workspace/infra/secrets"
import { createTransport } from "nodemailer"
import type { Kv } from "../kv"
import { log } from "../log"

const SERVER = "team.mail"
const PASSWORD = "team.mail.password"
const TIMEOUT_MS = 15_000

type Secrets = Pick<SecretStore, "has" | "reveal" | "set" | "delete">

/** The owner's own mail server. The control plane never sends for a box: a link is a way in. */
export class TeamMail {
  constructor(private readonly d: { kv: Kv; secrets: Secrets }) {}

  state(): MailState | null {
    const server = this.d.kv.get<MailServer>(SERVER)
    return server && { ...server, passwordSet: this.d.secrets.has(PASSWORD) }
  }

  async save(given: (MailServer & { password?: string }) | null) {
    const { kv, secrets } = this.d
    if (!given) {
      kv.delete(SERVER)
      if (secrets.has(PASSWORD)) await secrets.delete(PASSWORD)
      return null
    }
    const { password, ...server } = given
    const before = this.state()
    const moved = before && (before.host !== server.host || before.user !== server.user)
    // Otherwise whoever may change the server could have the saved password sent to their own.
    if (moved && before.passwordSet && password === undefined)
      throw new Error("Enter the password again for the new server.")
    if (password) await secrets.set(PASSWORD, password)
    else if (password === "" && secrets.has(PASSWORD)) await secrets.delete(PASSWORD)
    kv.set(SERVER, server)
    return this.state()
  }

  async send(mail: { to: string; subject: string; text: string }) {
    const server = this.state()
    if (!server) throw new Error("Set up a mail server first.")
    const { host, port, user, from, passwordSet } = server
    const transport = createTransport({
      ...{ host, port, secure: port === 465, requireTLS: true },
      ...{ connectionTimeout: TIMEOUT_MS, greetingTimeout: TIMEOUT_MS, socketTimeout: TIMEOUT_MS },
      auth: user ? { user, pass: passwordSet ? this.d.secrets.reveal(PASSWORD) : "" } : undefined,
    })
    try {
      await transport.sendMail({ from, ...mail })
    } catch (err) {
      const { code } = err as { code?: string }
      // The server's own words may repeat the mail or the sign in.
      log.warn({ code }, "mail not sent")
      throw new Error(REASONS[code ?? ""] ?? "The mail server did not take the mail.")
    } finally {
      transport.close()
    }
  }
}

const UNREACHABLE = "The mail server does not answer. Check address and port."
const REASONS: Record<string, string> = {
  EAUTH: "The mail server refused the user or password.",
  EDNS: UNREACHABLE,
  ECONNECTION: UNREACHABLE,
  ETIMEDOUT: UNREACHABLE,
  ESOCKET: "No safe connection to the mail server. Check address and port.",
  ETLS: "No safe connection to the mail server. Check address and port.",
  EENVELOPE: "The mail server refused the sender or the address.",
}

/** The invitation in the owner's language. */
export function inviteMail(
  { team, name, by, link }: { team: string; name: string; by: string; link: string },
  isGerman: boolean,
) {
  if (isGerman)
    return {
      subject: `${by} lädt dich zu ${team} ein`,
      text: `Hallo ${name},\n\n${by} lädt dich zu ${team} auf Agentbox ein. Öffne diesen Link, um beizutreten:\n\n${link}\n\nEr gilt 7 Tage, nur für dich und nur einmal. Gib ihn nicht weiter.\n`,
    }
  return {
    subject: `${by} invites you to ${team}`,
    text: `Hello ${name},\n\n${by} invites you to ${team} on Agentbox. Open this link to join:\n\n${link}\n\nIt works for 7 days, only for you and only once. Do not pass it on.\n`,
  }
}
